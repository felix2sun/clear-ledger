import {
  createExpenseOrIncome,
  createTransfer,
  getCategoryDisplayPath,
  getTransactionLedgerId,
  resolveWritableLedgerId,
} from '../engine/ledgerEngine';
import { ensureV3Collections } from '../engine/v3Engine';
import { normalizeMerchantKey, parseReceiptOcrToDraft } from '../ocr/receiptParser';
import { ALL_LEDGERS_VIEW_ID, DEFAULT_LEDGER_ID, LedgerSnapshot, Transaction } from '../types/ledger';
import { formatDateTimeShort } from '../utils/date';
import { yuanToCents } from '../utils/money';

function escapeCsvCell(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * 导出账本流水为带 UTF-8 BOM 头的标准 CSV 字符串（Excel / WPS 直接双击打开中文不乱码）
 */
export function exportTransactionsToCsv(
  snapshot: LedgerSnapshot,
  scopeLedgerId: string = ALL_LEDGERS_VIEW_ID
): string {
  const norm = ensureV3Collections(snapshot);
  const filterByLedger = Boolean(scopeLedgerId && scopeLedgerId !== ALL_LEDGERS_VIEW_ID);

  const ledgerNameMap = new Map<string, string>();
  for (const l of norm.ledgers ?? []) {
    ledgerNameMap.set(l.id, l.name);
  }
  const accNameMap = new Map<string, string>();
  for (const a of norm.accounts) {
    accNameMap.set(a.id, a.name);
  }
  const tagNameMap = new Map<string, string>();
  for (const t of norm.tags) {
    tagNameMap.set(t.id, t.name);
  }

  const typeLabelMap: Record<Transaction['type'], string> = {
    expense: '支出',
    income: '收入',
    transfer: '转账',
    refund: '退款',
    reimbursement_settle: '报销入账',
    balance_adjustment: '余额平账',
  };

  const headers = [
    '交易时间',
    '账本',
    '交易类型',
    '一级分类',
    '二级分类',
    '金额(元)',
    '手续费(元)',
    '主账户',
    '转入账户',
    '报销状态',
    '标签',
    '备注',
    '单号标识',
  ];

  const rows = norm.transactions
    .filter((tx) => (!filterByLedger ? true : getTransactionLedgerId(tx) === scopeLedgerId))
    .sort((a, b) => b.occurredAt - a.occurredAt);

  const lines: string[] = [headers.map(escapeCsvCell).join(',')];

  for (const tx of rows) {
    const lId = getTransactionLedgerId(tx);
    const ledgerName = ledgerNameMap.get(lId) ?? '日常账本';
    const catPath = getCategoryDisplayPath(norm.categories, tx.categoryId);
    const primaryName = catPath.primary?.name ?? '';
    const secondaryName = catPath.secondary?.name ?? '';
    const amountYuan = (tx.amount / 100).toFixed(2);
    const feeYuan = tx.feeAmount > 0 ? (tx.feeAmount / 100).toFixed(2) : '0.00';
    const mainAcc = accNameMap.get(tx.accountId) ?? '';
    const toAcc = tx.toAccountId ? accNameMap.get(tx.toAccountId) ?? '' : '';
    const reimbLabel =
      tx.reimbursableStatus === 'pending'
        ? '待报销'
        : tx.reimbursableStatus === 'settled'
          ? '已报销'
          : '';
    const tagsStr = tx.tagIds
      .map((id) => tagNameMap.get(id))
      .filter(Boolean)
      .join('|');

    lines.push(
      [
        formatDateTimeShort(tx.occurredAt),
        ledgerName,
        typeLabelMap[tx.type] ?? tx.type,
        primaryName,
        secondaryName,
        amountYuan,
        feeYuan,
        mainAcc,
        toAcc,
        reimbLabel,
        tagsStr,
        tx.note,
        tx.externalRef ?? tx.id,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  return '\uFEFF' + lines.join('\r\n');
}

// ==================== RFC-4180 CSV 解析与微信/支付宝/标准账单导入 ====================

export function parseCsvRows(rawCsv: string): string[][] {
  const cleaned = rawCsv.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          currentCell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentCell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentCell.trim());
      currentCell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && cleaned[i + 1] === '\n') {
        i += 1;
      }
      currentRow.push(currentCell.trim());
      if (currentRow.some((c) => c.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentCell = '';
    } else {
      currentCell += ch;
    }
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell.trim());
    if (currentRow.some((c) => c.length > 0)) {
      rows.push(currentRow);
    }
  }

  return rows;
}

export type CsvDetectedSource = 'wechat' | 'alipay' | 'standard';

export interface CsvImportCandidate {
  id: string;
  type: 'expense' | 'income' | 'transfer';
  amount: number;
  feeAmount: number;
  accountId: string;
  toAccountId: string | null;
  categoryId: string | null;
  occurredAt: number;
  merchant: string;
  note: string;
  externalRef: string;
}

export interface CsvParsePreviewResult {
  source: CsvDetectedSource;
  candidates: CsvImportCandidate[];
  duplicateSkipped: number;
  ignoredStatusSkipped: number;
}

function parseFlexibleTime(str: string, fallbackTs: number): number {
  const s = str.trim();
  const m =
    /^(\d{4})[\-/年.](\d{1,2})[\-/月.](\d{1,2})日?(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/.exec(
      s
    );
  if (m) {
    return new Date(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      m[4] ? Number(m[4]) : 12,
      m[5] ? Number(m[5]) : 0,
      m[6] ? Number(m[6]) : 0
    ).getTime();
  }
  return fallbackTs;
}

const CLOSED_OR_INVALID_STATUS_REGEX =
  /交易关闭|未付款|等待付款|支付失败|充值失败|解冻|已全额退款|退款关闭/;

export function parseCsvBillsForImport(
  rawCsv: string,
  snapshot: LedgerSnapshot,
  nowTs: number = Date.now()
): CsvParsePreviewResult {
  const norm = ensureV3Collections(snapshot, nowTs);
  const allRows = parseCsvRows(rawCsv);
  if (allRows.length < 2) {
    throw new Error('CSV 内容为空或格式无法识别');
  }

  // 自动向下扫描定位真正的表头行（跳过微信支付/支付宝顶部的 15~25 行账单说明头）
  let headerRowIdx = -1;
  for (let i = 0; i < Math.min(allRows.length, 45); i += 1) {
    const row = allRows[i]!;
    const joined = row.join('|');
    if (
      (joined.includes('交易时间') || joined.includes('日期')) &&
      (joined.includes('金额') || joined.includes('收/支') || joined.includes('交易类型'))
    ) {
      headerRowIdx = i;
      break;
    }
  }

  if (headerRowIdx === -1) {
    throw new Error('未找到包含「交易时间/日期」与「金额」的 CSV 表头行');
  }

  const headerRow = allRows[headerRowIdx]!.map((h) => h.replace(/\s+/g, ''));
  const headerJoined = headerRow.join('|');

  let source: CsvDetectedSource = 'standard';
  if (headerJoined.includes('商户单号') || rawCsv.includes('微信支付账单')) {
    source = 'wechat';
  } else if (
    headerJoined.includes('收/付款方式') ||
    headerJoined.includes('商家订单号') ||
    rawCsv.includes('支付宝')
  ) {
    source = 'alipay';
  }

  const colIdx = (names: string[]): number => {
    for (const name of names) {
      const idx = headerRow.findIndex((h) => h === name || h.includes(name));
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const idxTime = colIdx(['交易时间', '日期', '时间']);
  const idxDirection = colIdx(['收/支', '交易类型', '类型']);
  const idxTxSubType = colIdx(['交易类型', '交易分类']);
  const idxPrimaryCat = colIdx(['一级分类', '分类']);
  const idxSecondaryCat = colIdx(['二级分类']);
  const idxMerchant = colIdx(['交易对方', '商户']);
  const idxGoods = colIdx(['商品说明', '商品']);
  const idxAmount = colIdx(['金额(元)', '金额']);
  const idxFee = colIdx(['手续费(元)', '手续费', '服务费']);
  const idxAccount = colIdx(['支付方式', '收/付款方式', '主账户', '账户']);
  const idxToAccount = colIdx(['转入账户']);
  const idxStatus = colIdx(['当前状态', '交易状态']);
  const idxOrderNo = colIdx(['交易单号', '交易订单号', '单号标识']);
  const idxNote = colIdx(['备注']);

  if (idxTime === -1 || idxAmount === -1) {
    throw new Error('CSV 表头缺少必要的「交易时间」或「金额」列');
  }

  const existingRefs = new Set<string>();
  for (const tx of norm.transactions) {
    if (tx.externalRef) existingRefs.add(tx.externalRef);
    existingRefs.add(tx.id);
  }

  const candidates: CsvImportCandidate[] = [];
  let duplicateSkipped = 0;
  let ignoredStatusSkipped = 0;

  for (let r = headerRowIdx + 1; r < allRows.length; r += 1) {
    const row = allRows[r]!;
    if (row.length < 3) continue;

    const timeStr = (row[idxTime] ?? '').trim();
    if (!timeStr || /^[-=]+$/.test(timeStr) || timeStr.startsWith('共')) {
      continue; // 跳过支付宝底部的汇总统计尾行
    }

    const statusStr = idxStatus !== -1 ? (row[idxStatus] ?? '').trim() : '';
    if (statusStr && CLOSED_OR_INVALID_STATUS_REGEX.test(statusStr)) {
      ignoredStatusSkipped += 1;
      continue;
    }

    const rawAmountStr = (row[idxAmount] ?? '')
      .replace(/[¥￥,\s]/g, '')
      .trim();
    const parsedAbsCents = Math.abs(yuanToCents(rawAmountStr) || 0);
    if (parsedAbsCents <= 0) {
      ignoredStatusSkipped += 1;
      continue;
    }

    const feeCents =
      idxFee !== -1
        ? Math.max(0, yuanToCents((row[idxFee] ?? '0').replace(/[¥￥,\s]/g, '')) || 0)
        : 0;

    const dirRaw = idxDirection !== -1 ? (row[idxDirection] ?? '').trim() : '';
    const subTypeRaw = idxTxSubType !== -1 ? (row[idxTxSubType] ?? '').trim() : '';
    const merchantRaw = idxMerchant !== -1 ? (row[idxMerchant] ?? '').trim() : '';
    const goodsRaw = idxGoods !== -1 ? (row[idxGoods] ?? '').trim() : '';
    const accountRaw = idxAccount !== -1 ? (row[idxAccount] ?? '').trim() : '';
    const toAccountRaw = idxToAccount !== -1 ? (row[idxToAccount] ?? '').trim() : '';
    const noteRaw = idxNote !== -1 ? (row[idxNote] ?? '').replace(/^\/$/, '').trim() : '';
    const orderNoRaw =
      idxOrderNo !== -1 ? (row[idxOrderNo] ?? '').replace(/[\t"'`\s]/g, '').trim() : '';

    let type: 'expense' | 'income' | 'transfer' = 'expense';
    const combinedContext = `${dirRaw} ${subTypeRaw} ${merchantRaw} ${goodsRaw}`;

    if (
      dirRaw === '转账' ||
      ((dirRaw === '/' || dirRaw === '不计收支' || dirRaw === '中性交易') &&
        /提现|还款|转入余额宝|余额宝转出|充值|互转/.test(combinedContext))
    ) {
      type = 'transfer';
    } else if (dirRaw === '/' || dirRaw === '不计收支' || dirRaw === '中性交易') {
      // 纯理财申赎等不计收支且非提现还款的中性流水跳过，避免虚增收支
      ignoredStatusSkipped += 1;
      continue;
    } else if (dirRaw.includes('收入') || rawAmountStr.startsWith('+')) {
      type = 'income';
    } else {
      type = 'expense';
    }

    const occurredAt = parseFlexibleTime(timeStr, nowTs);
    const cleanMerchant = normalizeMerchantKey(merchantRaw);

    const externalRef = orderNoRaw
      ? `csv_ord:${orderNoRaw}`
      : `csv_fp:${occurredAt}_${type}_${parsedAbsCents}_${(cleanMerchant || noteRaw).slice(0, 16)}`;

    if (existingRefs.has(externalRef)) {
      duplicateSkipped += 1;
      continue;
    }
    existingRefs.add(externalRef);

    // 复用 receiptParser 的智能账户与分类匹配引擎
    const syntheticReceiptText = [
      source === 'wechat' ? '微信支付' : source === 'alipay' ? '支付宝' : '',
      cleanMerchant,
      type === 'income'
        ? `+${(parsedAbsCents / 100).toFixed(2)}`
        : `-${(parsedAbsCents / 100).toFixed(2)}`,
      goodsRaw ? `商品说明 ${goodsRaw}` : '',
      subTypeRaw ? `账单分类 ${subTypeRaw}` : '',
      accountRaw ? `支付方式 ${accountRaw}` : '',
      toAccountRaw ? `转入账户 ${toAccountRaw}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const smartDraft = parseReceiptOcrToDraft({ fullText: syntheticReceiptText }, norm, nowTs);

    let accountId = smartDraft.accountId;
    let toAccountId = type === 'transfer' ? smartDraft.toAccountId : null;
    let categoryId = type === 'transfer' ? null : smartDraft.categoryId;

    // 若为简账标准 CSV，优先精确匹配表中的账户名与一级/二级分类名
    if (accountRaw) {
      const exactAcc = norm.accounts.find((a) => !a.isArchived && a.name === accountRaw);
      if (exactAcc) accountId = exactAcc.id;
    }
    if (type === 'transfer' && toAccountRaw) {
      const exactToAcc = norm.accounts.find((a) => !a.isArchived && a.name === toAccountRaw);
      if (exactToAcc && exactToAcc.id !== accountId) {
        toAccountId = exactToAcc.id;
      }
    }
    if (type !== 'transfer') {
      const secName = idxSecondaryCat !== -1 ? (row[idxSecondaryCat] ?? '').trim() : '';
      const priName = idxPrimaryCat !== -1 ? (row[idxPrimaryCat] ?? '').trim() : '';
      if (secName) {
        const exactSec = norm.categories.find(
          (c) => !c.isArchived && c.type === type && c.parentId !== null && c.name === secName
        );
        if (exactSec) categoryId = exactSec.id;
      } else if (priName) {
        const exactPri = norm.categories.find(
          (c) => !c.isArchived && c.type === type && c.name === priName
        );
        if (exactPri) categoryId = exactPri.id;
      }
    }

    const noteSegments = [
      cleanMerchant,
      goodsRaw && goodsRaw !== cleanMerchant && goodsRaw !== '/' ? goodsRaw : '',
      noteRaw && noteRaw !== cleanMerchant && noteRaw !== goodsRaw ? noteRaw : '',
    ].filter(Boolean);

    candidates.push({
      id: `imp_${r}_${Math.random().toString(36).slice(2, 7)}`,
      type,
      amount: parsedAbsCents,
      feeAmount: type === 'transfer' ? feeCents : 0,
      accountId,
      toAccountId,
      categoryId,
      occurredAt,
      merchant: cleanMerchant,
      note: noteSegments.join(' · ').slice(0, 90),
      externalRef,
    });
  }

  return {
    source,
    candidates,
    duplicateSkipped,
    ignoredStatusSkipped,
  };
}

export function commitCsvImportCandidates(
  snapshot: LedgerSnapshot,
  candidates: CsvImportCandidate[],
  targetLedgerId?: string,
  nowTs: number = Date.now()
): { snapshot: LedgerSnapshot; importedCount: number } {
  let working = ensureV3Collections(snapshot, nowTs);
  const ledgerId = resolveWritableLedgerId(working, targetLedgerId ?? DEFAULT_LEDGER_ID);
  let importedCount = 0;

  for (const item of candidates) {
    if (item.amount <= 0) continue;
    if (item.type === 'transfer' && item.toAccountId && item.toAccountId !== item.accountId) {
      working = createTransfer(
        working,
        {
          ledgerId,
          amount: item.amount,
          feeAmount: item.feeAmount,
          fromAccountId: item.accountId,
          toAccountId: item.toAccountId,
          occurredAt: item.occurredAt,
          note: item.note,
          externalRef: item.externalRef,
        },
        nowTs
      );
      importedCount += 1;
    } else if (item.type === 'expense' || item.type === 'income') {
      const catId =
        item.categoryId ??
        working.categories.find(
          (c) => !c.isArchived && c.type === item.type && c.parentId === null
        )?.id ??
        '';
      if (catId) {
        working = createExpenseOrIncome(
          working,
          {
            ledgerId,
            type: item.type,
            amount: item.amount,
            accountId: item.accountId,
            categoryId: catId,
            occurredAt: item.occurredAt,
            note: item.note,
            externalRef: item.externalRef,
          },
          nowTs
        );
        importedCount += 1;
      }
    }
  }

  return {
    snapshot: working,
    importedCount,
  };
}
