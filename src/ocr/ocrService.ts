import * as ImagePicker from 'expo-image-picker';
import {
  isNativeOcrAvailable,
  recognizeImageWithNativeOcr,
} from '../../modules/native-ocr';
import { readSharedImageDataUrl, SharedImage } from '../../modules/share-intent';
import { getCategoryDisplayPath } from '../engine/ledgerEngine';
import { getAccountTypes } from '../engine/v3Engine';
import { CloudOcrConfig, LedgerSnapshot } from '../types/ledger';
import { yuanToCents } from '../utils/money';
import {
  getEffectiveOcrPromptTemplate,
  renderOcrPrompt,
} from './prompts';
import {
  matchSavedMerchant,
  normalizeMerchantKey,
  parseDateTimeString,
  ParsedReceiptDraft,
  parseReceiptOcrToDrafts,
  resolveCategoryByRules,
  sanitizeOcrText,
} from './receiptParser';

const CLOUD_OCR_TIMEOUT_MS = 30_000;
const CLOUD_TEST_TIMEOUT_MS = 15_000;

class OcrCanceledError extends Error {
  constructor() {
    super('已取消识图');
    this.name = 'OcrCanceledError';
  }
}

function formatLocalDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function formatLocalDateTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${formatLocalDate(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<Response> {
  if (externalSignal?.aborted) {
    throw new OcrCanceledError();
  }
  if (typeof AbortController === 'undefined') {
    return fetch(url, init);
  }
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err: any) {
    if (externalSignal?.aborted) {
      throw new OcrCanceledError();
    }
    if (err?.name === 'AbortError') {
      throw new Error(`请求超时（超过 ${Math.round(timeoutMs / 1000)} 秒），请检查网络或更换模型`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * 容错提取模型返回的账单数组：
 * 兼容 { "items": [...] }、顶层数组 [ {...}, {...} ]、顶层单对象 { ... }、
 * 以及带 <think> 思考块 / Markdown 代码块 / 漏写外层 [] 的多个对象。
 */
export function extractBillItemsFromModelText(rawContent: string): Record<string, any>[] {
  const cleaned = String(rawContent ?? '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```(?:json)?\s*/gi, '')
    .replace(/```/g, '')
    .trim();

  if (!cleaned) {
    throw new Error('云端模型未返回有效的账单 JSON');
  }

  let parsed: any = null;
  const tryParse = (text: string): boolean => {
    try {
      parsed = JSON.parse(text);
      return true;
    } catch {
      return false;
    }
  };

  if (!tryParse(cleaned)) {
    const firstBracket = cleaned.indexOf('[');
    const lastBracket = cleaned.lastIndexOf(']');
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');

    let ok = false;
    if (
      firstBracket !== -1 &&
      lastBracket > firstBracket &&
      (firstBrace === -1 || firstBracket < firstBrace)
    ) {
      ok = tryParse(cleaned.slice(firstBracket, lastBracket + 1));
    }
    if (!ok && firstBrace !== -1 && lastBrace > firstBrace) {
      const slice = cleaned.slice(firstBrace, lastBrace + 1);
      ok = tryParse(slice) || tryParse(`[${slice}]`);
    }
    if (!ok && firstBracket !== -1 && lastBracket > firstBracket) {
      ok = tryParse(cleaned.slice(firstBracket, lastBracket + 1));
    }
    if (!ok) {
      throw new Error('云端模型返回的账单 JSON 格式异常，请重试或更换模型');
    }
  }

  let list: any[] = [];
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const arrayField =
      parsed.items ?? parsed.bills ?? parsed.transactions ?? parsed.records ?? parsed.data;
    if (Array.isArray(arrayField)) {
      list = arrayField;
    } else {
      list = [parsed];
    }
  }

  const validObjects = list.filter(
    (item) => item && typeof item === 'object' && !Array.isArray(item)
  );
  if (validObjects.length === 0) {
    throw new Error('云端模型未返回有效的账单数据');
  }
  return validObjects;
}

function parseLooseYuanToCents(raw: unknown): number {
  if (raw === null || raw === undefined) return 0;
  const cleaned = String(raw).replace(/[¥￥,\s元RMBcny+-]/gi, '').trim();
  if (!cleaned) return 0;
  const cents = yuanToCents(cleaned);
  return Number.isNaN(cents) ? 0 : Math.max(0, cents);
}

function normalizePlatform(raw: unknown): ParsedReceiptDraft['platform'] {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'wechat' || s === 'alipay' || s === 'bank') return s;
  return 'unknown';
}

function maskApiKey(key: string): string {
  const s = key.trim();
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

function summarizeDataUrl(dataUrl: string): string {
  const commaIdx = dataUrl.indexOf(',');
  const header = commaIdx > 0 ? dataUrl.slice(0, commaIdx) : 'data:image/*;base64';
  const b64Len = commaIdx > 0 ? dataUrl.length - commaIdx - 1 : dataUrl.length;
  const approxKb = Math.round((b64Len * 3) / 4 / 1024);
  return `${header},<base64 省略, 约 ${approxKb} KB, ${b64Len} chars>`;
}

export async function testCloudOcrConnection(
  config: CloudOcrConfig
): Promise<{ ok: boolean; message: string }> {
  const baseUrl = config.baseUrl.trim();
  const apiKey = config.apiKey.trim();
  const model = config.model.trim();

  if (!baseUrl || !apiKey) {
    return { ok: false, message: '请先填写 API Base URL 和 API Key' };
  }

  const endpoint = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const requestBody = {
    model: model || 'glm-4v-flash',
    max_tokens: 16,
    temperature: 0,
    messages: [{ role: 'user', content: '回复OK' }],
  };
  const t0 = Date.now();
  console.log('[OCR API][测试连接][入参]', {
    method: 'POST',
    url: endpoint,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${maskApiKey(apiKey)}`,
    },
    body: requestBody,
  });

  try {
    const response = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(requestBody),
      },
      CLOUD_TEST_TIMEOUT_MS
    );

    const respText = await response.text().catch(() => '');
    console.log('[OCR API][测试连接][出参]', {
      status: response.status,
      elapsedMs: Date.now() - t0,
      body: respText,
    });

    if (!response.ok) {
      return {
        ok: false,
        message: `连接失败 (${response.status}): ${respText.slice(0, 100) || '请检查 Key 或模型名称'}`,
      };
    }

    return { ok: true, message: `连接成功！模型 ${model || '默认模型'} 可正常调用` };
  } catch (err: any) {
    console.log('[OCR API][测试连接][异常]', {
      elapsedMs: Date.now() - t0,
      error: err?.message || String(err),
    });
    return { ok: false, message: err?.message || '网络请求失败，请检查 Base URL 或网络环境' };
  }
}

export interface PickAndRecognizeResult {
  canceled: boolean;
  /** 当前既无原生离线 OCR（如在 Expo Go/Web 下）也未启用云端视觉 Key 时返回 true，引导用户配置或使用文本测试 */
  needsSetupGuide: boolean;
  drafts: ParsedReceiptDraft[];
  errors: string[];
}

export function getActiveOcrModeLabel(cloudConfig?: CloudOcrConfig): {
  nativeAvailable: boolean;
  cloudReady: boolean;
  summary: string;
} {
  const nativeAvailable = isNativeOcrAvailable();
  const cloudReady = Boolean(cloudConfig?.enabled && cloudConfig.apiKey.trim());

  if (nativeAvailable && cloudReady) {
    return {
      nativeAvailable,
      cloudReady,
      summary: '端侧离线双擎 OCR 已就绪（复杂账单自动启用云端视觉兜底）',
    };
  }
  if (nativeAvailable) {
    return {
      nativeAvailable,
      cloudReady,
      summary: '端侧原生离线 OCR 已就绪（零流量、本地极速识别）',
    };
  }
  if (cloudReady) {
    return {
      nativeAvailable,
      cloudReady,
      summary: `云端多模态识图已启用 (${cloudConfig?.model || 'Vision'})`,
    };
  }
  return {
    nativeAvailable,
    cloudReady,
    summary: '当前为 Expo Go / 浏览器预览环境，配置 API Key 或打包原生开发版即可识图',
  };
}

async function resolveAssetDataUrl(asset: ImagePicker.ImagePickerAsset): Promise<string> {
  const mime = asset.mimeType || 'image/jpeg';
  if (asset.base64) {
    return `data:${mime};base64,${asset.base64}`;
  }
  if (asset.uri.startsWith('data:image/')) {
    return asset.uri;
  }
  // Web 端 blob: URL 转 DataURL
  if (typeof fetch === 'function' && typeof FileReader !== 'undefined') {
    const resp = await fetch(asset.uri);
    const blob = await resp.blob();
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        if (typeof reader.result === 'string') {
          resolve(reader.result);
        } else {
          reject(new Error('无法读取图片 Base64 数据'));
        }
      };
      reader.onerror = () => reject(new Error('读取图片失败'));
      reader.readAsDataURL(blob);
    });
  }
  throw new Error('未能获取到图片 Base64 内容');
}

async function recognizeViaCloudVision(
  asset: ImagePicker.ImagePickerAsset,
  snapshot: LedgerSnapshot,
  config: CloudOcrConfig,
  signal?: AbortSignal,
  loadDataUrl?: (asset: ImagePicker.ImagePickerAsset) => Promise<string>
): Promise<ParsedReceiptDraft[]> {
  if (signal?.aborted) {
    throw new OcrCanceledError();
  }
  const dataUrl = await (loadDataUrl ? loadDataUrl(asset) : resolveAssetDataUrl(asset));
  if (signal?.aborted) {
    throw new OcrCanceledError();
  }
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;

  const visibleAccounts = snapshot.accounts.filter((a) => !a.isArchived && !a.isHidden);
  const selectableAccounts =
    visibleAccounts.length > 0
      ? visibleAccounts
      : snapshot.accounts.filter((a) => !a.isArchived);
  const accountTypeMap = new Map(getAccountTypes(snapshot).map((t) => [t.id, t.name]));

  const activeAccounts = selectableAccounts
    .map((a) => {
      const subLabel = accountTypeMap.get(a.subType);
      const kindLabel = a.kind === 'liability' ? '负债/信用' : '资产';
      const typeDesc = subLabel ? `${kindLabel}-${subLabel}` : kindLabel;
      return `${a.id}: ${a.name}(${typeDesc})`;
    })
    .join('; ');

  const activeCategories = snapshot.categories
    .filter((c) => !c.isArchived && !c.systemKey)
    .map((c) => {
      const path = getCategoryDisplayPath(snapshot.categories, c.id).label;
      return `${c.id}: [${c.type === 'income' ? '收入' : '支出'}] ${path}`;
    })
    .join('\n');

  const nowDate = new Date();
  const todayYmd = formatLocalDate(nowDate);
  const nowYear = String(nowDate.getFullYear());
  const nowLocal = formatLocalDateTime(nowDate);
  const { profile, template, isCustomized } = getEffectiveOcrPromptTemplate(config);
  const prompt = renderOcrPrompt(template, {
    nowLocal,
    todayYmd,
    nowYear,
    accounts: activeAccounts,
    categories: activeCategories,
  });

  const requestBody = {
    model: config.model.trim() || 'glm-4v-flash',
    temperature: 0.1,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: dataUrl } },
        ],
      },
    ],
  };

  const t0 = Date.now();
  console.log('[OCR API][云端识图][入参]', {
    promptProfile: `${profile.id}(${profile.name})${isCustomized ? '[自定义]' : '[默认]'}`,
    method: 'POST',
    url: endpoint,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${maskApiKey(config.apiKey)}`,
    },
    body: {
      ...requestBody,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: summarizeDataUrl(dataUrl) } },
          ],
        },
      ],
    },
  });

  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey.trim()}`,
      },
      body: JSON.stringify(requestBody),
    },
    CLOUD_OCR_TIMEOUT_MS,
    signal
  );

  const rawRespText = await response.text().catch(() => '');
  console.log('[OCR API][云端识图][出参]', {
    status: response.status,
    elapsedMs: Date.now() - t0,
    body: rawRespText,
  });

  if (!response.ok) {
    throw new Error(`云端识图请求失败 (${response.status}): ${rawRespText.slice(0, 120)}`);
  }

  let data: any;
  try {
    data = JSON.parse(rawRespText);
  } catch {
    throw new Error('云端识图响应不是有效 JSON');
  }
  const rawContent: string = data?.choices?.[0]?.message?.content ?? '';
  const items = extractBillItemsFromModelText(rawContent);

  const activeAccountList = selectableAccounts;
  const defaultFallbackAccId =
    (snapshot.lastUsedAccountId &&
    activeAccountList.some((a) => a.id === snapshot.lastUsedAccountId)
      ? snapshot.lastUsedAccountId
      : activeAccountList[0]?.id) ?? '';

  const nowTs = Date.now();
  const drafts: ParsedReceiptDraft[] = items.map((parsed, idx) => {
    const platform = normalizePlatform(parsed.platform);
    const amount = parseLooseYuanToCents(parsed.amountYuan);
    const feeAmount = parseLooseYuanToCents(parsed.feeYuan);

    const platformFallbackAcc =
      platform === 'wechat'
        ? activeAccountList.find((a) => a.id === 'acc_wechat' || /微信|零钱/.test(a.name))?.id
        : platform === 'alipay'
          ? activeAccountList.find((a) => a.id === 'acc_alipay' || /支付宝|余额宝/.test(a.name))?.id
          : platform === 'bank'
            ? activeAccountList.find((a) => a.subType === 'debit_card')?.id
            : undefined;

    const validAcc = activeAccountList.some((a) => a.id === parsed.accountId)
      ? parsed.accountId
      : platformFallbackAcc ?? defaultFallbackAccId;

    const type: 'expense' | 'income' | 'transfer' =
      parsed.type === 'income' || parsed.type === 'transfer' ? parsed.type : 'expense';

    const validToAcc =
      type === 'transfer'
        ? activeAccountList.some(
            (a) => a.id === parsed.toAccountId && a.id !== validAcc
          )
          ? parsed.toAccountId
          : activeAccountList.find((a) => a.id !== validAcc)?.id ?? null
        : null;

    const rawMerchant = sanitizeOcrText(parsed.merchant);
    const detectedMerchant = matchSavedMerchant(rawMerchant, snapshot.merchants);
    const rawNote = sanitizeOcrText(parsed.note);
    // 识图结果不填充“商户”字段，识别到的商户统一写入备注（note）
    const noteParts: string[] = [];
    if (detectedMerchant) noteParts.push(detectedMerchant);
    if (
      rawNote &&
      rawNote.toLowerCase() !== detectedMerchant.toLowerCase() &&
      !detectedMerchant.toLowerCase().includes(rawNote.toLowerCase())
    ) {
      noteParts.push(rawNote);
    }
    const note = sanitizeOcrText(noteParts.join(' - ')).slice(0, 80);

    const learnedCatId =
      type !== 'transfer' && detectedMerchant
        ? snapshot.merchantCategoryMap?.[normalizeMerchantKey(detectedMerchant).toLowerCase()]
        : undefined;

    const validCat =
      type === 'transfer'
        ? null
        : learnedCatId &&
            snapshot.categories.some(
              (c) => !c.isArchived && c.type === type && c.id === learnedCatId
            )
          ? learnedCatId
          : snapshot.categories.some(
                (c) => !c.isArchived && c.type === type && c.id === parsed.categoryId
              )
            ? parsed.categoryId
            : resolveCategoryByRules(
                `${detectedMerchant} ${rawMerchant} ${note}`,
                detectedMerchant,
                type,
                snapshot.categories,
                snapshot.merchantCategoryMap ?? {}
              );

    const parsedTime =
      typeof parsed.occurredAt === 'string'
        ? parseDateTimeString(parsed.occurredAt, nowTs, { allowTimeOnly: true })
        : null;
    const occurredAt = parsedTime ?? nowTs;

    return {
      id: `ocr_cloud_${nowTs}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
      imageUri: asset.uri,
      platform,
      engine: 'cloud_vision',
      type,
      amount,
      feeAmount: type === 'transfer' ? feeAmount : 0,
      accountId: validAcc,
      toAccountId: validToAcc,
      categoryId: validCat,
      occurredAt,
      merchant: '',
      note,
      confidence: amount > 0 ? 'high' : 'low',
      rawText: rawContent,
    };
  });

  // 多笔列表时过滤掉模型偶发的 0 元空项；单笔时保留以便用户手动补全金额
  if (drafts.length > 1) {
    const nonEmpty = drafts.filter((d) => d.amount > 0);
    if (nonEmpty.length > 0) return nonEmpty;
  }
  return drafts;
}

/**
 * 打开系统相册（支持单张或多张截图多选），自动调用端侧离线 OCR（优先）或云端多模态视觉进行批量解析
 */
export async function pickAndRecognizeScreenshots(
  snapshot: LedgerSnapshot,
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal
): Promise<PickAndRecognizeResult> {
  const nativeAvailable = isNativeOcrAvailable();
  const cloudConfig = snapshot.cloudOcrConfig;
  const cloudReady = Boolean(cloudConfig?.enabled && cloudConfig.apiKey.trim());

  if (!nativeAvailable && !cloudReady) {
    return {
      canceled: false,
      needsSetupGuide: true,
      drafts: [],
      errors: [],
    };
  }

  const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) {
    return {
      canceled: false,
      needsSetupGuide: false,
      drafts: [],
      errors: ['需要授予相册访问权限才能选择支付截图'],
    };
  }

  const pickerResult = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsMultipleSelection: true,
    orderedSelection: true,
    quality: cloudReady ? 0.8 : 1,
    base64: cloudReady,
  });

  if (pickerResult.canceled || !pickerResult.assets || pickerResult.assets.length === 0) {
    return {
      canceled: true,
      needsSetupGuide: false,
      drafts: [],
      errors: [],
    };
  }

  return recognizeScreenshotAssets(pickerResult.assets, snapshot, onProgress, signal);
}

/**
 * 处理其他 App 分享进来的截图（系统分享面板 → 简账），复用与相册选图相同的识别流水线。
 * 调用方需在流程结束后调用 clearSharedImages 清理沙箱文件。
 */
export async function recognizeSharedImages(
  images: SharedImage[],
  snapshot: LedgerSnapshot,
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal
): Promise<PickAndRecognizeResult> {
  const assets: ImagePicker.ImagePickerAsset[] = images.map((image) => ({
    uri: image.uri,
    mimeType: image.mimeType,
    fileName: image.name,
    // 分享图片没有 Base64 字段，云端识图时由 loadDataUrl 按需读取
    base64: undefined,
    width: 0,
    height: 0,
    type: 'image',
    assetId: null,
    duration: null,
    exif: null,
  }));
  const loadDataUrl = (asset: ImagePicker.ImagePickerAsset) =>
    readSharedImageDataUrl(asset.uri);
  return recognizeScreenshotAssets(assets, snapshot, onProgress, signal, loadDataUrl);
}

async function recognizeScreenshotAssets(
  assets: ImagePicker.ImagePickerAsset[],
  snapshot: LedgerSnapshot,
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal,
  loadDataUrl?: (asset: ImagePicker.ImagePickerAsset) => Promise<string>
): Promise<PickAndRecognizeResult> {
  const nativeAvailable = isNativeOcrAvailable();
  const cloudConfig = snapshot.cloudOcrConfig;
  const cloudReady = Boolean(cloudConfig?.enabled && cloudConfig.apiKey.trim());

  if (!nativeAvailable && !cloudReady) {
    return {
      canceled: false,
      needsSetupGuide: true,
      drafts: [],
      errors: [],
    };
  }

  const drafts: ParsedReceiptDraft[] = [];
  const errors: string[] = [];
  const total = assets.length;

  for (let i = 0; i < total; i += 1) {
    if (signal?.aborted) {
      return {
        canceled: true,
        needsSetupGuide: false,
        drafts: [],
        errors: [],
      };
    }

    const asset = assets[i]!;
    onProgress?.(i, total);

    try {
      let itemDrafts: ParsedReceiptDraft[] = [];

      // 1. 优先走端侧原生离线双擎 OCR（Apple Vision / Google ML Kit Chinese）
      if (nativeAvailable) {
        const nativeRes = await recognizeImageWithNativeOcr(asset.uri);
        if (signal?.aborted) {
          return {
            canceled: true,
            needsSetupGuide: false,
            drafts: [],
            errors: [],
          };
        }
        const nativeDrafts = parseReceiptOcrToDrafts(
          {
            fullText: nativeRes.fullText,
            lines: nativeRes.lines,
            imageUri: asset.uri,
            engine: nativeRes.engine,
          },
          snapshot
        ).filter((d) => d.amount > 0);
        if (nativeDrafts.length > 0) {
          itemDrafts = nativeDrafts;
        }
      }

      // 2. 若无原生模块（Expo Go / Web）或原生未识别出金额且用户开启了云端视觉兜底，走多模态 API（支持单笔 & 多笔列表）
      if (itemDrafts.length === 0 && cloudReady && cloudConfig) {
        itemDrafts = await recognizeViaCloudVision(asset, snapshot, cloudConfig, signal, loadDataUrl);
      }

      if (signal?.aborted) {
        return {
          canceled: true,
          needsSetupGuide: false,
          drafts: [],
          errors: [],
        };
      }

      if (itemDrafts.length > 0) {
        drafts.push(...itemDrafts);
      }
    } catch (err: any) {
      if (err instanceof OcrCanceledError || signal?.aborted) {
        return {
          canceled: true,
          needsSetupGuide: false,
          drafts: [],
          errors: [],
        };
      }
      errors.push(`第 ${i + 1} 张截图识别失败：${err?.message || '未知错误'}`);
    }
  }

  onProgress?.(total, total);

  return {
    canceled: false,
    needsSetupGuide: false,
    drafts,
    errors,
  };
}
