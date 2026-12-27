import { buildDefaultLedgers, buildDefaultSeedData } from '../constants/seed';
import {
  Account,
  AccountKind,
  AccountSubType,
  AdjustBalanceInput,
  ALL_LEDGERS_VIEW_ID,
  Category,
  CategoryType,
  CreateExpenseOrIncomeInput,
  CreateRefundInput,
  CreateTransferInput,
  DEFAULT_LEDGER_ID,
  LedgerBook,
  LedgerSnapshot,
  LOCAL_OWNER_ID,
  Merchant,
  MonthlySummary,
  NetWorthSummary,
  ReimbursementItem,
  SettleReimbursementInput,
  SyncTombstones,
  Tag,
  TombstoneCollection,
  Transaction,
  TransactionFilter,
  UpdateTransactionInput,
} from '../types/ledger';
import { getDateKey, isSameYearMonth } from '../utils/date';
import { generateId } from '../utils/id';

export function getTransactionLedgerId(tx: Transaction): string {
  return tx.ledgerId || DEFAULT_LEDGER_ID;
}

export function resolveWritableLedgerId(
  snapshot: LedgerSnapshot,
  explicitLedgerId?: string | null
): string {
  const ledgers = snapshot.ledgers && snapshot.ledgers.length > 0 ? snapshot.ledgers : buildDefaultLedgers();
  if (
    explicitLedgerId &&
    explicitLedgerId !== ALL_LEDGERS_VIEW_ID &&
    ledgers.some((l) => !l.isArchived && l.id === explicitLedgerId)
  ) {
    return explicitLedgerId;
  }
  const activeId = snapshot.activeLedgerId;
  if (
    activeId &&
    activeId !== ALL_LEDGERS_VIEW_ID &&
    ledgers.some((l) => !l.isArchived && l.id === activeId)
  ) {
    return activeId;
  }
  return (
    ledgers.find((l) => !l.isArchived && l.isDefault)?.id ??
    ledgers.find((l) => !l.isArchived)?.id ??
    DEFAULT_LEDGER_ID
  );
}

export function createInitialSnapshot(now: number = Date.now()): LedgerSnapshot {
  const { ledgers, accounts, categories, tags } = buildDefaultSeedData(now);
  return {
    version: 3,
    exportedAt: now,
    lastUsedAccountId: accounts[0]?.id ?? null,
    activeLedgerId: DEFAULT_LEDGER_ID,
    ledgers,
    budgets: [],
    recurringRules: [],
    accounts,
    categories,
    tags,
    transactions: [],
    reimbursementItems: [],
    tombstones: {},
    merchantCategoryMap: {},
    cloudOcrConfig: {
      enabled: false,
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      apiKey: '',
      model: 'qwen-vl-max',
    },
  };
}

/**
 * 在快照中记录硬删除 Tombstone（collection + id ➔ 删除时间戳），供多端同步合并时剔除已删除实体。
 */
export function markTombstones(
  snapshot: LedgerSnapshot,
  collection: TombstoneCollection,
  ids: Iterable<string>,
  now: number = Date.now()
): SyncTombstones {
  const next: SyncTombstones = { ...(snapshot.tombstones ?? {}) };
  const bucket = { ...(next[collection] ?? {}) };
  let changed = false;
  for (const id of ids) {
    // 同一实体重复删除时保留较新的时间戳
    if (!(bucket[id]! >= now)) {
      bucket[id] = now;
      changed = true;
    }
  }
  if (changed) {
    next[collection] = bucket;
  }
  return next;
}

/** 报销明细没有单独 id，以 `核销单:垫付单` 作为 Tombstone 键，供关系表同步推送软删除 */
export function reimbursementItemKey(item: Pick<ReimbursementItem, 'settlementTransactionId' | 'expenseTransactionId'>): string {
  return `${item.settlementTransactionId}:${item.expenseTransactionId}`;
}

export function markReimbursementItemTombstones(
  tombstones: SyncTombstones,
  items: readonly ReimbursementItem[],
  now: number = Date.now()
): SyncTombstones {
  const bucket = { ...(tombstones.reimbursementItems ?? {}) };
  for (const item of items) {
    const key = reimbursementItemKey(item);
    if (!(bucket[key]! >= now)) bucket[key] = now;
  }
  return { ...tombstones, reimbursementItems: bucket };
}

/** 把 'local' 与空值归一化为 null，便于比较实体归属人 */
export function normalizeOwnerId(ownerId: string | null | undefined): string | null {
  return !ownerId || ownerId === LOCAL_OWNER_ID ? null : ownerId;
}

/**
 * 流水是否应计入某账户（账户归属个人、流水归属账本）：
 * 仅当流水的账户归属人为空/'local'（本人离线数据）或与账户归属人一致时才计入。
 * 这样共享账本中伴侣用 TA 的「微信零钱」（seed id 同为 acc_wechat）记的账，不会扣减我的余额。
 */
export function transactionAffectsAccount(
  tx: Transaction,
  account: Pick<Account, 'ownerId'>
): boolean {
  const txOwner = normalizeOwnerId(tx.ownerId);
  return txOwner === null || txOwner === normalizeOwnerId(account.ownerId);
}

/**
 * 根据账户 initialBalance 与全部交易流水，确定性地重算所有账户的 currentBalance。
 * 保证增、删、改、平账、导入备份在任何组合下绝不出现余额漂移。
 * 余额隔离：他人（ownerId 与账户归属人不一致）的流水不计入本人账户余额。
 */
export function recalculateAccounts(accounts: Account[], transactions: Transaction[]): Account[] {
  const deltaMap = new Map<string, number>();
  const ownerById = new Map<string, string | undefined>();
  for (const acc of accounts) {
    ownerById.set(acc.id, acc.ownerId);
  }

  const addDelta = (tx: Transaction, accountId: string | null | undefined, delta: number) => {
    if (!accountId || delta === 0) return;
    // 账户不在本地（如对方私有账户）或归属人不一致时不计入
    if (!ownerById.has(accountId)) return;
    if (!transactionAffectsAccount(tx, { ownerId: ownerById.get(accountId) })) return;
    deltaMap.set(accountId, (deltaMap.get(accountId) ?? 0) + delta);
  };

  for (const tx of transactions) {
    switch (tx.type) {
      case 'expense':
        addDelta(tx, tx.accountId, -tx.amount);
        break;
      case 'income':
        addDelta(tx, tx.accountId, tx.amount);
        break;
      case 'transfer':
        addDelta(tx, tx.accountId, -(tx.amount + tx.feeAmount));
        addDelta(tx, tx.toAccountId, tx.amount);
        break;
      case 'refund':
        addDelta(tx, tx.accountId, tx.amount);
        break;
      case 'reimbursement_settle':
        addDelta(tx, tx.accountId, tx.amount);
        break;
      case 'balance_adjustment':
        addDelta(tx, tx.accountId, tx.amount);
        break;
    }
  }

  return accounts.map((acc) => ({
    ...acc,
    currentBalance: acc.initialBalance + (deltaMap.get(acc.id) ?? 0),
  }));
}

/** 流水上的分类显示路径快照（如「餐饮 · 午餐」）；无分类或本地找不到分类时返回空串 */
export function getTransactionCategorySnapshotLabel(
  categories: Category[],
  categoryId: string | null | undefined
): string {
  if (!categoryId) return '';
  const cat = categories.find((c) => c.id === categoryId);
  if (!cat) return '';
  const parent = cat.parentId ? categories.find((c) => c.id === cat.parentId) : null;
  return parent ? `${parent.name} · ${cat.name}` : cat.name;
}

/**
 * 账户名称展示：本地有该账户用本地名；否则（共享账本中对方的私有账户）回退到流水上的账户名快照。
 */
export function resolveTransactionAccountName(
  snapshot: Pick<LedgerSnapshot, 'accounts'>,
  accountId: string | null | undefined,
  fallbackLabel?: string
): string {
  if (!accountId) return fallbackLabel || '账户';
  return snapshot.accounts.find((a) => a.id === accountId)?.name ?? fallbackLabel ?? '账户';
}

/**
 * 分类展示：本地有该分类按本地分类树展示；否则回退到流水上的分类快照
 * （共享账本中对方使用的自定义分类在本机不存在，只能只读展示快照文案）。
 */
export function resolveTransactionCategoryDisplay(
  snapshot: Pick<LedgerSnapshot, 'categories'>,
  categoryId: string | null | undefined,
  fallbackLabel?: string
): { primary: Category | null; secondary: Category | null; label: string; icon: string; color: string } {
  const local = getCategoryDisplayPath(snapshot.categories, categoryId ?? null);
  if (local.primary || local.secondary || !fallbackLabel) return local;
  return { primary: null, secondary: null, label: fallbackLabel, icon: '📝', color: '#64748B' };
}

/**
 * 为新流水生成归属人与展示快照：账户归属个人，记账人默认等于账户归属人
 * （未登录时为 'local'，登录认领后由 store 替换为真实 userId 与昵称）。
 */
function buildTransactionAttribution(
  snapshot: LedgerSnapshot,
  account: Account,
  options: { toAccountId?: string | null; categoryId?: string | null }
): Pick<Transaction, 'ownerId' | 'createdBy' | 'accountLabel' | 'toAccountLabel' | 'categoryLabel'> {
  const ownerId = account.ownerId ?? LOCAL_OWNER_ID;
  const toAccount = options.toAccountId
    ? snapshot.accounts.find((a) => a.id === options.toAccountId)
    : undefined;
  return {
    ownerId,
    createdBy: ownerId,
    accountLabel: account.name,
    toAccountLabel: toAccount?.name ?? '',
    categoryLabel: getTransactionCategorySnapshotLabel(snapshot.categories, options.categoryId),
  };
}

export function getRefundedAmountForExpense(snapshot: LedgerSnapshot, expenseId: string): number {
  let sum = 0;
  for (const tx of snapshot.transactions) {
    if (tx.type === 'refund' && tx.parentTransactionId === expenseId) {
      sum += tx.amount;
    }
  }
  return sum;
}

export function getCategoryDisplayPath(categories: Category[], categoryId: string | null): {
  primary: Category | null;
  secondary: Category | null;
  label: string;
  icon: string;
  color: string;
} {
  if (!categoryId) {
    return { primary: null, secondary: null, label: '未分类', icon: '📝', color: '#64748B' };
  }
  const cat = categories.find((c) => c.id === categoryId) ?? null;
  if (!cat) {
    return { primary: null, secondary: null, label: '未知分类', icon: '📝', color: '#64748B' };
  }
  if (!cat.parentId) {
    return {
      primary: cat,
      secondary: null,
      label: cat.name,
      icon: cat.icon,
      color: cat.color,
    };
  }
  const parent = categories.find((c) => c.id === cat.parentId) ?? null;
  return {
    primary: parent,
    secondary: cat,
    label: parent ? `${parent.name} · ${cat.name}` : cat.name,
    icon: parent?.icon || cat.icon,
    color: cat.color || parent?.color || '#64748B',
  };
}

// ==================== 账户操作 ====================

function normalizeDayOfMonth(day: number | null | undefined, label: string): number | null {
  if (day === null || day === undefined) return null;
  const n = Math.trunc(day);
  if (Number.isNaN(n) || n < 1 || n > 31) {
    throw new Error(`${label}必须为 1 到 31 之间的整数`);
  }
  return n;
}

export interface CreateAccountInput {
  name: string;
  kind: AccountKind;
  subType: AccountSubType;
  /** 用户输入的初始当前余额（分；若为负债账户且用户输入欠款 500 元，调用方传入 -50000） */
  initialBalance: number;
  icon: string;
  color: string;
  includeInNetWorth?: boolean;
  isHidden?: boolean;
  billingDay?: number | null;
  repaymentDay?: number | null;
}

export function addAccount(
  snapshot: LedgerSnapshot,
  input: CreateAccountInput,
  now: number = Date.now()
): LedgerSnapshot {
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    throw new Error('请输入账户名称');
  }
  const billingDay =
    input.kind === 'liability' ? normalizeDayOfMonth(input.billingDay, '账单日') : null;
  const repaymentDay =
    input.kind === 'liability' ? normalizeDayOfMonth(input.repaymentDay, '还款日') : null;
  const maxOrder = snapshot.accounts.reduce((m, a) => Math.max(m, a.sortOrder), 0);
  const newAcc: Account = {
    id: generateId(),
    name: trimmedName,
    kind: input.kind,
    subType: input.subType,
    initialBalance: Math.trunc(input.initialBalance),
    currentBalance: Math.trunc(input.initialBalance),
    currency: 'CNY',
    icon: input.icon || '💳',
    color: input.color || '#2563EB',
    includeInNetWorth: input.includeInNetWorth ?? true,
    isArchived: false,
    isHidden: Boolean(input.isHidden),
    billingDay,
    repaymentDay,
    sortOrder: maxOrder + 1,
    createdAt: now,
    updatedAt: now,
    ownerId: LOCAL_OWNER_ID,
  };
  const accounts = recalculateAccounts([...snapshot.accounts, newAcc], snapshot.transactions);
  return {
    ...snapshot,
    accounts,
    lastUsedAccountId: snapshot.lastUsedAccountId ?? newAcc.id,
  };
}

export interface UpdateAccountInput {
  id: string;
  name?: string;
  kind?: AccountKind;
  subType?: AccountSubType;
  icon?: string;
  color?: string;
  includeInNetWorth?: boolean;
  isArchived?: boolean;
  isHidden?: boolean;
  billingDay?: number | null;
  repaymentDay?: number | null;
}

export function updateAccount(
  snapshot: LedgerSnapshot,
  input: UpdateAccountInput,
  now: number = Date.now()
): LedgerSnapshot {
  const exists = snapshot.accounts.find((a) => a.id === input.id);
  if (!exists) {
    throw new Error('未找到该账户');
  }
  const nextName = input.name !== undefined ? input.name.trim() : exists.name;
  if (!nextName) {
    throw new Error('账户名称不能为空');
  }
  const nextKind = input.kind ?? exists.kind;
  const nextBillingDay =
    nextKind === 'liability'
      ? input.billingDay !== undefined
        ? normalizeDayOfMonth(input.billingDay, '账单日')
        : exists.billingDay ?? null
      : null;
  const nextRepaymentDay =
    nextKind === 'liability'
      ? input.repaymentDay !== undefined
        ? normalizeDayOfMonth(input.repaymentDay, '还款日')
        : exists.repaymentDay ?? null
      : null;

  const nextAccounts = snapshot.accounts.map((a) =>
    a.id === input.id
      ? {
          ...a,
          name: nextName,
          kind: nextKind,
          subType: input.subType ?? a.subType,
          icon: input.icon ?? a.icon,
          color: input.color ?? a.color,
          includeInNetWorth: input.includeInNetWorth ?? a.includeInNetWorth,
          isArchived: input.isArchived ?? a.isArchived,
          isHidden: input.isHidden !== undefined ? input.isHidden : Boolean(a.isHidden),
          billingDay: nextBillingDay,
          repaymentDay: nextRepaymentDay,
          updatedAt: now,
        }
      : a
  );
  return {
    ...snapshot,
    accounts: recalculateAccounts(nextAccounts, snapshot.transactions),
  };
}

export function deleteOrArchiveAccount(
  snapshot: LedgerSnapshot,
  accountId: string,
  now: number = Date.now()
): LedgerSnapshot {
  const hasTx = snapshot.transactions.some(
    (t) =>
      (t.accountId === accountId || t.toAccountId === accountId) &&
      // 共享账本中他人使用同名默认账户（如各自的 acc_wechat）记的账不应阻止删除本人账户
      transactionAffectsAccount(t, { ownerId: snapshot.accounts.find((a) => a.id === accountId)?.ownerId })
  );
  if (hasTx) {
    // 已有流水的账户自动归档停用，保护历史账目闭合
    return updateAccount(snapshot, { id: accountId, isArchived: true }, now);
  }
  const remaining = snapshot.accounts.filter((a) => a.id !== accountId);
  if (remaining.filter((a) => !a.isArchived).length === 0) {
    throw new Error('至少需要保留一个可用账户');
  }
  return {
    ...snapshot,
    tombstones: markTombstones(snapshot, 'accounts', [accountId], now),
    accounts: remaining,
    lastUsedAccountId:
      snapshot.lastUsedAccountId === accountId
        ? remaining.find((a) => !a.isArchived)?.id ?? null
        : snapshot.lastUsedAccountId,
  };
}

/**
 * 余额平账：根据目标真实余额自动生成一笔 balance_adjustment 流水，不污染月度收支报表。
 */
export function adjustAccountBalance(
  snapshot: LedgerSnapshot,
  input: AdjustBalanceInput,
  now: number = Date.now()
): LedgerSnapshot {
  const account = snapshot.accounts.find((a) => a.id === input.accountId);
  if (!account) {
    throw new Error('未找到要平账的账户');
  }
  const target = Math.trunc(input.targetBalance);
  const delta = target - account.currentBalance;
  if (delta === 0) {
    return snapshot;
  }

  const adjustmentTx: Transaction = {
    id: generateId(),
    ledgerId: resolveWritableLedgerId(snapshot),
    type: 'balance_adjustment',
    amount: delta,
    feeAmount: 0,
    accountId: account.id,
    toAccountId: null,
    categoryId: null,
    parentTransactionId: null,
    reimbursableStatus: 'none',
    currency: account.currency,
    occurredAt: input.occurredAt ?? now,
    note: input.note?.trim() || '余额调整（平账）',
    tagIds: [],
    ...buildTransactionAttribution(snapshot, account, {}),
    createdAt: now,
    updatedAt: now,
  };

  const nextTransactions = [adjustmentTx, ...snapshot.transactions];
  return {
    ...snapshot,
    transactions: nextTransactions,
    accounts: recalculateAccounts(snapshot.accounts, nextTransactions),
  };
}

// ==================== 记账流水操作 ====================

function ensureMerchantInList(
  merchants: Merchant[] | undefined,
  merchantName: string | undefined,
  now: number
): Merchant[] {
  const list = merchants ?? [];
  const name = merchantName?.trim() ?? '';
  if (!name) return list;
  const existing = list.find((m) => m.name === name);
  if (existing) {
    if (!existing.isArchived) return list;
    return list.map((m) =>
      m.id === existing.id ? { ...m, isArchived: false, updatedAt: now } : m
    );
  }
  return [
    ...list,
    {
      id: generateId(),
      name,
      isArchived: false,
      createdAt: now,
      updatedAt: now,
      ownerId: LOCAL_OWNER_ID,
    },
  ];
}

export function createExpenseOrIncome(
  snapshot: LedgerSnapshot,
  input: CreateExpenseOrIncomeInput,
  now: number = Date.now()
): LedgerSnapshot {
  const amount = Math.trunc(input.amount);
  if (amount <= 0) {
    throw new Error('金额必须大于 0');
  }
  const account = snapshot.accounts.find((a) => a.id === input.accountId && !a.isArchived);
  if (!account) {
    throw new Error('请选择有效的账户');
  }
  const category = snapshot.categories.find((c) => c.id === input.categoryId && !c.isArchived);
  if (!category || category.type !== input.type) {
    throw new Error('请选择匹配的收支分类');
  }

  const tx: Transaction = {
    id: generateId(),
    ledgerId: resolveWritableLedgerId(snapshot, input.ledgerId),
    type: input.type,
    amount,
    feeAmount: 0,
    accountId: account.id,
    toAccountId: null,
    categoryId: category.id,
    parentTransactionId: null,
    reimbursableStatus: input.type === 'expense' && input.reimbursable ? 'pending' : 'none',
    currency: account.currency,
    occurredAt: input.occurredAt,
    merchant: input.merchant?.trim() ?? '',
    note: input.note?.trim() ?? '',
    tagIds: input.tagIds ?? [],
    externalRef: input.externalRef ?? null,
    ...buildTransactionAttribution(snapshot, account, { categoryId: category.id }),
    createdAt: now,
    updatedAt: now,
  };

  const nextTransactions = [tx, ...snapshot.transactions];
  return {
    ...snapshot,
    lastUsedAccountId: account.id,
    merchants: ensureMerchantInList(snapshot.merchants, tx.merchant, now),
    transactions: nextTransactions,
    accounts: recalculateAccounts(snapshot.accounts, nextTransactions),
  };
}

export function createTransfer(
  snapshot: LedgerSnapshot,
  input: CreateTransferInput,
  now: number = Date.now()
): LedgerSnapshot {
  const amount = Math.trunc(input.amount);
  const feeAmount = Math.trunc(input.feeAmount ?? 0);
  if (amount <= 0) {
    throw new Error('转账金额必须大于 0');
  }
  if (feeAmount < 0) {
    throw new Error('手续费不能为负数');
  }
  if (input.fromAccountId === input.toAccountId) {
    throw new Error('转出账户和转入账户不能相同');
  }
  const fromAcc = snapshot.accounts.find((a) => a.id === input.fromAccountId && !a.isArchived);
  const toAcc = snapshot.accounts.find((a) => a.id === input.toAccountId && !a.isArchived);
  if (!fromAcc || !toAcc) {
    throw new Error('请选择有效的转出和转入账户');
  }

  const tx: Transaction = {
    id: generateId(),
    ledgerId: resolveWritableLedgerId(snapshot, input.ledgerId),
    type: 'transfer',
    amount,
    feeAmount,
    accountId: fromAcc.id,
    toAccountId: toAcc.id,
    categoryId: input.categoryId ?? null,
    parentTransactionId: null,
    reimbursableStatus: 'none',
    currency: fromAcc.currency,
    occurredAt: input.occurredAt,
    merchant: input.merchant?.trim() ?? '',
    note: input.note?.trim() ?? '',
    tagIds: input.tagIds ?? [],
    externalRef: input.externalRef ?? null,
    ...buildTransactionAttribution(snapshot, fromAcc, {
      toAccountId: toAcc.id,
      categoryId: input.categoryId ?? null,
    }),
    createdAt: now,
    updatedAt: now,
  };

  const nextTransactions = [tx, ...snapshot.transactions];
  return {
    ...snapshot,
    lastUsedAccountId: fromAcc.id,
    merchants: ensureMerchantInList(snapshot.merchants, tx.merchant, now),
    transactions: nextTransactions,
    accounts: recalculateAccounts(snapshot.accounts, nextTransactions),
  };
}

export function createRefund(
  snapshot: LedgerSnapshot,
  input: CreateRefundInput,
  now: number = Date.now()
): LedgerSnapshot {
  const amount = Math.trunc(input.amount);
  if (amount <= 0) {
    throw new Error('退款金额必须大于 0');
  }
  const parent = snapshot.transactions.find((t) => t.id === input.parentExpenseId);
  if (!parent || parent.type !== 'expense') {
    throw new Error('未找到对应的原支出账单');
  }
  if (parent.reimbursableStatus === 'settled') {
    throw new Error('该笔支出已报销核销，无法直接发起退款');
  }

  const alreadyRefunded = getRefundedAmountForExpense(snapshot, parent.id);
  const remaining = parent.amount - alreadyRefunded;
  if (amount > remaining) {
    throw new Error(`退款金额不能超过该账单剩余可退金额（剩余可退 ${(remaining / 100).toFixed(2)} 元）`);
  }

  const refundAcc = snapshot.accounts.find((a) => a.id === input.refundAccountId);
  if (!refundAcc) {
    throw new Error('请选择有效的退款入账账户');
  }

  const refundTx: Transaction = {
    id: generateId(),
    ledgerId: getTransactionLedgerId(parent),
    type: 'refund',
    amount,
    feeAmount: 0,
    accountId: refundAcc.id,
    toAccountId: null,
    categoryId: parent.categoryId,
    parentTransactionId: parent.id,
    reimbursableStatus: 'none',
    currency: refundAcc.currency,
    occurredAt: input.occurredAt,
    note: input.note?.trim() || '订单退款',
    tagIds: [...parent.tagIds],
    ...buildTransactionAttribution(snapshot, refundAcc, { categoryId: parent.categoryId }),
    createdAt: now,
    updatedAt: now,
  };

  const nextTransactions = [refundTx, ...snapshot.transactions];
  return {
    ...snapshot,
    transactions: nextTransactions,
    accounts: recalculateAccounts(snapshot.accounts, nextTransactions),
  };
}

export function settleReimbursements(
  snapshot: LedgerSnapshot,
  input: SettleReimbursementInput,
  now: number = Date.now()
): LedgerSnapshot {
  if (input.expenseIds.length === 0) {
    throw new Error('请至少勾选一笔待报销账单');
  }
  const actualReceived = Math.trunc(input.actualReceivedAmount);
  if (actualReceived < 0) {
    throw new Error('实收报销金额不能为负数');
  }
  const receiveAcc = snapshot.accounts.find((a) => a.id === input.receiveAccountId && !a.isArchived);
  if (!receiveAcc) {
    throw new Error('请选择有效的报销入账账户');
  }

  const uniqueIds = Array.from(new Set(input.expenseIds));
  const allocations: { expenseId: string; amount: number }[] = [];

  for (const expId of uniqueIds) {
    const exp = snapshot.transactions.find((t) => t.id === expId);
    if (!exp || exp.type !== 'expense' || exp.reimbursableStatus !== 'pending') {
      throw new Error('所选账单中包含非待报销记录，请刷新后重试');
    }
    const refunded = getRefundedAmountForExpense(snapshot, exp.id);
    const netPending = exp.amount - refunded;
    if (netPending <= 0) {
      throw new Error('所选账单已全额退款，无需报销');
    }
    allocations.push({ expenseId: exp.id, amount: netPending });
  }

  const firstSelectedExp = snapshot.transactions.find((t) => t.id === uniqueIds[0]);
  const settleTx: Transaction = {
    id: generateId(),
    ledgerId: input.ledgerId
      ? resolveWritableLedgerId(snapshot, input.ledgerId)
      : firstSelectedExp
        ? getTransactionLedgerId(firstSelectedExp)
        : resolveWritableLedgerId(snapshot),
    type: 'reimbursement_settle',
    amount: actualReceived,
    feeAmount: 0,
    accountId: receiveAcc.id,
    toAccountId: null,
    categoryId: null,
    parentTransactionId: null,
    reimbursableStatus: 'none',
    currency: receiveAcc.currency,
    occurredAt: input.occurredAt,
    note: input.note?.trim() || `报销入账（共 ${allocations.length} 笔）`,
    tagIds: [],
    ...buildTransactionAttribution(snapshot, receiveAcc, {}),
    createdAt: now,
    updatedAt: now,
  };

  const settleLedgerId = getTransactionLedgerId(settleTx);
  const selectedSet = new Set(uniqueIds);
  const nextTransactions: Transaction[] = [
    settleTx,
    ...snapshot.transactions.map((t) =>
      selectedSet.has(t.id)
        ? { ...t, reimbursableStatus: 'settled' as const, updatedAt: now }
        : t
    ),
  ];

  const nextReimbursementItems = [
    ...snapshot.reimbursementItems,
    ...allocations.map((a) => ({
      settlementTransactionId: settleTx.id,
      expenseTransactionId: a.expenseId,
      allocatedAmount: a.amount,
      ledgerId: settleLedgerId,
      ownerId: settleTx.ownerId,
      updatedAt: now,
    })),
  ];

  return {
    ...snapshot,
    transactions: nextTransactions,
    reimbursementItems: nextReimbursementItems,
    accounts: recalculateAccounts(snapshot.accounts, nextTransactions),
  };
}

export function updateTransaction(
  snapshot: LedgerSnapshot,
  input: UpdateTransactionInput,
  now: number = Date.now()
): LedgerSnapshot {
  const existing = snapshot.transactions.find((t) => t.id === input.id);
  if (!existing) {
    throw new Error('未找到要修改的账单');
  }
  if (existing.type === 'reimbursement_settle') {
    throw new Error('批量报销核销单暂不支持直接改金额，可删除后重新勾选核销');
  }
  if (existing.reimbursableStatus === 'settled') {
    throw new Error('该笔垫付账单已完成报销核销，请先删除对应报销收款记录后再修改');
  }

  const nextAmount = input.amount !== undefined ? Math.trunc(input.amount) : existing.amount;
  if (existing.type !== 'balance_adjustment' && nextAmount <= 0) {
    throw new Error('金额必须大于 0');
  }

  if (existing.type === 'expense') {
    const refunded = getRefundedAmountForExpense(snapshot, existing.id);
    if (nextAmount < refunded) {
      throw new Error(`修改后的支出金额不能小于已关联退款总额（已退 ${(refunded / 100).toFixed(2)} 元）`);
    }
  }

  if (existing.type === 'refund' && existing.parentTransactionId) {
    const parent = snapshot.transactions.find((t) => t.id === existing.parentTransactionId);
    if (parent) {
      const otherRefunds = snapshot.transactions
        .filter((t) => t.type === 'refund' && t.parentTransactionId === parent.id && t.id !== existing.id)
        .reduce((sum, t) => sum + t.amount, 0);
      if (nextAmount + otherRefunds > parent.amount) {
        throw new Error('退款金额不能超过原支出账单金额');
      }
    }
  }

  const nextAccountId = input.accountId ?? existing.accountId;
  const nextToAccountId =
    existing.type === 'transfer'
      ? input.toAccountId !== undefined
        ? input.toAccountId
        : existing.toAccountId
      : null;

  if (existing.type === 'transfer' && (!nextToAccountId || nextAccountId === nextToAccountId)) {
    throw new Error('转出账户和转入账户不能相同');
  }

  // 共享账本：修改他人记的流水时不允许更换账户，避免把对方的账算到自己账户头上
  const existingOwner = normalizeOwnerId(existing.ownerId) ?? normalizeOwnerId(existing.createdBy);
  const actorOwner = normalizeOwnerId(input.actorUserId);
  if (
    existingOwner &&
    actorOwner &&
    existingOwner !== actorOwner &&
    nextAccountId !== existing.accountId
  ) {
    throw new Error('不能更改他人记录账单的账户');
  }

  const nextFee =
    existing.type === 'transfer'
      ? Math.max(0, Math.trunc(input.feeAmount ?? existing.feeAmount))
      : 0;

  const nextReimbursableStatus =
    existing.type === 'expense'
      ? input.reimbursable !== undefined
        ? input.reimbursable
          ? 'pending'
          : 'none'
        : existing.reimbursableStatus
      : 'none';

  // 账户 / 分类变化后刷新展示快照；未登录的离线流水在更换账户后跟随新账户的归属人
  const nextAccount = snapshot.accounts.find((a) => a.id === nextAccountId);
  const nextToAccount = nextToAccountId
    ? snapshot.accounts.find((a) => a.id === nextToAccountId)
    : undefined;

  const updated: Transaction = {
    ...existing,
    ledgerId: input.ledgerId
      ? resolveWritableLedgerId(snapshot, input.ledgerId)
      : getTransactionLedgerId(existing),
    amount: nextAmount,
    feeAmount: nextFee,
    accountId: nextAccountId,
    toAccountId: nextToAccountId,
    categoryId: input.categoryId !== undefined ? input.categoryId : existing.categoryId,
    occurredAt: input.occurredAt ?? existing.occurredAt,
    merchant: input.merchant !== undefined ? input.merchant.trim() : existing.merchant ?? '',
    note: input.note !== undefined ? input.note.trim() : existing.note,
    tagIds: input.tagIds !== undefined ? input.tagIds : existing.tagIds,
    reimbursableStatus: nextReimbursableStatus,
    ownerId: normalizeOwnerId(existing.ownerId) ? existing.ownerId : nextAccount?.ownerId ?? existing.ownerId,
    accountLabel: nextAccount?.name ?? existing.accountLabel ?? '',
    toAccountLabel: existing.type === 'transfer' ? nextToAccount?.name ?? existing.toAccountLabel ?? '' : '',
    categoryLabel: getTransactionCategorySnapshotLabel(
      snapshot.categories,
      input.categoryId !== undefined ? input.categoryId : existing.categoryId
    ),
    updatedAt: now,
  };

  const nextTransactions = snapshot.transactions.map((t) => (t.id === updated.id ? updated : t));
  return {
    ...snapshot,
    merchants: ensureMerchantInList(snapshot.merchants, updated.merchant, now),
    transactions: nextTransactions,
    accounts: recalculateAccounts(snapshot.accounts, nextTransactions),
  };
}

export function deleteTransaction(
  snapshot: LedgerSnapshot,
  transactionId: string,
  now: number = Date.now()
): LedgerSnapshot {
  const target = snapshot.transactions.find((t) => t.id === transactionId);
  if (!target) {
    return snapshot;
  }

  if (target.type === 'expense' && target.reimbursableStatus === 'settled') {
    throw new Error('该笔支出已完成报销核销，请先删除对应的报销入账记录');
  }

  // 若删除的是批量报销核销单，自动将关联的垫付单恢复为 pending 待报销状态
  if (target.type === 'reimbursement_settle') {
    const relatedItems = snapshot.reimbursementItems.filter(
      (i) => i.settlementTransactionId === target.id
    );
    const revertExpenseIds = new Set(relatedItems.map((i) => i.expenseTransactionId));
    const nextTransactions = snapshot.transactions
      .filter((t) => t.id !== target.id)
      .map((t) =>
        revertExpenseIds.has(t.id)
          ? { ...t, reimbursableStatus: 'pending' as const, updatedAt: now }
          : t
      );
    const nextReimbItems = snapshot.reimbursementItems.filter(
      (i) => i.settlementTransactionId !== target.id
    );
    return {
      ...snapshot,
      tombstones: markReimbursementItemTombstones(
        markTombstones(snapshot, 'transactions', [target.id], now),
        relatedItems,
        now
      ),
      transactions: nextTransactions,
      reimbursementItems: nextReimbItems,
      accounts: recalculateAccounts(snapshot.accounts, nextTransactions),
    };
  }

  // 若删除的是原支出单，同时级联移除关联到它的子退款单，保证账目对称回滚
  const idsToRemove = new Set<string>([target.id]);
  if (target.type === 'expense') {
    for (const tx of snapshot.transactions) {
      if (tx.type === 'refund' && tx.parentTransactionId === target.id) {
        idsToRemove.add(tx.id);
      }
    }
  }

  const nextTransactions = snapshot.transactions.filter((t) => !idsToRemove.has(t.id));
  return {
    ...snapshot,
    tombstones: markTombstones(snapshot, 'transactions', idsToRemove, now),
    transactions: nextTransactions,
    accounts: recalculateAccounts(snapshot.accounts, nextTransactions),
  };
}

// ==================== 分类与标签管理 ====================

export interface SaveCategoryInput {
  id?: string;
  parentId?: string | null;
  type: CategoryType;
  name: string;
  icon: string;
  color: string;
}

export function saveCategory(
  snapshot: LedgerSnapshot,
  input: SaveCategoryInput,
  now: number = Date.now()
): LedgerSnapshot {
  const name = input.name.trim();
  if (!name) {
    throw new Error('请输入分类名称');
  }
  if (input.parentId) {
    const parent = snapshot.categories.find((c) => c.id === input.parentId);
    if (!parent || parent.parentId !== null || parent.type !== input.type) {
      throw new Error('二级分类必须挂在同类型的一级分类下');
    }
  }

  if (input.id) {
    return {
      ...snapshot,
      categories: snapshot.categories.map((c) =>
        c.id === input.id
          ? {
              ...c,
              name,
              icon: input.icon || c.icon,
              color: input.color || c.color,
              updatedAt: now,
            }
          : c
      ),
    };
  }

  const siblings = snapshot.categories.filter(
    (c) => c.type === input.type && c.parentId === (input.parentId ?? null)
  );
  const maxOrder = siblings.reduce((m, c) => Math.max(m, c.sortOrder), 0);

  const newCat: Category = {
    id: generateId(),
    parentId: input.parentId ?? null,
    type: input.type,
    name,
    icon: input.icon || '📝',
    color: input.color || '#2563EB',
    isSystem: false,
    systemKey: null,
    isArchived: false,
    sortOrder: maxOrder + 1,
    createdAt: now,
    updatedAt: now,
    ownerId: LOCAL_OWNER_ID,
  };

  return {
    ...snapshot,
    categories: [...snapshot.categories, newCat],
  };
}

export function reorderCategories(
  snapshot: LedgerSnapshot,
  orderedIds: string[],
  now: number = Date.now()
): LedgerSnapshot {
  if (orderedIds.length === 0) return snapshot;
  const orderMap = new Map<string, number>();
  orderedIds.forEach((id, idx) => orderMap.set(id, idx + 1));
  return {
    ...snapshot,
    categories: snapshot.categories.map((c) => {
      const nextOrder = orderMap.get(c.id);
      if (nextOrder === undefined || nextOrder === c.sortOrder) return c;
      return { ...c, sortOrder: nextOrder, updatedAt: now };
    }),
  };
}

export function archiveOrDeleteCategory(
  snapshot: LedgerSnapshot,
  categoryId: string,
  now: number = Date.now()
): LedgerSnapshot {
  const target = snapshot.categories.find((c) => c.id === categoryId);
  if (!target) return snapshot;
  if (target.isSystem) {
    throw new Error('系统内置分类不可删除');
  }

  const childIds = snapshot.categories
    .filter((c) => c.parentId === categoryId)
    .map((c) => c.id);
  const familySet = new Set([categoryId, ...childIds]);

  const usedInTx = snapshot.transactions.some(
    (t) => t.categoryId !== null && familySet.has(t.categoryId)
  );

  if (usedInTx) {
    return {
      ...snapshot,
      categories: snapshot.categories.map((c) =>
        familySet.has(c.id) ? { ...c, isArchived: true, updatedAt: now } : c
      ),
    };
  }

  return {
    ...snapshot,
    tombstones: markTombstones(snapshot, 'categories', familySet, now),
    categories: snapshot.categories.filter((c) => !familySet.has(c.id)),
  };
}

export function saveTag(
  snapshot: LedgerSnapshot,
  input: { id?: string; name: string; color: string },
  now: number = Date.now()
): LedgerSnapshot {
  const name = input.name.trim().replace(/^#/, '');
  if (!name) {
    throw new Error('请输入标签名称');
  }
  const duplicate = snapshot.tags.find(
    (t) => !t.isArchived && t.name === name && t.id !== input.id
  );
  if (duplicate) {
    throw new Error('该标签名称已存在');
  }

  if (input.id) {
    return {
      ...snapshot,
      tags: snapshot.tags.map((t) =>
        t.id === input.id ? { ...t, name, color: input.color || t.color, updatedAt: now } : t
      ),
    };
  }

  const newTag: Tag = {
    id: generateId(),
    name,
    color: input.color || '#2563EB',
    isArchived: false,
    createdAt: now,
    updatedAt: now,
    ownerId: LOCAL_OWNER_ID,
  };
  return {
    ...snapshot,
    tags: [...snapshot.tags, newTag],
  };
}

export function deleteTag(
  snapshot: LedgerSnapshot,
  tagId: string,
  now: number = Date.now()
): LedgerSnapshot {
  return {
    ...snapshot,
    tombstones: markTombstones(snapshot, 'tags', [tagId], now),
    tags: snapshot.tags.filter((t) => t.id !== tagId),
    transactions: snapshot.transactions.map((tx) =>
      tx.tagIds.includes(tagId)
        ? { ...tx, tagIds: tx.tagIds.filter((id) => id !== tagId) }
        : tx
    ),
  };
}

export function saveMerchant(
  snapshot: LedgerSnapshot,
  input: { id?: string; name: string },
  now: number = Date.now()
): LedgerSnapshot {
  const name = input.name.trim();
  if (!name) {
    throw new Error('请输入商户名称');
  }
  const list = snapshot.merchants ?? [];
  const duplicate = list.find((m) => !m.isArchived && m.name === name && m.id !== input.id);
  if (duplicate) {
    throw new Error('该商户名称已存在');
  }

  if (input.id) {
    const old = list.find((m) => m.id === input.id);
    if (!old) throw new Error('未找到该商户');
    const oldName = old.name;
    return {
      ...snapshot,
      merchants: list.map((m) => (m.id === input.id ? { ...m, name, updatedAt: now } : m)),
      transactions:
        oldName !== name
          ? snapshot.transactions.map((tx) =>
              tx.merchant === oldName ? { ...tx, merchant: name, updatedAt: now } : tx
            )
          : snapshot.transactions,
    };
  }

  return {
    ...snapshot,
    merchants: [
      ...list,
      {
        id: generateId(),
        name,
        isArchived: false,
        createdAt: now,
        updatedAt: now,
        ownerId: LOCAL_OWNER_ID,
      },
    ],
  };
}

export function deleteMerchant(snapshot: LedgerSnapshot, merchantId: string): LedgerSnapshot {
  const list = snapshot.merchants ?? [];
  return {
    ...snapshot,
    tombstones: markTombstones(snapshot, 'merchants', [merchantId], Date.now()),
    merchants: list.filter((m) => m.id !== merchantId),
  };
}

// ==================== 统计、聚合与筛选查询 ====================

export function computeNetWorthSummary(snapshot: LedgerSnapshot): NetWorthSummary {
  let totalAssets = 0;
  let totalLiabilities = 0;
  let netWorth = 0;

  for (const acc of snapshot.accounts) {
    if (acc.isArchived || !acc.includeInNetWorth) continue;
    netWorth += acc.currentBalance;
    if (acc.kind === 'asset') {
      totalAssets += acc.currentBalance;
    } else {
      // 负债账户欠款为负数（如 -50000 表示欠 500 元），若有溢缴款(>0)则冲减总负债或保持直观非负欠款展示
      if (acc.currentBalance < 0) {
        totalLiabilities += Math.abs(acc.currentBalance);
      } else {
        totalAssets += acc.currentBalance;
      }
    }
  }

  // 待报销垫付只统计本人账户上的支出（共享账本中他人的垫付不算作我的待报销）
  let pendingReimbursement = 0;
  const accountsById = new Map(snapshot.accounts.map((acc) => [acc.id, acc]));
  for (const tx of snapshot.transactions) {
    if (tx.type === 'expense' && tx.reimbursableStatus === 'pending') {
      const account = accountsById.get(tx.accountId);
      if (!account || !transactionAffectsAccount(tx, account)) continue;
      const refunded = getRefundedAmountForExpense(snapshot, tx.id);
      pendingReimbursement += Math.max(0, tx.amount - refunded);
    }
  }

  return {
    totalAssets,
    totalLiabilities,
    netWorth,
    pendingReimbursement,
  };
}

/**
 * 计算指定月份的收支总览：
 * 1. 普通支出（不含可报销垫付）计入当月支出，且任何关联退款（含跨月退款）回溯冲抵原支出所在月份。
 * 2. 转账本金不计入收支，但转账 feeAmount > 0 计入转账发生月的支出。
 * 3. 余额调整（平账）不计入收支。
 * 4. 批量报销核销：实收 > 垫付本金的盈余计入核销月收入；实收 < 垫付本金的差额计入核销月支出。
 */
export function computeMonthlySummary(
  snapshot: LedgerSnapshot,
  year: number,
  month: number,
  ledgerId?: string | null
): MonthlySummary {
  let totalExpense = 0;
  let totalIncome = 0;
  const filterByLedger = Boolean(ledgerId && ledgerId !== ALL_LEDGERS_VIEW_ID);

  // 预聚合每笔原支出关联的退款总额，以及每笔报销核销单关联的垫付本金总额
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

  for (const tx of snapshot.transactions) {
    if (filterByLedger && getTransactionLedgerId(tx) !== ledgerId) {
      continue;
    }
    if (!isSameYearMonth(tx.occurredAt, year, month)) {
      continue;
    }

    switch (tx.type) {
      case 'expense': {
        if (tx.reimbursableStatus === 'none') {
          const refunded = refundByParent.get(tx.id) ?? 0;
          totalExpense += Math.max(0, tx.amount - refunded);
        }
        break;
      }
      case 'income': {
        totalIncome += tx.amount;
        break;
      }
      case 'transfer': {
        if (tx.feeAmount > 0) {
          totalExpense += tx.feeAmount;
        }
        break;
      }
      case 'reimbursement_settle': {
        const principal = principalBySettlement.get(tx.id) ?? 0;
        const diff = tx.amount - principal;
        if (diff > 0) {
          totalIncome += diff;
        } else if (diff < 0) {
          totalExpense += Math.abs(diff);
        }
        break;
      }
      case 'refund':
      case 'balance_adjustment':
        // 退款已回溯冲抵原支出月份；平账不计入月度收支
        break;
    }
  }

  return {
    year,
    month,
    totalExpense,
    totalIncome,
    netBalance: totalIncome - totalExpense,
  };
}

export interface DayTransactionGroup {
  dateKey: string;
  dayExpense: number;
  dayIncome: number;
  transactions: Transaction[];
}

export function queryFilteredTransactions(
  snapshot: LedgerSnapshot,
  filter: TransactionFilter = {}
): Transaction[] {
  // 若按一级分类筛选，自动包含其下所有二级子分类
  let allowedCategoryIds: Set<string> | null = null;
  if (filter.categoryId) {
    allowedCategoryIds = new Set([filter.categoryId]);
    for (const c of snapshot.categories) {
      if (c.parentId === filter.categoryId) {
        allowedCategoryIds.add(c.id);
      }
    }
  }

  const kw = filter.keyword?.trim().toLowerCase() ?? '';
  const filterByLedger = Boolean(filter.ledgerId && filter.ledgerId !== ALL_LEDGERS_VIEW_ID);
  const filterAccount = filter.accountId
    ? snapshot.accounts.find((a) => a.id === filter.accountId)
    : undefined;

  return snapshot.transactions
    .filter((tx) => {
      if (filterByLedger && getTransactionLedgerId(tx) !== filter.ledgerId) {
        return false;
      }
      if (filter.createdBy && tx.createdBy !== filter.createdBy) {
        return false;
      }
      if (filter.year !== undefined && filter.month !== undefined) {
        if (!isSameYearMonth(tx.occurredAt, filter.year, filter.month)) {
          return false;
        }
      }
      if (filter.accountId) {
        if (tx.accountId !== filter.accountId && tx.toAccountId !== filter.accountId) {
          return false;
        }
        // 共享账本中他人使用同名默认账户记的账不属于本账户
        if (filterAccount && !transactionAffectsAccount(tx, filterAccount)) {
          return false;
        }
      }
      if (allowedCategoryIds) {
        if (!tx.categoryId || !allowedCategoryIds.has(tx.categoryId)) {
          return false;
        }
      }
      if (filter.tagId) {
        if (!tx.tagIds.includes(filter.tagId)) {
          return false;
        }
      }
      if (filter.type && filter.type !== 'all') {
        if (tx.type !== filter.type) {
          return false;
        }
      }
      if (kw) {
        const catPath = getCategoryDisplayPath(snapshot.categories, tx.categoryId).label.toLowerCase();
        const noteMatch = tx.note.toLowerCase().includes(kw);
        const merchantMatch = (tx.merchant ?? '').toLowerCase().includes(kw);
        const catMatch = catPath.includes(kw);
        const tagMatch = tx.tagIds.some((tid) => {
          const tag = snapshot.tags.find((t) => t.id === tid);
          return tag?.name.toLowerCase().includes(kw);
        });
        if (!noteMatch && !merchantMatch && !catMatch && !tagMatch) {
          return false;
        }
      }
      return true;
    })
    .sort((a, b) => b.occurredAt - a.occurredAt || b.createdAt - a.createdAt);
}

export function groupTransactionsByDay(
  snapshot: LedgerSnapshot,
  transactions: Transaction[]
): DayTransactionGroup[] {
  const groupsMap = new Map<string, DayTransactionGroup>();

  for (const tx of transactions) {
    const dateKey = getDateKey(tx.occurredAt);
    let group = groupsMap.get(dateKey);
    if (!group) {
      group = {
        dateKey,
        dayExpense: 0,
        dayIncome: 0,
        transactions: [],
      };
      groupsMap.set(dateKey, group);
    }
    group.transactions.push(tx);

    // 每日流水小计展示当日实际发生的常规支出/收入（不含转账本金与平账）
    if (tx.type === 'expense' && tx.reimbursableStatus === 'none') {
      const refunded = getRefundedAmountForExpense(snapshot, tx.id);
      group.dayExpense += Math.max(0, tx.amount - refunded);
    } else if (tx.type === 'income') {
      group.dayIncome += tx.amount;
    } else if (tx.type === 'transfer' && tx.feeAmount > 0) {
      group.dayExpense += tx.feeAmount;
    }
  }

  return Array.from(groupsMap.values()).sort((a, b) => (a.dateKey < b.dateKey ? 1 : -1));
}

export function validateAndNormalizeBackup(rawJson: string): LedgerSnapshot {
  let parsed: any;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('备份文件不是有效的 JSON 格式');
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !Array.isArray(parsed.accounts) ||
    !Array.isArray(parsed.categories) ||
    !Array.isArray(parsed.transactions)
  ) {
    throw new Error('备份文件缺少必要的账本字段（accounts / categories / transactions）');
  }

  const ledgers =
    Array.isArray(parsed.ledgers) && parsed.ledgers.length > 0
      ? parsed.ledgers
      : buildDefaultLedgers();
  // 已登录认领过的备份里默认账本 id 为 ledger_{userId}_default，缺失 ledgerId 的旧流水应归到备份自身的默认账本
  const fallbackLedgerId =
    ledgers.find((l: LedgerBook) => l.isDefault)?.id ?? ledgers[0]?.id ?? DEFAULT_LEDGER_ID;

  const snapshot: LedgerSnapshot = {
    version: Number(parsed.version) || 3,
    exportedAt: Number(parsed.exportedAt) || Date.now(),
    lastUsedAccountId: parsed.lastUsedAccountId ?? parsed.accounts[0]?.id ?? null,
    activeLedgerId: parsed.activeLedgerId ?? fallbackLedgerId,
    ledgers,
    budgets: Array.isArray(parsed.budgets) ? parsed.budgets : [],
    recurringRules: Array.isArray(parsed.recurringRules) ? parsed.recurringRules : [],
    accounts: parsed.accounts,
    categories: parsed.categories,
    tags: Array.isArray(parsed.tags) ? parsed.tags : [],
    merchants: Array.isArray(parsed.merchants) ? parsed.merchants : [],
    transactions: parsed.transactions.map((t: Transaction) => ({
      ...t,
      ledgerId: t.ledgerId || fallbackLedgerId,
      merchant: t.merchant ?? '',
    })),
    reimbursementItems: Array.isArray(parsed.reimbursementItems) ? parsed.reimbursementItems : [],
    ledgerMembers: Array.isArray(parsed.ledgerMembers) ? parsed.ledgerMembers : undefined,
    tombstones:
      parsed.tombstones && typeof parsed.tombstones === 'object' ? parsed.tombstones : {},
    accountTypes: Array.isArray(parsed.accountTypes) ? parsed.accountTypes : undefined,
    transferCategoriesSeeded: Boolean(parsed.transferCategoriesSeeded),
    expenseCategoriesV2Synced: Boolean(parsed.expenseCategoriesV2Synced),
    merchantCategoryMap:
      parsed.merchantCategoryMap && typeof parsed.merchantCategoryMap === 'object'
        ? parsed.merchantCategoryMap
        : {},
    cloudOcrConfig:
      parsed.cloudOcrConfig && typeof parsed.cloudOcrConfig === 'object'
        ? parsed.cloudOcrConfig
        : undefined,
  };

  return {
    ...snapshot,
    accounts: recalculateAccounts(snapshot.accounts, snapshot.transactions),
  };
}
