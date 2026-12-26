import * as ImagePicker from 'expo-image-picker';
import {
  isNativeOcrAvailable,
  recognizeImageWithNativeOcr,
} from '../../modules/native-ocr';
import { getCategoryDisplayPath } from '../engine/ledgerEngine';
import { CloudOcrConfig, LedgerSnapshot } from '../types/ledger';
import { yuanToCents } from '../utils/money';
import { ParsedReceiptDraft, parseReceiptOcrToDraft } from './receiptParser';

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
  config: CloudOcrConfig
): Promise<ParsedReceiptDraft> {
  const dataUrl = await resolveAssetDataUrl(asset);
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;

  const activeAccounts = snapshot.accounts
    .filter((a) => !a.isArchived)
    .map((a) => `${a.id}: ${a.name}(${a.kind === 'liability' ? '负债/信用' : '资产'})`)
    .join('; ');

  const activeCategories = snapshot.categories
    .filter((c) => !c.isArchived && !c.systemKey)
    .map((c) => {
      const path = getCategoryDisplayPath(snapshot.categories, c.id).label;
      return `${c.id}: [${c.type === 'income' ? '收入' : '支出'}] ${path}`;
    })
    .join('\n');

  const nowIso = new Date().toISOString();
  const prompt = `你是一个精准的中文支付截图记账解析器。请识别这张支付/账单截图（微信、支付宝、云闪付或银行App），并严格只输出一个 JSON 对象（不要输出 markdown 代码块包裹）：
{
  "platform": "wechat" | "alipay" | "bank" | "unknown",
  "type": "expense" | "income" | "transfer",
  "amountYuan": "实付/实际到账金额数字字符串，如 28.50（若有优惠立减必须取最终实付金额）",
  "feeYuan": "手续费数字字符串，无则为 0",
  "occurredAt": "YYYY-MM-DD HH:mm 格式的交易时间，若图中无年份默认当前年（当前参考时间 ${nowIso}）",
  "accountId": "从下方账户列表中选最匹配的ID",
  "toAccountId": "仅当 type 为 transfer（如零钱提现、信用卡还款）时选转入账户ID，否则为 null",
  "categoryId": "当 type 为 expense 或 income 时从下方分类列表中选最贴切的二级或一级分类ID，transfer 时为 null",
  "merchant": "商户简称，如 瑞幸咖啡",
  "note": "商户简称 + 商品说明简述"
}

可选账户列表：
${activeAccounts}

可选分类列表：
${activeCategories}`;

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey.trim()}`,
    },
    body: JSON.stringify({
      model: config.model.trim() || 'qwen-vl-max',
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
    }),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`云端识图请求失败 (${response.status}): ${errText.slice(0, 120)}`);
  }

  const data: any = await response.json();
  const rawContent: string = data?.choices?.[0]?.message?.content ?? '';
  const jsonMatch = /\{[\s\S]*\}/.exec(rawContent);
  if (!jsonMatch) {
    throw new Error('云端模型未返回有效的账单 JSON');
  }

  const parsed = JSON.parse(jsonMatch[0]);
  const amount = Math.max(0, yuanToCents(String(parsed.amountYuan ?? '0')) || 0);
  const feeAmount = Math.max(0, yuanToCents(String(parsed.feeYuan ?? '0')) || 0);

  const fallbackAccId =
    snapshot.lastUsedAccountId ??
    snapshot.accounts.find((a) => !a.isArchived)?.id ??
    '';

  const validAcc = snapshot.accounts.some((a) => !a.isArchived && a.id === parsed.accountId)
    ? parsed.accountId
    : fallbackAccId;

  const type: 'expense' | 'income' | 'transfer' =
    parsed.type === 'income' || parsed.type === 'transfer' ? parsed.type : 'expense';

  const validCat =
    type === 'transfer'
      ? null
      : snapshot.categories.some(
            (c) => !c.isArchived && c.type === type && c.id === parsed.categoryId
          )
        ? parsed.categoryId
        : snapshot.categories.find(
            (c) => !c.isArchived && c.type === type && c.parentId === null
          )?.id ?? null;

  let occurredAt = Date.now();
  if (typeof parsed.occurredAt === 'string') {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{1,2})/.exec(
      parsed.occurredAt.trim()
    );
    if (m) {
      occurredAt = new Date(
        Number(m[1]),
        Number(m[2]) - 1,
        Number(m[3]),
        Number(m[4]),
        Number(m[5])
      ).getTime();
    }
  }

  return {
    id: `ocr_cloud_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    imageUri: asset.uri,
    platform: parsed.platform ?? 'unknown',
    engine: 'cloud_vision',
    type,
    amount,
    feeAmount: type === 'transfer' ? feeAmount : 0,
    accountId: validAcc,
    toAccountId: type === 'transfer' ? parsed.toAccountId ?? null : null,
    categoryId: validCat,
    occurredAt,
    merchant: String(parsed.merchant ?? '').trim(),
    note: String(parsed.note ?? parsed.merchant ?? '').trim(),
    confidence: amount > 0 ? 'high' : 'low',
    rawText: rawContent,
  };
}

/**
 * 打开系统相册（支持单张或多张截图多选），自动调用端侧离线 OCR（优先）或云端多模态视觉进行批量解析
 */
export async function pickAndRecognizeScreenshots(
  snapshot: LedgerSnapshot,
  onProgress?: (done: number, total: number) => void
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

  const drafts: ParsedReceiptDraft[] = [];
  const errors: string[] = [];
  const total = pickerResult.assets.length;

  for (let i = 0; i < total; i += 1) {
    const asset = pickerResult.assets[i]!;
    onProgress?.(i, total);

    try {
      let draft: ParsedReceiptDraft | null = null;

      // 1. 优先走端侧原生离线双擎 OCR（Apple Vision / Google ML Kit Chinese）
      if (nativeAvailable) {
        const nativeRes = await recognizeImageWithNativeOcr(asset.uri);
        draft = parseReceiptOcrToDraft(
          {
            fullText: nativeRes.fullText,
            lines: nativeRes.lines,
            imageUri: asset.uri,
            engine: nativeRes.engine,
          },
          snapshot
        );
      }

      // 2. 若无原生模块（Expo Go / Web）或原生未识别出金额且用户开启了云端视觉兜底，走多模态 API
      if ((!draft || draft.amount <= 0) && cloudReady && cloudConfig) {
        draft = await recognizeViaCloudVision(asset, snapshot, cloudConfig);
      }

      if (draft) {
        drafts.push(draft);
      }
    } catch (err: any) {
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
