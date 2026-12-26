import {
  ALL_LEDGERS_VIEW_ID,
  Category,
  LedgerSnapshot,
  Transaction,
} from '../types/ledger';
import { getDateKey, getYearMonth, isSameYearMonth } from '../utils/date';
import { getTransactionLedgerId } from './ledgerEngine';

export type ReportPeriod =
  | { mode: 'month'; year: number; month: number }
  | { mode: 'year'; year: number };

export interface NormalizedStatEntry {
  transaction: Transaction;
  statType: 'expense' | 'income';
  /** 冲抵退款后的实际有效统计金额（分，> 0） */
  effectiveAmount: number;
  primaryCategoryId: string;
  /** 若直接记在一级分类下则为 null；若记在二级分类下则为二级分类 ID */
  secondaryCategoryId: string | null;
  displayLabel: string;
  displayIcon: string;
  occurredAt: number;
}

export interface TrendBucket {
  index: number;
  shortLabel: string;
  fullLabel: string;
  expense: number;
  income: number;
  net: number;
}

export interface SecondaryCategoryStatItem {
  /** null 代表直接记在一级分类下未选二级分类的账单 */
  secondaryCategoryId: string | null;
  name: string;
  icon: string;
  color: string;
  amount: number;
  count: number;
  /** 占所属一级分类总额的比例 (0 ~ 1) */
  ratioInParent: number;
  /** 占总支出/总收入的比例 (0 ~ 1) */
  ratioInTotal: number;
}

export interface PrimaryCategoryStatItem {
  primaryCategoryId: string;
  name: string;
  icon: string;
  color: string;
  amount: number;
  count: number;
  /** 占当期总支出/总收入的比例 (0 ~ 1) */
  ratio: number;
  children: SecondaryCategoryStatItem[];
  entries: NormalizedStatEntry[];
}

export interface PeriodReportResult {
  period: ReportPeriod;
  totalExpense: number;
  totalIncome: number;
  netBalance: number;
  expenseCount: number;
  incomeCount: number;
  /** 按月为日均支出（分），按年为月均支出（分） */
  averageExpense: number;
  averageUnitLabel: '日均支出' | '月均支出';
  peakBucketLabel: string | null;
  peakBucketExpense: number;
  trendBuckets: TrendBucket[];
  expenseCategories: PrimaryCategoryStatItem[];
  incomeCategories: PrimaryCategoryStatItem[];
}

export interface MerchantStatItem {
  merchant: string;
  expenseAmount: number;
  incomeAmount: number;
  reimbursableAmount: number;
  totalCount: number;
  categoryBreakdown: TagCategorySlice[];
  entries: TagTransactionEntry[];
}

/**
 * 商户专项统计：与标签专项统计完全同口径。
 * 支持传入 period（当前月/年）或 null（全部时间累计）。
 */
export function computeMerchantReport(
  snapshot: LedgerSnapshot,
  period: ReportPeriod | null = null,
  ledgerId?: string | null
): MerchantStatItem[] {
  const filterByLedger = Boolean(ledgerId && ledgerId !== ALL_LEDGERS_VIEW_ID);
  const refundByParent = new Map<string, number>();
  for (const tx of snapshot.transactions) {
    if (tx.type === 'refund' && tx.parentTransactionId) {
      refundByParent.set(
        tx.parentTransactionId,
        (refundByParent.get(tx.parentTransactionId) ?? 0) + tx.amount
      );
    }
  }

  const merchantMap = new Map<
    string,
    {
      expenseAmount: number;
      incomeAmount: number;
      reimbursableAmount: number;
      totalCount: number;
      catAmountMap: Map<string, number>;
      entries: TagTransactionEntry[];
    }
  >();

  const ensureBucket = (name: string) => {
    let acc = merchantMap.get(name);
    if (!acc) {
      acc = {
        expenseAmount: 0,
        incomeAmount: 0,
        reimbursableAmount: 0,
        totalCount: 0,
        catAmountMap: new Map(),
        entries: [],
      };
      merchantMap.set(name, acc);
    }
    return acc;
  };

  for (const m of snapshot.merchants ?? []) {
    if (!m.isArchived && m.name.trim()) {
      ensureBucket(m.name.trim());
    }
  }

  for (const tx of snapshot.transactions) {
    if (filterByLedger && getTransactionLedgerId(tx) !== ledgerId) continue;
    const mName = tx.merchant?.trim() ?? '';
    if (!mName) continue;
    if (tx.type === 'refund' || tx.type === 'balance_adjustment') continue;
    if (period && !isTimestampInPeriod(tx.occurredAt, period)) continue;

    let netAmount = tx.amount;
    if (tx.type === 'expense') {
      const refunded = refundByParent.get(tx.id) ?? 0;
      netAmount = Math.max(0, tx.amount - refunded);
      if (netAmount <= 0) continue;
    }

    const isReimbursableAdvance =
      tx.type === 'expense' && tx.reimbursableStatus !== 'none';

    const acc = ensureBucket(mName);
    acc.totalCount += 1;
    acc.entries.push({
      transaction: tx,
      netAmount,
      isReimbursableAdvance,
    });

    if (tx.type === 'expense') {
      if (isReimbursableAdvance) {
        acc.reimbursableAmount += netAmount;
      } else {
        acc.expenseAmount += netAmount;
        const { primary } = resolveCategoryHierarchy(
          snapshot.categories,
          tx.categoryId,
          null,
          'expense'
        );
        acc.catAmountMap.set(
          primary.id,
          (acc.catAmountMap.get(primary.id) ?? 0) + netAmount
        );
      }
    } else if (tx.type === 'income') {
      acc.incomeAmount += netAmount;
    } else if (tx.type === 'transfer' && tx.feeAmount > 0) {
      acc.expenseAmount += tx.feeAmount;
    }
  }

  const results: MerchantStatItem[] = [];
  for (const [merchant, stat] of merchantMap.entries()) {
    const categoryBreakdown: TagCategorySlice[] = Array.from(stat.catAmountMap.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([priId, amt], idx) => {
        const cat = snapshot.categories.find((c) => c.id === priId);
        return {
          primaryCategoryId: priId,
          name: cat?.name ?? '其他',
          icon: cat?.icon ?? '📝',
          color: cat?.color ?? CHART_PALETTE[idx % CHART_PALETTE.length]!,
          amount: amt,
          ratio: stat.expenseAmount > 0 ? amt / stat.expenseAmount : 0,
        };
      });

    const sortedEntries = [...stat.entries].sort(
      (a, b) => b.netAmount - a.netAmount || b.transaction.occurredAt - a.transaction.occurredAt
    );

    results.push({
      merchant,
      expenseAmount: stat.expenseAmount,
      incomeAmount: stat.incomeAmount,
      reimbursableAmount: stat.reimbursableAmount,
      totalCount: stat.totalCount,
      categoryBreakdown,
      entries: sortedEntries,
    });
  }

  return results.sort(
    (a, b) =>
      b.expenseAmount - a.expenseAmount ||
      b.reimbursableAmount - a.reimbursableAmount ||
      b.totalCount - a.totalCount
  );
}

export interface TagCategorySlice {
  primaryCategoryId: string;
  name: string;
  icon: string;
  color: string;
  amount: number;
  ratio: number;
}

export interface TagTransactionEntry {
  transaction: Transaction;
  /** 净额（普通支出已扣除关联退款） */
  netAmount: number;
  isReimbursableAdvance: boolean;
}

export interface TagStatItem {
  tagId: string;
  name: string;
  color: string;
  /** 个人实际净支出（分，不含可报销垫付） */
  expenseAmount: number;
  /** 标签关联收入（分） */
  incomeAmount: number;
  /** 标签关联的可报销垫付总额（分，如 #出差 垫付款单独统计展示） */
  reimbursableAmount: number;
  totalCount: number;
  categoryBreakdown: TagCategorySlice[];
  entries: TagTransactionEntry[];
}

// 环图高辨识度配色盘（当多个一级分类颜色相近时自动兜底区分）
const CHART_PALETTE = [
  '#0F766E',
  '#EA580C',
  '#2563EB',
  '#7C3AED',
  '#D97706',
  '#DB2777',
  '#0284C7',
  '#16A34A',
  '#DC2626',
  '#475467',
];

function isTimestampInPeriod(timestamp: number, period: ReportPeriod): boolean {
  if (period.mode === 'month') {
    return isSameYearMonth(timestamp, period.year, period.month);
  }
  return getYearMonth(timestamp).year === period.year;
}

function resolveCategoryHierarchy(
  categories: Category[],
  categoryId: string | null,
  fallbackSystemKey?: Category['systemKey'],
  statType: 'expense' | 'income' = 'expense'
): {
  primary: Category;
  secondary: Category | null;
} {
  let cat: Category | undefined;
  if (categoryId) {
    cat = categories.find((c) => c.id === categoryId);
  }
  if (!cat && fallbackSystemKey) {
    cat = categories.find((c) => c.systemKey === fallbackSystemKey);
  }

  if (cat) {
    if (!cat.parentId) {
      return { primary: cat, secondary: null };
    }
    const parent = categories.find((c) => c.id === cat!.parentId);
    if (parent) {
      return { primary: parent, secondary: cat };
    }
    return { primary: cat, secondary: null };
  }

  // 极端情况下的虚拟未知分类兜底，保证总额 100% 闭合
  const fallbackPrimary: Category = {
    id: statType === 'expense' ? '__uncategorized_expense__' : '__uncategorized_income__',
    parentId: null,
    type: statType,
    name: '其他未分类',
    icon: '📝',
    color: '#64748B',
    isSystem: true,
    systemKey: null,
    isArchived: false,
    sortOrder: 999,
    createdAt: 0,
    updatedAt: 0,
  };
  return { primary: fallbackPrimary, secondary: null };
}

/**
 * 提取指定周期（月或年）内所有纳入收支报表的标准化条目，与首页 computeMonthlySummary 口径严格 100% 一致：
 * 1. 普通支出（reimbursableStatus === 'none'）：金额扣除所有关联退款（跨月退款回溯冲抵原单）。
 * 2. 转账手续费（feeAmount > 0）：计入转账发生期的「金融其他 · 转账手续费」支出。
 * 3. 报销核销差额：少报部分计入核销期「金融其他 · 报销差额」支出；多补盈余计入「其他收入 · 报销补贴盈余」收入。
 * 4. 普通收入：全额计入收入。
 * 5. 转账本金、平账记录、可报销垫付本金均不污染个人收支。
 */
export function extractPeriodStatEntries(
  snapshot: LedgerSnapshot,
  period: ReportPeriod,
  ledgerId?: string | null
): NormalizedStatEntry[] {
  const filterByLedger = Boolean(ledgerId && ledgerId !== ALL_LEDGERS_VIEW_ID);
  const refundByParent = new Map<string, number>();
  for (const tx of snapshot.transactions) {
    if (tx.type === 'refund' && tx.parentTransactionId) {
      refundByParent.set(
        tx.parentTransactionId,
        (refundByParent.get(tx.parentTransactionId) ?? 0) + tx.amount
      );
    }
  }

  const principalBySettlement = new Map<string, number>();
  for (const item of snapshot.reimbursementItems) {
    principalBySettlement.set(
      item.settlementTransactionId,
      (principalBySettlement.get(item.settlementTransactionId) ?? 0) + item.allocatedAmount
    );
  }

  const entries: NormalizedStatEntry[] = [];

  for (const tx of snapshot.transactions) {
    if (filterByLedger && getTransactionLedgerId(tx) !== ledgerId) {
      continue;
    }
    if (!isTimestampInPeriod(tx.occurredAt, period)) {
      continue;
    }

    if (tx.type === 'expense') {
      if (tx.reimbursableStatus !== 'none') continue;
      const refunded = refundByParent.get(tx.id) ?? 0;
      const net = Math.max(0, tx.amount - refunded);
      if (net <= 0) continue;

      const { primary, secondary } = resolveCategoryHierarchy(
        snapshot.categories,
        tx.categoryId,
        null,
        'expense'
      );
      entries.push({
        transaction: tx,
        statType: 'expense',
        effectiveAmount: net,
        primaryCategoryId: primary.id,
        secondaryCategoryId: secondary?.id ?? null,
        displayLabel: secondary ? `${primary.name} · ${secondary.name}` : primary.name,
        displayIcon: secondary?.icon || primary.icon,
        occurredAt: tx.occurredAt,
      });
    } else if (tx.type === 'income') {
      if (tx.amount <= 0) continue;
      const { primary, secondary } = resolveCategoryHierarchy(
        snapshot.categories,
        tx.categoryId,
        null,
        'income'
      );
      entries.push({
        transaction: tx,
        statType: 'income',
        effectiveAmount: tx.amount,
        primaryCategoryId: primary.id,
        secondaryCategoryId: secondary?.id ?? null,
        displayLabel: secondary ? `${primary.name} · ${secondary.name}` : primary.name,
        displayIcon: secondary?.icon || primary.icon,
        occurredAt: tx.occurredAt,
      });
    } else if (tx.type === 'transfer' && tx.feeAmount > 0) {
      const { primary, secondary } = resolveCategoryHierarchy(
        snapshot.categories,
        null,
        'transfer_fee',
        'expense'
      );
      entries.push({
        transaction: tx,
        statType: 'expense',
        effectiveAmount: tx.feeAmount,
        primaryCategoryId: primary.id,
        secondaryCategoryId: secondary?.id ?? null,
        displayLabel: secondary ? `${primary.name} · ${secondary.name}` : '转账手续费',
        displayIcon: secondary?.icon || '🧾',
        occurredAt: tx.occurredAt,
      });
    } else if (tx.type === 'reimbursement_settle') {
      const principal = principalBySettlement.get(tx.id) ?? 0;
      const diff = tx.amount - principal;
      if (diff < 0) {
        const { primary, secondary } = resolveCategoryHierarchy(
          snapshot.categories,
          null,
          'reimburse_loss',
          'expense'
        );
        entries.push({
          transaction: tx,
          statType: 'expense',
          effectiveAmount: Math.abs(diff),
          primaryCategoryId: primary.id,
          secondaryCategoryId: secondary?.id ?? null,
          displayLabel: secondary ? `${primary.name} · ${secondary.name}` : '报销差额',
          displayIcon: secondary?.icon || '📉',
          occurredAt: tx.occurredAt,
        });
      } else if (diff > 0) {
        const { primary, secondary } = resolveCategoryHierarchy(
          snapshot.categories,
          null,
          'reimburse_gain',
          'income'
        );
        entries.push({
          transaction: tx,
          statType: 'income',
          effectiveAmount: diff,
          primaryCategoryId: primary.id,
          secondaryCategoryId: secondary?.id ?? null,
          displayLabel: secondary ? `${primary.name} · ${secondary.name}` : '报销补贴盈余',
          displayIcon: secondary?.icon || '📈',
          occurredAt: tx.occurredAt,
        });
      }
    }
  }

  return entries;
}

function aggregateCategories(
  entries: NormalizedStatEntry[],
  allCategories: Category[],
  totalForType: number
): PrimaryCategoryStatItem[] {
  if (entries.length === 0 || totalForType <= 0) return [];

  const primaryGroupMap = new Map<
    string,
    {
      amount: number;
      count: number;
      entries: NormalizedStatEntry[];
      subMap: Map<string | null, { amount: number; count: number }>;
    }
  >();

  for (const e of entries) {
    let group = primaryGroupMap.get(e.primaryCategoryId);
    if (!group) {
      group = {
        amount: 0,
        count: 0,
        entries: [],
        subMap: new Map(),
      };
      primaryGroupMap.set(e.primaryCategoryId, group);
    }
    group.amount += e.effectiveAmount;
    group.count += 1;
    group.entries.push(e);

    const subPrev = group.subMap.get(e.secondaryCategoryId) ?? { amount: 0, count: 0 };
    group.subMap.set(e.secondaryCategoryId, {
      amount: subPrev.amount + e.effectiveAmount,
      count: subPrev.count + 1,
    });
  }

  const sortedPrimaryEntries = Array.from(primaryGroupMap.entries()).sort(
    (a, b) => b[1].amount - a[1].amount
  );

  const usedColors = new Set<string>();

  return sortedPrimaryEntries.map(([primaryId, group], idx) => {
    const primaryCat = allCategories.find((c) => c.id === primaryId);
    let color = primaryCat?.color || CHART_PALETTE[idx % CHART_PALETTE.length]!;
    if (usedColors.has(color)) {
      color = CHART_PALETTE[idx % CHART_PALETTE.length]!;
    }
    usedColors.add(color);

    const primaryName = primaryCat?.name ?? '其他未分类';
    const primaryIcon = primaryCat?.icon ?? '📝';

    const children: SecondaryCategoryStatItem[] = Array.from(group.subMap.entries())
      .sort((a, b) => b[1].amount - a[1].amount)
      .map(([subId, subStat], sIdx) => {
        if (subId === null) {
          return {
            secondaryCategoryId: null,
            name: `${primaryName}（未细分）`,
            icon: primaryIcon,
            color: CHART_PALETTE[(idx + sIdx) % CHART_PALETTE.length]!,
            amount: subStat.amount,
            count: subStat.count,
            ratioInParent: group.amount > 0 ? subStat.amount / group.amount : 0,
            ratioInTotal: totalForType > 0 ? subStat.amount / totalForType : 0,
          };
        }
        const subCat = allCategories.find((c) => c.id === subId);
        return {
          secondaryCategoryId: subId,
          name: subCat?.name ?? '其他子类',
          icon: subCat?.icon ?? primaryIcon,
          color: CHART_PALETTE[(idx + sIdx) % CHART_PALETTE.length]!,
          amount: subStat.amount,
          count: subStat.count,
          ratioInParent: group.amount > 0 ? subStat.amount / group.amount : 0,
          ratioInTotal: totalForType > 0 ? subStat.amount / totalForType : 0,
        };
      });

    // 默认按金额从大到小排序该分类下明细
    const sortedEntries = [...group.entries].sort(
      (a, b) => b.effectiveAmount - a.effectiveAmount || b.occurredAt - a.occurredAt
    );

    return {
      primaryCategoryId: primaryId,
      name: primaryName,
      icon: primaryIcon,
      color,
      amount: group.amount,
      count: group.count,
      ratio: totalForType > 0 ? group.amount / totalForType : 0,
      children,
      entries: sortedEntries,
    };
  });
}

/**
 * 生成月度或年度完整统计报表（总览 + 日/月趋势序列 + 一二级收支分类占比排行与下钻明细）
 */
export function computePeriodReport(
  snapshot: LedgerSnapshot,
  period: ReportPeriod,
  nowTs: number = Date.now(),
  ledgerId?: string | null
): PeriodReportResult {
  const entries = extractPeriodStatEntries(snapshot, period, ledgerId);

  let totalExpense = 0;
  let totalIncome = 0;
  let expenseCount = 0;
  let incomeCount = 0;

  const expenseEntries: NormalizedStatEntry[] = [];
  const incomeEntries: NormalizedStatEntry[] = [];

  for (const e of entries) {
    if (e.statType === 'expense') {
      totalExpense += e.effectiveAmount;
      expenseCount += 1;
      expenseEntries.push(e);
    } else {
      totalIncome += e.effectiveAmount;
      incomeCount += 1;
      incomeEntries.push(e);
    }
  }

  // 构建趋势桶（月模式：1..当月天数；年模式：1..12月）
  const trendBuckets: TrendBucket[] = [];
  if (period.mode === 'month') {
    const daysInMonth = new Date(period.year, period.month, 0).getDate();
    for (let d = 1; d <= daysInMonth; d += 1) {
      trendBuckets.push({
        index: d,
        shortLabel: `${d}`,
        fullLabel: `${period.month}月${d}日`,
        expense: 0,
        income: 0,
        net: 0,
      });
    }
    for (const e of entries) {
      const day = new Date(e.occurredAt).getDate();
      const bucket = trendBuckets[day - 1];
      if (bucket) {
        if (e.statType === 'expense') bucket.expense += e.effectiveAmount;
        else bucket.income += e.effectiveAmount;
      }
    }
  } else {
    for (let m = 1; m <= 12; m += 1) {
      trendBuckets.push({
        index: m,
        shortLabel: `${m}月`,
        fullLabel: `${period.year}年${m}月`,
        expense: 0,
        income: 0,
        net: 0,
      });
    }
    for (const e of entries) {
      const m = new Date(e.occurredAt).getMonth() + 1;
      const bucket = trendBuckets[m - 1];
      if (bucket) {
        if (e.statType === 'expense') bucket.expense += e.effectiveAmount;
        else bucket.income += e.effectiveAmount;
      }
    }
  }

  let peakBucketLabel: string | null = null;
  let peakBucketExpense = 0;
  for (const b of trendBuckets) {
    b.net = b.income - b.expense;
    if (b.expense > peakBucketExpense) {
      peakBucketExpense = b.expense;
      peakBucketLabel = b.fullLabel;
    }
  }

  // 计算日均/月均分母（若为当前正在进行的月份/年份，按已过天数/月数折算更真实）
  const nowDate = new Date(nowTs);
  let divisor = 1;
  if (period.mode === 'month') {
    const isCurrentMonth =
      nowDate.getFullYear() === period.year && nowDate.getMonth() + 1 === period.month;
    divisor = isCurrentMonth
      ? Math.max(1, nowDate.getDate())
      : trendBuckets.length;
  } else {
    const isCurrentYear = nowDate.getFullYear() === period.year;
    divisor = isCurrentYear ? Math.max(1, nowDate.getMonth() + 1) : 12;
  }

  const averageExpense = Math.round(totalExpense / Math.max(1, divisor));

  return {
    period,
    totalExpense,
    totalIncome,
    netBalance: totalIncome - totalExpense,
    expenseCount,
    incomeCount,
    averageExpense,
    averageUnitLabel: period.mode === 'month' ? '日均支出' : '月均支出',
    peakBucketLabel,
    peakBucketExpense,
    trendBuckets,
    expenseCategories: aggregateCategories(expenseEntries, snapshot.categories, totalExpense),
    incomeCategories: aggregateCategories(incomeEntries, snapshot.categories, totalIncome),
  };
}

/**
 * 标签专项统计（如 #旅行、#出差、#人情）：
 * 支持传入 period（当前月/年）或 null（跨月跨年全量累计，最适合多日旅行或装修专项）。
 */
export function computeTagSpecialReport(
  snapshot: LedgerSnapshot,
  period: ReportPeriod | null = null,
  ledgerId?: string | null
): TagStatItem[] {
  const filterByLedger = Boolean(ledgerId && ledgerId !== ALL_LEDGERS_VIEW_ID);
  const refundByParent = new Map<string, number>();
  for (const tx of snapshot.transactions) {
    if (tx.type === 'refund' && tx.parentTransactionId) {
      refundByParent.set(
        tx.parentTransactionId,
        (refundByParent.get(tx.parentTransactionId) ?? 0) + tx.amount
      );
    }
  }

  const tagMap = new Map<
    string,
    {
      expenseAmount: number;
      incomeAmount: number;
      reimbursableAmount: number;
      totalCount: number;
      catAmountMap: Map<string, number>;
      entries: TagTransactionEntry[];
    }
  >();

  for (const tag of snapshot.tags) {
    if (!tag.isArchived) {
      tagMap.set(tag.id, {
        expenseAmount: 0,
        incomeAmount: 0,
        reimbursableAmount: 0,
        totalCount: 0,
        catAmountMap: new Map(),
        entries: [],
      });
    }
  }

  for (const tx of snapshot.transactions) {
    if (filterByLedger && getTransactionLedgerId(tx) !== ledgerId) continue;
    if (!tx.tagIds || tx.tagIds.length === 0) continue;
    if (tx.type === 'refund' || tx.type === 'balance_adjustment') continue;
    if (period && !isTimestampInPeriod(tx.occurredAt, period)) continue;

    let netAmount = tx.amount;
    if (tx.type === 'expense') {
      const refunded = refundByParent.get(tx.id) ?? 0;
      netAmount = Math.max(0, tx.amount - refunded);
      if (netAmount <= 0) continue;
    }

    const isReimbursableAdvance =
      tx.type === 'expense' && tx.reimbursableStatus !== 'none';

    for (const tid of tx.tagIds) {
      const acc = tagMap.get(tid);
      if (!acc) continue;

      acc.totalCount += 1;
      acc.entries.push({
        transaction: tx,
        netAmount,
        isReimbursableAdvance,
      });

      if (tx.type === 'expense') {
        if (isReimbursableAdvance) {
          acc.reimbursableAmount += netAmount;
        } else {
          acc.expenseAmount += netAmount;
          const { primary } = resolveCategoryHierarchy(
            snapshot.categories,
            tx.categoryId,
            null,
            'expense'
          );
          acc.catAmountMap.set(
            primary.id,
            (acc.catAmountMap.get(primary.id) ?? 0) + netAmount
          );
        }
      } else if (tx.type === 'income') {
        acc.incomeAmount += netAmount;
      } else if (tx.type === 'transfer' && tx.feeAmount > 0) {
        acc.expenseAmount += tx.feeAmount;
      }
    }
  }

  const results: TagStatItem[] = [];
  for (const tag of snapshot.tags) {
    if (tag.isArchived) continue;
    const stat = tagMap.get(tag.id);
    if (!stat) continue;

    const categoryBreakdown: TagCategorySlice[] = Array.from(stat.catAmountMap.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([priId, amt], idx) => {
        const cat = snapshot.categories.find((c) => c.id === priId);
        return {
          primaryCategoryId: priId,
          name: cat?.name ?? '其他',
          icon: cat?.icon ?? '📝',
          color: cat?.color ?? CHART_PALETTE[idx % CHART_PALETTE.length]!,
          amount: amt,
          ratio: stat.expenseAmount > 0 ? amt / stat.expenseAmount : 0,
        };
      });

    const sortedEntries = [...stat.entries].sort(
      (a, b) => b.netAmount - a.netAmount || b.transaction.occurredAt - a.transaction.occurredAt
    );

    results.push({
      tagId: tag.id,
      name: tag.name,
      color: tag.color,
      expenseAmount: stat.expenseAmount,
      incomeAmount: stat.incomeAmount,
      reimbursableAmount: stat.reimbursableAmount,
      totalCount: stat.totalCount,
      categoryBreakdown,
      entries: sortedEntries,
    });
  }

  // 按个人净支出 -> 垫付金额 -> 笔数降序排列
  return results.sort(
    (a, b) =>
      b.expenseAmount - a.expenseAmount ||
      b.reimbursableAmount - a.reimbursableAmount ||
      b.totalCount - a.totalCount
  );
}
