#!/usr/bin/env node
/**
 * 识图 API 批量准确率与耗时对比评测脚本
 *
 * 用法：
 *   npm run eval:ocr
 *   node scripts/eval-ocr-apis.mjs --provider zhipu   # 仅测单个服务商
 *
 * 目录约定（均在 ocr-eval/ 下，隐私文件已加入 .gitignore）：
 *   ocr-eval/providers.json   服务商与 API Key 配置（参考 providers.example.json）
 *   ocr-eval/images/          待测支付截图目录（支持 jpg/jpeg/png/webp）
 *   ocr-eval/cases.json       可选：标准答案配置（参考 cases.example.json）
 *                             若未创建 cases.json，会自动扫描 images/ 下全部图片并输出各模型识别结果对比
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const EVAL_DIR = path.join(ROOT_DIR, 'ocr-eval');
const IMAGES_DIR = path.join(EVAL_DIR, 'images');
const PROVIDERS_PATH = path.join(EVAL_DIR, 'providers.json');
const CASES_PATH = path.join(EVAL_DIR, 'cases.json');
const PROMPTS_PATH = path.join(ROOT_DIR, 'src', 'ocr', 'ocrPrompts.json');

const PROMPT_CATALOG = JSON.parse(fs.readFileSync(PROMPTS_PATH, 'utf8'));
const TIMEOUT_MS = 35_000;

// 与 App 默认种子账户/分类保持一致，确保评测 Prompt 与真实运行环境对齐
const DEFAULT_ACCOUNTS_PROMPT = [
  'acc_wechat: 微信零钱(资产-微信/支付宝)',
  'acc_alipay: 支付宝(资产-微信/支付宝)',
  'acc_debit: 储蓄卡(资产-储蓄卡)',
  'acc_cash: 现金(资产-现金)',
  'acc_credit_card: 信用卡(负债/信用-信用卡)',
  'acc_huabei: 花呗(负债/信用-花呗/白条)',
].join('; ');

const DEFAULT_CATEGORIES_PROMPT = [
  'cat_food_meals: [支出] 餐饮 / 三餐堂食',
  'cat_food_takeout: [支出] 餐饮 / 外卖',
  'cat_food_drink: [支出] 餐饮 / 咖啡奶茶',
  'cat_food_grocery: [支出] 餐饮 / 买菜水果',
  'cat_food_party: [支出] 餐饮 / 请客聚餐',
  'cat_trans_subway: [支出] 交通 / 公交地铁',
  'cat_trans_taxi: [支出] 交通 / 打车',
  'cat_trans_fuel: [支出] 交通 / 加油充电',
  'cat_trans_park: [支出] 交通 / 停车过路',
  'cat_trans_trip: [支出] 交通 / 火车机票',
  'cat_shop_daily: [支出] 购物 / 日用百货',
  'cat_shop_clothes: [支出] 购物 / 服饰鞋包',
  'cat_shop_digital: [支出] 购物 / 数码电器',
  'cat_shop_beauty: [支出] 购物 / 护肤美妆',
  'cat_house_rent: [支出] 居住 / 房租房贷',
  'cat_house_utility: [支出] 居住 / 水电燃气',
  'cat_house_net: [支出] 居住 / 话费宽带',
  'cat_house_prop: [支出] 居住 / 物业家政',
  'cat_fun_movie: [支出] 娱乐 / 电影演出',
  'cat_fun_sub: [支出] 娱乐 / 会员订阅',
  'cat_fun_travel: [支出] 娱乐 / 旅行度假',
  'cat_med_clinic: [支出] 医疗 / 门诊挂号',
  'cat_med_drug: [支出] 医疗 / 买药体检',
  'cat_sal_base: [收入] 薪资 / 基本工资',
  'cat_inv_profit: [收入] 理财 / 理财收益',
  'cat_gift_redpack: [收入] 人情礼金 / 红包礼金',
  'cat_in_subsidy: [收入] 其他收入 / 补贴退税',
].join('\n');

const PLACEHOLDER_REGEX =
  /^(?:unknown(?:\s+(?:merchant|shop|store|item|goods|platform|source|note))?|null|none|nil|undefined|n\/a|na|nan|empty|unrecognized|unidentified|not\s+(?:available|applicable|found)|未知(?:商户|商家|商品|来源|平台|备注|名称)?|无(?:备注|说明|商户|商品)?|暂无(?:备注|说明|商户|商品)?|没有|空|未识别|无法识别|不详|[-—–_/\\·.,，。、\s]+)$/i;

function sanitizeText(raw) {
  if (raw === null || raw === undefined) return '';
  const trimmed = String(raw).trim();
  if (!trimmed || PLACEHOLDER_REGEX.test(trimmed)) return '';
  if (/\s+[-+/]\s+/.test(trimmed)) {
    return trimmed
      .split(/\s+[-+/]\s+/)
      .map((p) => p.trim())
      .filter((p) => p && !PLACEHOLDER_REGEX.test(p))
      .join(' - ');
  }
  return trimmed;
}

function toCents(val) {
  if (val === null || val === undefined || val === '') return NaN;
  const cleaned = String(val).replace(/[¥￥,\s元]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatLocalDate(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function formatLocalDateTime(d) {
  return `${formatLocalDate(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function normalizeOccurredAt(raw, nowDate = new Date()) {
  const cleaned = sanitizeText(raw);
  if (!cleaned) {
    return { date: formatLocalDate(nowDate), time: `${pad2(nowDate.getHours())}:${pad2(nowDate.getMinutes())}`, defaulted: true };
  }
  const full = /(20\d{2})\s*[年\-/.]\s*(\d{1,2})\s*[月\-/.]\s*(\d{1,2})\s*日?\s+(\d{1,2})\s*[:：]\s*(\d{1,2})/.exec(cleaned);
  if (full) {
    return {
      date: `${full[1]}-${pad2(Number(full[2]))}-${pad2(Number(full[3]))}`,
      time: `${pad2(Number(full[4]))}:${pad2(Number(full[5]))}`,
      defaulted: false,
    };
  }
  const noYear = /(?:^|\D)(\d{1,2})\s*[月\-/]\s*(\d{1,2})\s*日?\s+(\d{1,2})\s*[:：]\s*(\d{1,2})/.exec(cleaned);
  if (noYear) {
    let year = nowDate.getFullYear();
    const cand = new Date(year, Number(noYear[1]) - 1, Number(noYear[2]), Number(noYear[3]), Number(noYear[4]));
    if (cand.getTime() > nowDate.getTime() + 24 * 60 * 60 * 1000) year -= 1;
    return {
      date: `${year}-${pad2(Number(noYear[1]))}-${pad2(Number(noYear[2]))}`,
      time: `${pad2(Number(noYear[3]))}:${pad2(Number(noYear[4]))}`,
      defaulted: false,
    };
  }
  const dateOnly = /(20\d{2})\s*[年\-/.]\s*(\d{1,2})\s*[月\-/.]\s*(\d{1,2})\s*日?/.exec(cleaned);
  if (dateOnly) {
    return {
      date: `${dateOnly[1]}-${pad2(Number(dateOnly[2]))}-${pad2(Number(dateOnly[3]))}`,
      time: `${pad2(nowDate.getHours())}:${pad2(nowDate.getMinutes())}`,
      defaulted: false,
    };
  }
  const timeOnly = /(?:^|今天|今日|\s)(\d{1,2})\s*[:：]\s*(\d{1,2})(?:\s*[:：]\s*\d{1,2})?\s*$/.exec(cleaned);
  if (timeOnly) {
    return {
      date: formatLocalDate(nowDate),
      time: `${pad2(Number(timeOnly[1]))}:${pad2(Number(timeOnly[2]))}`,
      defaulted: false,
    };
  }
  return { date: formatLocalDate(nowDate), time: `${pad2(nowDate.getHours())}:${pad2(nowDate.getMinutes())}`, defaulted: true };
}

function resolvePromptProfile(provider) {
  const haystack = `${provider.model || ''} ${provider.baseUrl || ''} ${provider.id || ''}`.toLowerCase();
  const profiles = Object.values(PROMPT_CATALOG.profiles);
  for (const profile of profiles) {
    if ((profile.matchKeywords || []).some((kw) => haystack.includes(String(kw).toLowerCase()))) {
      return profile;
    }
  }
  return PROMPT_CATALOG.profiles[PROMPT_CATALOG.defaultProfileId] || profiles[0];
}

function buildPromptForProvider(provider, nowDate) {
  const todayYmd = formatLocalDate(nowDate);
  const nowYear = String(nowDate.getFullYear());
  const nowLocal = formatLocalDateTime(nowDate);
  const profile = resolvePromptProfile(provider);
  const template =
    typeof provider.prompt === 'string' && provider.prompt.trim()
      ? provider.prompt.trim()
      : profile.template;

  let rendered = template
    .replace(/\{\{nowLocal\}\}/g, nowLocal)
    .replace(/\{\{todayYmd\}\}/g, todayYmd)
    .replace(/\{\{nowYear\}\}/g, nowYear)
    .replace(/\{\{accounts\}\}/g, DEFAULT_ACCOUNTS_PROMPT)
    .replace(/\{\{categories\}\}/g, DEFAULT_CATEGORIES_PROMPT);

  if (!template.includes('{{accounts}}')) {
    rendered += `\n\n可选账户列表：\n${DEFAULT_ACCOUNTS_PROMPT}`;
  }
  if (!template.includes('{{categories}}')) {
    rendered += `\n\n可选分类列表：\n${DEFAULT_CATEGORIES_PROMPT}`;
  }

  return {
    profile,
    isCustom: Boolean(typeof provider.prompt === 'string' && provider.prompt.trim()),
    prompt: rendered,
  };
}

function extractBillItems(rawContent) {
  const cleaned = String(rawContent ?? '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```(?:json)?\s*/gi, '')
    .replace(/```/g, '')
    .trim();

  if (!cleaned) {
    throw new Error('模型未返回有效 JSON');
  }

  let parsed = null;
  const tryParse = (text) => {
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
      throw new Error('模型返回的 JSON 格式异常');
    }
  }

  let list = [];
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const arrayField =
      parsed.items ?? parsed.bills ?? parsed.transactions ?? parsed.records ?? parsed.data;
    list = Array.isArray(arrayField) ? arrayField : [parsed];
  }

  const valid = list.filter((x) => x && typeof x === 'object' && !Array.isArray(x));
  if (valid.length === 0) {
    throw new Error('模型未返回有效账单对象');
  }
  return valid;
}

function imageFileToDataUrl(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const mimeMap = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
  };
  const mime = mimeMap[ext] || 'image/jpeg';
  const buf = fs.readFileSync(filePath);
  return `data:${mime};base64,${buf.toString('base64')}`;
}

function maskApiKey(key) {
  const s = String(key ?? '').trim();
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

function summarizeDataUrl(dataUrl) {
  const commaIdx = dataUrl.indexOf(',');
  const header = commaIdx > 0 ? dataUrl.slice(0, commaIdx) : 'data:image/*;base64';
  const b64Len = commaIdx > 0 ? dataUrl.length - commaIdx - 1 : dataUrl.length;
  const approxKb = Math.round((b64Len * 3) / 4 / 1024);
  return `${header},<base64 省略, 约 ${approxKb} KB, ${b64Len} chars>`;
}

async function callVisionApi(provider, dataUrl, prompt) {
  const endpoint = `${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const requestBody = {
    model: provider.model,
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

  // 用于日志展示的入参（脱敏 Key，省略超长图片 Base64 本体）
  const requestLog = {
    method: 'POST',
    url: endpoint,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${maskApiKey(provider.apiKey)}`,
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
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const t0 = Date.now();
  let httpStatus = null;
  let rawResponseText = '';
  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${provider.apiKey.trim()}`,
      },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });
    httpStatus = resp.status;
    rawResponseText = await resp.text().catch(() => '');
    const elapsedMs = Date.now() - t0;

    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}: ${rawResponseText.slice(0, 200)}`);
    }

    let json;
    try {
      json = JSON.parse(rawResponseText);
    } catch {
      throw new Error(`响应体不是有效 JSON: ${rawResponseText.slice(0, 200)}`);
    }

    const rawContent = json?.choices?.[0]?.message?.content ?? '';
    const items = extractBillItems(rawContent);
    return {
      ok: true,
      httpStatus,
      elapsedMs,
      requestLog,
      rawResponseText,
      responseJson: json,
      items,
      parsed: items[0],
      rawContent,
    };
  } catch (err) {
    const elapsedMs = Date.now() - t0;
    const msg =
      err?.name === 'AbortError'
        ? `请求超时 (>${TIMEOUT_MS / 1000}s)`
        : err?.message || String(err);
    return {
      ok: false,
      httpStatus,
      elapsedMs,
      requestLog,
      rawResponseText,
      error: msg,
      rawContent: '',
    };
  } finally {
    clearTimeout(timer);
  }
}

function printApiCallLog(index, total, imageName, provider, res) {
  console.log(`\n  ┌─ [${index}/${total}] ${provider.name} | 图片: ${imageName}`);
  console.log(`  │ 状态: ${res.ok ? '✅ 成功' : '❌ 失败'} | HTTP: ${res.httpStatus ?? 'N/A'} | 耗时: ${(res.elapsedMs / 1000).toFixed(2)}s`);
  console.log(`  ├─【入参 Request】`);
  console.log(
    JSON.stringify(res.requestLog, null, 2)
      .split('\n')
      .map((line) => `  │   ${line}`)
      .join('\n')
  );
  console.log(`  ├─【出参 Response】`);
  if (res.rawResponseText) {
    let prettyResp = res.rawResponseText;
    try {
      prettyResp = JSON.stringify(JSON.parse(res.rawResponseText), null, 2);
    } catch {
      // keep raw text
    }
    console.log(
      prettyResp
        .split('\n')
        .map((line) => `  │   ${line}`)
        .join('\n')
    );
  } else {
    console.log(`  │   (无响应体: ${res.error || '未知错误'})`);
  }
  console.log(`  └────────────────────────────────────────────────────────`);
}

function loadCases() {
  if (fs.existsSync(CASES_PATH)) {
    const raw = JSON.parse(fs.readFileSync(CASES_PATH, 'utf8'));
    if (Array.isArray(raw) && raw.length > 0) return raw;
  }
  if (!fs.existsSync(IMAGES_DIR)) {
    fs.mkdirSync(IMAGES_DIR, { recursive: true });
    return [];
  }
  const files = fs
    .readdirSync(IMAGES_DIR)
    .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
    .sort();
  return files.map((f) => ({ image: f, desc: f, expected: null }));
}

function parseCliArgs() {
  const args = process.argv.slice(2);
  let providerFilter = null;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--provider' && args[i + 1]) {
      providerFilter = args[i + 1];
      i += 1;
    }
  }
  return { providerFilter };
}

function pct(hit, total) {
  if (total === 0) return '-';
  return `${Math.round((hit / total) * 100)}% (${hit}/${total})`;
}

async function main() {
  const { providerFilter } = parseCliArgs();

  if (!fs.existsSync(PROVIDERS_PATH)) {
    console.log('❌ 未找到 ocr-eval/providers.json');
    console.log('👉 请先复制 ocr-eval/providers.example.json 为 ocr-eval/providers.json 并填入你的 API Key：');
    console.log('   cp ocr-eval/providers.example.json ocr-eval/providers.json');
    process.exit(1);
  }

  let providers = JSON.parse(fs.readFileSync(PROVIDERS_PATH, 'utf8')).filter(
    (p) => p.enabled !== false && p.apiKey && !String(p.apiKey).startsWith('YOUR_')
  );
  if (providerFilter) {
    providers = providers.filter((p) => p.id === providerFilter || p.name === providerFilter);
  }

  if (providers.length === 0) {
    console.log('❌ ocr-eval/providers.json 中没有已启用且填写了真实 API Key 的服务商。');
    process.exit(1);
  }

  const cases = loadCases();
  if (cases.length === 0) {
    console.log('❌ ocr-eval/images/ 目录下还没有测试截图。');
    console.log('👉 请放入 3~10 张支付截图到 ocr-eval/images/（可选配置 ocr-eval/cases.json 写标准答案）后再运行。');
    process.exit(1);
  }

  const nowDate = new Date();
  const hasAnyExpected = cases.some((c) => c.expected && Object.keys(c.expected).length > 0);

  console.log(`\n🚀 开始评测：共 ${providers.length} 个服务商 × ${cases.length} 张截图 (${hasAnyExpected ? '标准答案打分模式' : '无答案横向预览模式'})\n`);

  const summaryRows = [];
  const detailSections = [];

  for (const provider of providers) {
    const { profile, isCustom, prompt } = buildPromptForProvider(provider, nowDate);
    console.log(
      `=== 正在测试: ${provider.name} (${provider.model}) | 提示词: ${profile.name}${isCustom ? ' [自定义]' : ' [默认]'} ===`
    );
    const stats = {
      total: cases.length,
      jsonOk: 0,
      amountHit: 0,
      amountTotal: 0,
      typeHit: 0,
      typeTotal: 0,
      dateHit: 0,
      dateTotal: 0,
      merchantHit: 0,
      merchantTotal: 0,
      totalMs: 0,
    };

    const caseDetails = [];

    for (let i = 0; i < cases.length; i += 1) {
      const c = cases[i];
      const imgPath = path.isAbsolute(c.image) ? c.image : path.join(IMAGES_DIR, c.image);
      if (!fs.existsSync(imgPath)) {
        console.log(`  [${i + 1}/${cases.length}] ⚠️ 图片不存在: ${c.image}`);
        continue;
      }

      const dataUrl = imageFileToDataUrl(imgPath);
      const res = await callVisionApi(provider, dataUrl, prompt);
      stats.totalMs += res.elapsedMs;

      printApiCallLog(i + 1, cases.length, c.image, provider, res);

      if (!res.ok) {
        console.log(`  ↳ 结论: ❌ ${c.image} -> ${res.error}`);
        caseDetails.push({ caseInfo: c, res, diffs: [`调用失败: ${res.error}`] });
        continue;
      }

      stats.jsonOk += 1;
      const normalizedItems = res.items.map((p) => {
        const gotType = p.type || 'expense';
        const gotDt = normalizeOccurredAt(p.occurredAt, nowDate);
        const gotMerchant = sanitizeText(p.merchant);
        const gotNote = sanitizeText(p.note) || gotMerchant;
        return {
          platform: p.platform || 'unknown',
          gotType,
          amountYuan: p.amountYuan,
          amountCents: toCents(p.amountYuan),
          date: gotDt.date,
          time: gotDt.time,
          merchant: gotMerchant,
          note: gotNote,
          categoryId: p.categoryId ?? null,
          accountId: p.accountId ?? null,
        };
      });

      const first = normalizedItems[0];
      const diffs = [];

      if (c.expected && first) {
        if (c.expected.amountYuan !== undefined) {
          stats.amountTotal += 1;
          const expCents = toCents(c.expected.amountYuan);
          if (first.amountCents === expCents) stats.amountHit += 1;
          else diffs.push(`金额: 期望 ${c.expected.amountYuan}，实际 ${first.amountYuan}`);
        }
        if (c.expected.type !== undefined) {
          stats.typeTotal += 1;
          if (first.gotType === c.expected.type) stats.typeHit += 1;
          else diffs.push(`类型: 期望 ${c.expected.type}，实际 ${first.gotType}`);
        }
        if (c.expected.date !== undefined) {
          stats.dateTotal += 1;
          const expDate = c.expected.date === 'TODAY' ? formatLocalDate(nowDate) : c.expected.date;
          if (first.date === expDate) stats.dateHit += 1;
          else diffs.push(`日期: 期望 ${expDate}，实际 ${first.date}`);
        }
        if (c.expected.merchant !== undefined) {
          stats.merchantTotal += 1;
          const expM = sanitizeText(c.expected.merchant).toLowerCase();
          const gotM = first.merchant.toLowerCase();
          const matched =
            expM === '' ? gotM === '' : gotM.includes(expM) || expM.includes(gotM);
          if (matched) stats.merchantHit += 1;
          else diffs.push(`商户: 期望 "${c.expected.merchant}"，实际 "${first.merchant}"`);
        }
      }

      const badge = diffs.length === 0 ? '✅' : '⚠️';
      console.log(`  ↳ 结论: ${badge} 共解析出 ${normalizedItems.length} 笔账单：`);
      normalizedItems.forEach((n, idx) => {
        console.log(
          `     #${idx + 1} [${n.platform}] ${n.gotType} ¥${n.amountYuan ?? '?'} | ${n.date} ${n.time} | 账户:${n.accountId} | 分类:${n.categoryId} | 商户:${n.merchant || '(空)'} | 备注:${n.note || '(空)'}`
        );
      });
      if (diffs.length > 0) {
        console.log(`  ↳ 差异: ${diffs.join('；')}`);
      }

      caseDetails.push({
        caseInfo: c,
        res,
        normalizedItems,
        diffs,
      });
    }

    const avgSec = (stats.totalMs / Math.max(1, stats.total) / 1000).toFixed(2);
    summaryRows.push({
      provider: `${provider.name} (\`${provider.model}\`)`,
      jsonRate: pct(stats.jsonOk, stats.total),
      amountRate: pct(stats.amountHit, stats.amountTotal),
      typeRate: pct(stats.typeHit, stats.typeTotal),
      dateRate: pct(stats.dateHit, stats.dateTotal),
      merchantRate: pct(stats.merchantHit, stats.merchantTotal),
      avgSec: `${avgSec}s`,
    });

    detailSections.push({ provider, caseDetails });
    console.log('');
  }

  // 生成 Markdown 报告
  const mdLines = [
    `# 识图 API 评测报告`,
    ``,
    `- 评测时间：${formatLocalDateTime(nowDate)}`,
    `- 测试样本数：${cases.length} 张`,
    ``,
    `## 一、总览对比`,
    ``,
    `| 服务商 / 模型 | JSON 成功率 | 金额准确率 | 方向准确率 | 日期准确率 | 商户命中率 | 平均耗时 |`,
    `| :--- | :---: | :---: | :---: | :---: | :---: | :---: |`,
    ...summaryRows.map(
      (r) =>
        `| ${r.provider} | ${r.jsonRate} | ${r.amountRate} | ${r.typeRate} | ${r.dateRate} | ${r.merchantRate} | ${r.avgSec} |`
    ),
    ``,
    `## 二、逐张明细与错题排查`,
    ``,
  ];

  for (const sec of detailSections) {
    mdLines.push(`### ${sec.provider.name} (\`${sec.provider.model}\`)`, '');
    for (const d of sec.caseDetails) {
      const title = d.caseInfo.desc || d.caseInfo.image;
      if (!d.res.ok) {
        mdLines.push(
          `- ❌ **${title}** (HTTP ${d.res.httpStatus ?? 'N/A'}, ${(d.res.elapsedMs / 1000).toFixed(2)}s)：${d.diffs.join('；')}`
        );
      } else {
        const status = d.diffs.length === 0 ? '✅' : '⚠️';
        mdLines.push(
          `- ${status} **${title}** (HTTP ${d.res.httpStatus}, ${(d.res.elapsedMs / 1000).toFixed(2)}s，共 ${d.normalizedItems.length} 笔)：`
        );
        d.normalizedItems.forEach((n, idx) => {
          mdLines.push(
            `  - #${idx + 1} \`[${n.platform}]\` \`${n.gotType}\` | ¥${n.amountYuan} | ${n.date} ${n.time} | 账户:\`${n.accountId}\` | 分类:\`${n.categoryId}\` | 商户:${n.merchant || '(空)'} | 备注:${n.note || '(空)'}`
          );
        });
        if (d.diffs.length > 0) {
          mdLines.push(`  - 差异：${d.diffs.join('；')}`);
        }
      }

      let prettyResp = d.res.rawResponseText || `(无响应体: ${d.res.error || '未知错误'})`;
      if (d.res.rawResponseText) {
        try {
          prettyResp = JSON.stringify(JSON.parse(d.res.rawResponseText), null, 2);
        } catch {
          // keep raw
        }
      }
      mdLines.push(
        `  <details><summary>查看本次 API 入参与出参</summary>`,
        ``,
        `  **入参 (Request)**`,
        `  \`\`\`json`,
        ...JSON.stringify(d.res.requestLog, null, 2)
          .split('\n')
          .map((l) => `  ${l}`),
        `  \`\`\``,
        ``,
        `  **出参 (Response)**`,
        `  \`\`\`json`,
        ...prettyResp.split('\n').map((l) => `  ${l}`),
        `  \`\`\``,
        `  </details>`
      );
    }
    mdLines.push('');
  }

  const stamp = `${nowDate.getFullYear()}${pad2(nowDate.getMonth() + 1)}${pad2(nowDate.getDate())}-${pad2(nowDate.getHours())}${pad2(nowDate.getMinutes())}`;
  const reportPath = path.join(EVAL_DIR, `report-${stamp}.md`);
  fs.writeFileSync(reportPath, mdLines.join('\n'), 'utf8');

  console.log('📊 汇总对比：');
  console.table(summaryRows);
  console.log(`📝 详细报告已生成：${path.relative(ROOT_DIR, reportPath)}\n`);
}

main().catch((err) => {
  console.error('评测脚本运行出错:', err);
  process.exit(1);
});
