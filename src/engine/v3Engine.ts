import { buildDefaultLedgers } from '../constants/seed';
import {
  ALL_LEDGERS_VIEW_ID,
  BudgetRule,
  DEFAULT_LEDGER_ID,
  LedgerBook,
  LedgerSnapshot,
  RecurringFrequency,
  RecurringRule,
} from '../types/ledger';
import { getDateKey } from '../utils/date';
import { generateId } from '../utils/id';
import {
  createExpenseOrIncome,
  createTransfer,
  getTransactionLedgerId,
  resolveWritableLedgerId,
} from './ledgerEngine';
import { computePeriodReport } from './reportEngine';

export function ensureV3Collections(snapshot: LedgerSnapshot, now: number = Date.now()): LedgerSnapshot {
  const ledgers =
    snapshot.ledgers && snapshot.ledgers.length > 0
      ? snapshot.ledgers
      : buildDefaultLedgers(now);

  const activeId =
    snapshot.activeLedgerId === ALL_LEDGERS_VIEW_ID ||
    ledgers.some((l) => !l.isArchived && l.id === snapshot.activeLedgerId)
      ? snapshot.activeLedgerId!
      : ledgers.find((l) => !l.isArchived && l.isDefault)?.id ??
        ledgers.find((l) => !l.isArchived)?.id ??
        DEFAULT_LEDGER_ID;

  return {
    ...snapshot,
    ledgers,
    activeLedgerId: activeId,
    budgets: snapshot.budgets ?? [],
    recurringRules: snapshot.recurringRules ?? [],
  };
}

// ==================== 多账本管理 ====================

export function switchActiveLedger(
  snapshot: LedgerSnapshot,
  ledgerIdOrAll: string
): LedgerSnapshot {
  const norm = ensureV3Collections(snapshot);
  if (ledgerIdOrAll === ALL_LEDGERS_VIEW_ID) {
    return { ...norm, activeLedgerId: ALL_LEDGERS_VIEW_ID };
  }
  const target = norm.ledgers!.find((l) => !l.isArchived && l.id === ledgerIdOrAll);
  if (!target) {
    throw new Error('未找到目标账本');
  }
  return { ...norm, activeLedgerId: target.id };
}

export function saveLedgerBook(
  snapshot: LedgerSnapshot,
  input: { id?: string; name: string; icon: string; color: string },
  now: number = Date.now()
): LedgerSnapshot {
  const norm = ensureV3Collections(snapshot, now);
  const name = input.name.trim();
  if (!name) {
    throw new Error('请输入账本名称');
  }

  const ledgers = norm.ledgers!;
  const dup = ledgers.find((l) => !l.isArchived && l.name === name && l.id !== input.id);
  if (dup) {
    throw new Error('该账本名称已存在');
  }

  if (input.id) {
    return {
      ...norm,
      ledgers: ledgers.map((l) =>
        l.id === input.id
          ? {
              ...l,
              name,
              icon: input.icon || l.icon,
              color: input.color || l.color,
              updatedAt: now,
            }
          : l
      ),
    };
  }

  const maxOrder = ledgers.reduce((m, l) => Math.max(m, l.sortOrder), 0);
  const newBook: LedgerBook = {
    id: generateId(),
    name,
    icon: input.icon || '📒',
    color: input.color || '#18181B',
    isDefault: false,
    isArchived: false,
    sortOrder: maxOrder + 1,
    createdAt: now,
    updatedAt: now,
  };

  return {
    ...norm,
    ledgers: [...ledgers, newBook],
    activeLedgerId: newBook.id,
  };
}

export function deleteOrArchiveLedgerBook(
  snapshot: LedgerSnapshot,
  ledgerId: string,
  now: number = Date.now()
): LedgerSnapshot {
  const norm = ensureV3Collections(snapshot, now);
  const target = norm.ledgers!.find((l) => l.id === ledgerId);
  if (!target) return norm;
  if (target.isDefault) {
    throw new Error('默认日常账本不可删除，可重命名使用');
  }

  const hasTx = norm.transactions.some((tx) => getTransactionLedgerId(tx) === ledgerId);
  let nextLedgers: LedgerBook[];
  if (hasTx) {
    nextLedgers = norm.ledgers!.map((l) =>
      l.id === ledgerId ? { ...l, isArchived: true, updatedAt: now } : l
    );
  } else {
    nextLedgers = norm.ledgers!.filter((l) => l.id !== ledgerId);
  }

  const defaultId =
    nextLedgers.find((l) => !l.isArchived && l.isDefault)?.id ?? DEFAULT_LEDGER_ID;

  return {
    ...norm,
    ledgers: nextLedgers,
    budgets: hasTx ? norm.budgets : (norm.budgets ?? []).filter((b) => b.ledgerId !== ledgerId),
    recurringRules: (norm.recurringRules ?? []).map((r) =>
      r.ledgerId === ledgerId ? { ...r, enabled: false, updatedAt: now } : r
    ),
    activeLedgerId: norm.activeLedgerId === ledgerId ? defaultId : norm.activeLedgerId,
  };
}

// ==================== 月度总预算与一级分类预算监控 ====================

export type BudgetHealthStatus = 'normal' | 'warning' | 'over';

export interface TotalBudgetProgress {
  hasBudget: boolean;
  limit: number;
  spent: number;
  /** 剩余额度（超支时为负数） */
  remaining: number;
  ratio: number;
  remainingDays: number;
  /** 本月剩余天数内日均可用额度（分） */
  dailyAvailable: number;
  status: BudgetHealthStatus;
}

export interface CategoryBudgetProgressItem {
  primaryCategoryId: string;
  name: string;
  icon: string;
  color: string;
  hasBudget: boolean;
  limit: number;
  spent: number;
  remaining: number;
  ratio: number;
  status: BudgetHealthStatus;
}

export interface MonthlyBudgetOverview {
  ledgerId: string;
  year: number;
  month: number;
  total: TotalBudgetProgress;
  categoryItems: CategoryBudgetProgressItem[];
}

function getBudgetStatus(ratio: number): BudgetHealthStatus {
  if (ratio > 1) return 'over';
  if (ratio >= 0.8) return 'warning';
  return 'normal';
}

export function upsertBudgetRule(
  snapshot: LedgerSnapshot,
  input: {
    ledgerId?: string;
    primaryCategoryId: string | null;
    /** 设为 <= 0 表示清除该项预算 */
    monthlyLimit: number;
  },
  now: number = Date.now()
): LedgerSnapshot {
  const norm = ensureV3Collections(snapshot, now);
  const targetLedgerId = resolveWritableLedgerId(norm, input.ledgerId);
  const limit = Math.trunc(input.monthlyLimit);
  const prevBudgets = norm.budgets ?? [];

  if (limit <= 0) {
    return {
      ...norm,
      budgets: prevBudgets.filter(
        (b) =>
          !(b.ledgerId === targetLedgerId && b.primaryCategoryId === input.primaryCategoryId)
      ),
    };
  }

  const existing = prevBudgets.find(
    (b) => b.ledgerId === targetLedgerId && b.primaryCategoryId === input.primaryCategoryId
  );

  if (existing) {
    return {
      ...norm,
      budgets: prevBudgets.map((b) =>
        b.id === existing.id ? { ...b, monthlyLimit: limit, updatedAt: now } : b
      ),
    };
  }

  const newRule: BudgetRule = {
    id: generateId(),
    ledgerId: targetLedgerId,
    primaryCategoryId: input.primaryCategoryId,
    monthlyLimit: limit,
    updatedAt: now,
  };
  return {
    ...norm,
    budgets: [...prevBudgets, newRule],
  };
}

export function computeMonthlyBudgetOverview(
  snapshot: LedgerSnapshot,
  year: number,
  month: number,
  ledgerId?: string | null,
  nowTs: number = Date.now()
): MonthlyBudgetOverview {
  const norm = ensureV3Collections(snapshot, nowTs);
  const viewLedgerId = ledgerId ?? norm.activeLedgerId ?? DEFAULT_LEDGER_ID;
  const isAll = viewLedgerId === ALL_LEDGERS_VIEW_ID;

  const periodReport = computePeriodReport(
    norm,
    { mode: 'month', year, month },
    nowTs,
    viewLedgerId
  );

  const activeLedgerIds = new Set(
    (norm.ledgers ?? []).filter((l) => !l.isArchived).map((l) => l.id)
  );
  const relevantBudgets = (norm.budgets ?? []).filter((b) =>
    isAll ? activeLedgerIds.has(b.ledgerId) : b.ledgerId === viewLedgerId
  );

  const totalLimit = relevantBudgets
    .filter((b) => b.primaryCategoryId === null)
    .reduce((sum, b) => sum + b.monthlyLimit, 0);

  const catLimitMap = new Map<string, number>();
  for (const b of relevantBudgets) {
    if (b.primaryCategoryId !== null) {
      catLimitMap.set(
        b.primaryCategoryId,
        (catLimitMap.get(b.primaryCategoryId) ?? 0) + b.monthlyLimit
      );
    }
  }

  const daysInMonth = new Date(year, month, 0).getDate();
  const nowDate = new Date(nowTs);
  const nowY = nowDate.getFullYear();
  const nowM = nowDate.getMonth() + 1;

  let remainingDays = 0;
  if (year === nowY && month === nowM) {
    remainingDays = Math.max(1, daysInMonth - nowDate.getDate() + 1);
  } else if (year > nowY || (year === nowY && month > nowM)) {
    remainingDays = daysInMonth;
  }

  const totalSpent = periodReport.totalExpense;
  const totalRemaining = totalLimit - totalSpent;
  const totalRatio = totalLimit > 0 ? totalSpent / totalLimit : 0;
  const dailyAvailable =
    totalLimit > 0 && totalRemaining > 0 && remainingDays > 0
      ? Math.round(totalRemaining / remainingDays)
      : 0;

  const total: TotalBudgetProgress = {
    hasBudget: totalLimit > 0,
    limit: totalLimit,
    spent: totalSpent,
    remaining: totalRemaining,
    ratio: totalRatio,
    remainingDays,
    dailyAvailable,
    status: totalLimit > 0 ? getBudgetStatus(totalRatio) : 'normal',
  };

  // 构建一级支出分类预算进度
  const spentByPrimary = new Map<string, number>();
  for (const c of periodReport.expenseCategories) {
    spentByPrimary.set(c.primaryCategoryId, c.amount);
  }

  const primaryExpenseCats = norm.categories.filter(
    (c) => !c.isArchived && c.type === 'expense' && c.parentId === null
  );

  const categoryItems: CategoryBudgetProgressItem[] = primaryExpenseCats
    .map((cat) => {
      const limit = catLimitMap.get(cat.id) ?? 0;
      const spent = spentByPrimary.get(cat.id) ?? 0;
      const remaining = limit - spent;
      const ratio = limit > 0 ? spent / limit : 0;
      return {
        primaryCategoryId: cat.id,
        name: cat.name,
        icon: cat.icon,
        color: cat.color,
        hasBudget: limit > 0,
        limit,
        spent,
        remaining,
        ratio,
        status: limit > 0 ? getBudgetStatus(ratio) : 'normal',
      };
    })
    .filter((item) => item.hasBudget || item.spent > 0)
    .sort((a, b) => {
      if (a.hasBudget !== b.hasBudget) return a.hasBudget ? -1 : 1;
      if (a.hasBudget && b.hasBudget) return b.ratio - a.ratio;
      return b.spent - a.spent;
    });

  return {
    ledgerId: viewLedgerId,
    year,
    month,
    total,
    categoryItems,
  };
}

// ==================== 周期自动记账规则 ====================

export function advanceRecurringTimestamp(
  timestamp: number,
  frequency: RecurringFrequency
): number {
  const d = new Date(timestamp);
  const y = d.getFullYear();
  const m = d.getMonth();
  const day = d.getDate();
  const hh = d.getHours();
  const mm = d.getMinutes();

  if (frequency === 'daily') {
    return new Date(y, m, day + 1, hh, mm, 0, 0).getTime();
  }
  if (frequency === 'weekly') {
    return new Date(y, m, day + 7, hh, mm, 0, 0).getTime();
  }
  if (frequency === 'monthly') {
    const targetMonthDays = new Date(y, m + 2, 0).getDate();
    const clampedDay = Math.min(day, targetMonthDays);
    return new Date(y, m + 1, clampedDay, hh, mm, 0, 0).getTime();
  }
  // yearly（兼容闰年 2月29日 ➔ 平年 2月28日）
  const targetYearMonthDays = new Date(y + 1, m + 1, 0).getDate();
  const clampedYearDay = Math.min(day, targetYearMonthDays);
  return new Date(y + 1, m, clampedYearDay, hh, mm, 0, 0).getTime();
}

export interface SaveRecurringRuleInput {
  id?: string;
  name: string;
  ledgerId?: string;
  type: 'expense' | 'income' | 'transfer';
  amount: number;
  feeAmount?: number;
  accountId: string;
  toAccountId?: string | null;
  categoryId?: string | null;
  tagIds?: string[];
  note?: string;
  frequency: RecurringFrequency;
  nextRunAt: number;
  enabled?: boolean;
}

export function saveRecurringRule(
  snapshot: LedgerSnapshot,
  input: SaveRecurringRuleInput,
  now: number = Date.now()
): LedgerSnapshot {
  const norm = ensureV3Collections(snapshot, now);
  const name = input.name.trim();
  if (!name) {
    throw new Error('请输入周期记账名称（如：每月房租、视频会员）');
  }
  const amount = Math.trunc(input.amount);
  if (amount <= 0) {
    throw new Error('周期记账金额必须大于 0');
  }
  if (input.type === 'transfer') {
    if (!input.toAccountId || input.toAccountId === input.accountId) {
      throw new Error('周期转账的转出与转入账户不能相同');
    }
  } else if (!input.categoryId) {
    throw new Error('请选择周期收支分类');
  }

  const ledgerId = resolveWritableLedgerId(norm, input.ledgerId);
  const rules = norm.recurringRules ?? [];

  if (input.id) {
    return {
      ...norm,
      recurringRules: rules.map((r) =>
        r.id === input.id
          ? {
              ...r,
              name,
              ledgerId,
              type: input.type,
              amount,
              feeAmount: input.type === 'transfer' ? Math.max(0, Math.trunc(input.feeAmount ?? 0)) : 0,
              accountId: input.accountId,
              toAccountId: input.type === 'transfer' ? input.toAccountId ?? null : null,
              categoryId: input.type === 'transfer' ? null : input.categoryId ?? null,
              tagIds: input.tagIds ?? r.tagIds,
              note: input.note?.trim() ?? '',
              frequency: input.frequency,
              nextRunAt: input.nextRunAt,
              enabled: input.enabled ?? r.enabled,
              updatedAt: now,
            }
          : r
      ),
    };
  }

  const newRule: RecurringRule = {
    id: generateId(),
    name,
    ledgerId,
    type: input.type,
    amount,
    feeAmount: input.type === 'transfer' ? Math.max(0, Math.trunc(input.feeAmount ?? 0)) : 0,
    accountId: input.accountId,
    toAccountId: input.type === 'transfer' ? input.toAccountId ?? null : null,
    categoryId: input.type === 'transfer' ? null : input.categoryId ?? null,
    tagIds: input.tagIds ?? [],
    note: input.note?.trim() ?? '',
    frequency: input.frequency,
    nextRunAt: input.nextRunAt,
    lastRunAt: null,
    enabled: input.enabled ?? true,
    createdAt: now,
    updatedAt: now,
  };

  return {
    ...norm,
    recurringRules: [...rules, newRule],
  };
}

export function toggleRecurringRule(
  snapshot: LedgerSnapshot,
  ruleId: string,
  enabled: boolean,
  now: number = Date.now()
): LedgerSnapshot {
  const norm = ensureV3Collections(snapshot, now);
  return {
    ...norm,
    recurringRules: (norm.recurringRules ?? []).map((r) =>
      r.id === ruleId ? { ...r, enabled, updatedAt: now } : r
    ),
  };
}

export function deleteRecurringRule(snapshot: LedgerSnapshot, ruleId: string): LedgerSnapshot {
  const norm = ensureV3Collections(snapshot);
  return {
    ...norm,
    recurringRules: (norm.recurringRules ?? []).filter((r) => r.id !== ruleId),
  };
}

function executeSingleOccurrence(
  snapshot: LedgerSnapshot,
  rule: RecurringRule,
  occurredAt: number,
  externalRef: string,
  now: number
): LedgerSnapshot {
  const noteText = rule.note ? `[周期] ${rule.name} · ${rule.note}` : `[周期] ${rule.name}`;
  if (rule.type === 'transfer' && rule.toAccountId) {
    return createTransfer(
      snapshot,
      {
        ledgerId: rule.ledgerId,
        amount: rule.amount,
        feeAmount: rule.feeAmount,
        fromAccountId: rule.accountId,
        toAccountId: rule.toAccountId,
        occurredAt,
        note: noteText,
        tagIds: rule.tagIds,
        externalRef,
      },
      now
    );
  }

  if ((rule.type === 'expense' || rule.type === 'income') && rule.categoryId) {
    return createExpenseOrIncome(
      snapshot,
      {
        ledgerId: rule.ledgerId,
        type: rule.type,
        amount: rule.amount,
        accountId: rule.accountId,
        categoryId: rule.categoryId,
        occurredAt,
        note: noteText,
        tagIds: rule.tagIds,
        externalRef,
      },
      now
    );
  }

  return snapshot;
}

/**
 * 自动扫描并补齐所有已到期的周期记账规则（幂等安全：通过 externalRef 确保同一周期日期绝不重复入账）
 */
export function processDueRecurringRules(
  snapshot: LedgerSnapshot,
  nowTs: number = Date.now()
): { snapshot: LedgerSnapshot; generatedCount: number } {
  let working = ensureV3Collections(snapshot, nowTs);
  const rules = working.recurringRules ?? [];
  if (rules.length === 0) {
    return { snapshot: working, generatedCount: 0 };
  }

  const existingRefs = new Set<string>();
  for (const tx of working.transactions) {
    if (tx.externalRef) {
      existingRefs.add(tx.externalRef);
    }
  }

  let generatedCount = 0;
  const updatedRules: RecurringRule[] = [];

  for (const rule of rules) {
    if (!rule.enabled || rule.nextRunAt > nowTs) {
      updatedRules.push(rule);
      continue;
    }

    let cursor = rule.nextRunAt;
    let lastExecuted = rule.lastRunAt;
    let guard = 0;

    while (cursor <= nowTs && guard < 36) {
      guard += 1;
      const ref = `recurring:${rule.id}:${getDateKey(cursor)}`;
      if (!existingRefs.has(ref)) {
        try {
          working = executeSingleOccurrence(working, rule, cursor, ref, nowTs);
          existingRefs.add(ref);
          generatedCount += 1;
          lastExecuted = cursor;
        } catch {
          // 若关联账户/分类已停用，跳过异常避免阻塞启动
          break;
        }
      }
      cursor = advanceRecurringTimestamp(cursor, rule.frequency);
    }

    updatedRules.push({
      ...rule,
      nextRunAt: cursor,
      lastRunAt: lastExecuted,
      updatedAt: nowTs,
    });
  }

  return {
    snapshot: {
      ...working,
      recurringRules: updatedRules,
    },
    generatedCount,
  };
}

/**
 * 手动立即执行一期周期账单（例如提前交房租），并将下次计划时间顺延一个周期
 */
export function runRecurringRuleNow(
  snapshot: LedgerSnapshot,
  ruleId: string,
  nowTs: number = Date.now()
): LedgerSnapshot {
  const norm = ensureV3Collections(snapshot, nowTs);
  const rule = (norm.recurringRules ?? []).find((r) => r.id === ruleId);
  if (!rule) {
    throw new Error('未找到该周期记账规则');
  }
  const ref = `recurring_manual:${rule.id}:${nowTs}`;
  const afterTx = executeSingleOccurrence(norm, rule, nowTs, ref, nowTs);
  const nextRun = advanceRecurringTimestamp(
    Math.max(rule.nextRunAt, nowTs),
    rule.frequency
  );

  return {
    ...afterTx,
    recurringRules: (afterTx.recurringRules ?? []).map((r) =>
      r.id === rule.id
        ? { ...r, lastRunAt: nowTs, nextRunAt: nextRun, updatedAt: nowTs }
        : r
    ),
  };
}
