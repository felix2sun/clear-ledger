/**
 * LedgerSnapshot ⇄ PostgREST 关系表行 的双向纯函数映射。
 * 行结构严格对应 docs/02_Features/2026Q4-supabase-sync/V2 设计文档 §3.1 的建表脚本；
 * 读取时对远端行做宽松归一化，避免畸形数据导致整次同步失败。
 */
import {
  Account,
  AccountSubType,
  AccountTypeDef,
  BudgetRule,
  Category,
  CategoryType,
  DEFAULT_LEDGER_ID,
  LedgerBook,
  LedgerMember,
  LedgerMemberRole,
  Merchant,
  RecurringFrequency,
  RecurringRule,
  ReimbursementItem,
  ReimbursableStatus,
  Tag,
  TombstoneCollection,
  Transaction,
  TransactionType,
} from '../types/ledger';
import { SyncTableName } from './types';

// ==================== 行类型（snake_case，与云端表列一一对应） ====================

interface BaseRow {
  created_at?: number;
  updated_at: number;
  deleted_at: number | null;
  server_updated_at?: string | null;
}

export interface ProfileRow {
  user_id: string;
  display_name: string;
  email: string;
  updated_at?: string | null;
}

export interface UserSyncMetaRow {
  user_id: string;
  schema_version?: number;
  migrated_from_snapshot_at?: string | null;
  merchant_category_map?: Record<string, string> | null;
  account_types?: AccountTypeDef[] | null;
  transfer_categories_seeded?: boolean;
  expense_categories_v2_synced?: boolean;
  server_updated_at?: string | null;
}

export interface LedgerRow extends BaseRow {
  id: string;
  owner_id: string;
  name: string;
  icon: string;
  color: string;
  is_default: boolean;
  is_archived: boolean;
  is_shared: boolean;
  sort_order: number;
}

export interface LedgerMemberRow {
  ledger_id: string;
  user_id: string;
  role: LedgerMemberRole;
  display_name: string;
  joined_at: number;
  deleted_at: number | null;
  server_updated_at?: string | null;
}

export interface AccountRow extends BaseRow {
  owner_id: string;
  id: string;
  name: string;
  kind: Account['kind'];
  sub_type: AccountSubType;
  initial_balance: number;
  currency: string;
  icon: string;
  color: string;
  include_in_net_worth: boolean;
  is_archived: boolean;
  is_hidden: boolean;
  billing_day: number | null;
  repayment_day: number | null;
  sort_order: number;
}

export interface CategoryRow extends BaseRow {
  owner_id: string;
  id: string;
  parent_id: string | null;
  type: CategoryType;
  name: string;
  icon: string;
  color: string;
  is_system: boolean;
  system_key: Category['systemKey'];
  is_archived: boolean;
  sort_order: number;
}

export interface TagRow extends BaseRow {
  owner_id: string;
  id: string;
  name: string;
  color: string;
  is_archived: boolean;
}

export interface MerchantRow extends BaseRow {
  owner_id: string;
  id: string;
  name: string;
  is_archived: boolean;
}

export interface RecurringRuleRow extends BaseRow {
  owner_id: string;
  id: string;
  name: string;
  ledger_id: string;
  type: RecurringRule['type'];
  amount: number;
  fee_amount: number;
  account_id: string;
  to_account_id: string | null;
  category_id: string | null;
  tag_ids: string[];
  note: string;
  frequency: RecurringFrequency;
  next_run_at: number;
  last_run_at: number | null;
  enabled: boolean;
}

export interface BudgetRow extends BaseRow {
  id: string;
  owner_id: string;
  ledger_id: string;
  primary_category_id: string | null;
  monthly_limit: number;
}

export interface TransactionRow extends BaseRow {
  id: string;
  ledger_id: string;
  owner_id: string;
  created_by: string;
  created_by_name: string;
  type: TransactionType;
  amount: number;
  fee_amount: number;
  account_id: string;
  to_account_id: string | null;
  account_label: string;
  to_account_label: string;
  category_id: string | null;
  category_label: string;
  parent_transaction_id: string | null;
  reimbursable_status: ReimbursableStatus;
  currency: string;
  occurred_at: number;
  merchant: string;
  note: string;
  tag_ids: string[];
  external_ref: string | null;
}

export interface ReimbursementItemRow extends BaseRow {
  settlement_transaction_id: string;
  expense_transaction_id: string;
  ledger_id: string;
  owner_id: string;
  allocated_amount: number;
}

/** 每张表的主键列（on_conflict 用）与分页 tie-breaker 列 */
export const TABLE_KEYS: Record<
  SyncTableName | 'profiles',
  { onConflict: string; tieBreak: string }
> = {
  profiles: { onConflict: 'user_id', tieBreak: 'user_id' },
  ledgers: { onConflict: 'id', tieBreak: 'id' },
  ledger_members: { onConflict: 'ledger_id,user_id', tieBreak: 'user_id' },
  accounts: { onConflict: 'owner_id,id', tieBreak: 'id' },
  categories: { onConflict: 'owner_id,id', tieBreak: 'id' },
  tags: { onConflict: 'owner_id,id', tieBreak: 'id' },
  merchants: { onConflict: 'owner_id,id', tieBreak: 'id' },
  recurring_rules: { onConflict: 'owner_id,id', tieBreak: 'id' },
  budgets: { onConflict: 'id', tieBreak: 'id' },
  transactions: { onConflict: 'id', tieBreak: 'id' },
  reimbursement_items: {
    onConflict: 'settlement_transaction_id,expense_transaction_id',
    tieBreak: 'expense_transaction_id',
  },
  user_sync_meta: { onConflict: 'user_id', tieBreak: 'user_id' },
};

/** Tombstone 集合 ➔ 关系表名 */
export const TOMBSTONE_TABLES: Partial<Record<TombstoneCollection, SyncTableName>> = {
  ledgers: 'ledgers',
  budgets: 'budgets',
  recurringRules: 'recurring_rules',
  accounts: 'accounts',
  categories: 'categories',
  tags: 'tags',
  merchants: 'merchants',
  transactions: 'transactions',
  reimbursementItems: 'reimbursement_items',
};

// ==================== 宽松取值 ====================

/** 行里的 owner_id 必须是真实 userId（外键 auth.users）：未认领的 'local' / 空值用当前用户兜底 */
function resolveOwnerId(ownerId: string | null | undefined, fallbackOwnerId: string): string {
  return !ownerId || ownerId === 'local' ? fallbackOwnerId : ownerId;
}

const num = (v: unknown, fallback = 0): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const str = (v: unknown, fallback = ''): string =>
  typeof v === 'string' ? v : v === null || v === undefined ? fallback : String(v);
const nullableStr = (v: unknown): string | null =>
  v === null || v === undefined || v === '' ? null : String(v);
const nullableNum = (v: unknown): number | null =>
  v === null || v === undefined ? null : num(v, 0);
const bool = (v: unknown, fallback = false): boolean => {
  if (typeof v === 'boolean') return v;
  if (v === null || v === undefined) return fallback;
  return v === 't' || v === 'true' || Number(v) === 1;
};
const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

// ==================== LedgerBook ====================

export function ledgerToRow(ledger: LedgerBook, fallbackOwnerId: string): LedgerRow {
  return {
    id: ledger.id,
    owner_id: resolveOwnerId(ledger.ownerId, fallbackOwnerId),
    name: ledger.name,
    icon: ledger.icon,
    color: ledger.color,
    is_default: Boolean(ledger.isDefault),
    is_archived: Boolean(ledger.isArchived),
    is_shared: Boolean(ledger.isShared),
    sort_order: ledger.sortOrder,
    created_at: ledger.createdAt,
    updated_at: ledger.updatedAt,
    deleted_at: null,
  };
}

export function rowToLedger(row: Partial<LedgerRow>): LedgerBook {
  return {
    id: str(row.id),
    name: str(row.name),
    icon: str(row.icon, '📒'),
    color: str(row.color, '#18181B'),
    isDefault: bool(row.is_default),
    isArchived: bool(row.is_archived),
    sortOrder: num(row.sort_order),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
    ownerId: str(row.owner_id) || undefined,
    isShared: bool(row.is_shared),
  };
}

// ==================== LedgerMember ====================

export function memberToRow(member: LedgerMember): LedgerMemberRow {
  return {
    ledger_id: member.ledgerId,
    user_id: member.userId,
    role: member.role,
    display_name: member.displayName,
    joined_at: member.joinedAt,
    deleted_at: null,
  };
}

export function rowToMember(row: Partial<LedgerMemberRow>): LedgerMember {
  const role = row.role;
  return {
    ledgerId: str(row.ledger_id),
    userId: str(row.user_id),
    role: role === 'owner' || role === 'editor' || role === 'viewer' ? role : 'viewer',
    displayName: str(row.display_name),
    joinedAt: num(row.joined_at),
  };
}

// ==================== Account ====================

export function accountToRow(account: Account, fallbackOwnerId: string): AccountRow {
  return {
    owner_id: resolveOwnerId(account.ownerId, fallbackOwnerId),
    id: account.id,
    name: account.name,
    kind: account.kind,
    sub_type: account.subType,
    initial_balance: account.initialBalance,
    currency: account.currency || 'CNY',
    icon: account.icon,
    color: account.color,
    include_in_net_worth: account.includeInNetWorth !== false,
    is_archived: Boolean(account.isArchived),
    is_hidden: Boolean(account.isHidden),
    billing_day: account.billingDay ?? null,
    repayment_day: account.repaymentDay ?? null,
    sort_order: account.sortOrder,
    created_at: account.createdAt,
    updated_at: account.updatedAt,
    deleted_at: null,
  };
}

export function rowToAccount(row: Partial<AccountRow>): Account {
  const initialBalance = num(row.initial_balance);
  return {
    id: str(row.id),
    name: str(row.name),
    kind: row.kind === 'liability' ? 'liability' : 'asset',
    subType: (str(row.sub_type, 'other') as AccountSubType) || 'other',
    initialBalance,
    currentBalance: initialBalance,
    currency: str(row.currency, 'CNY'),
    icon: str(row.icon, '💳'),
    color: str(row.color, '#2563EB'),
    includeInNetWorth: bool(row.include_in_net_worth, true),
    isArchived: bool(row.is_archived),
    isHidden: bool(row.is_hidden),
    billingDay: nullableNum(row.billing_day),
    repaymentDay: nullableNum(row.repayment_day),
    sortOrder: num(row.sort_order),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
    ownerId: str(row.owner_id) || undefined,
  };
}

// ==================== Category ====================

export function categoryToRow(category: Category, fallbackOwnerId: string): CategoryRow {
  return {
    owner_id: resolveOwnerId(category.ownerId, fallbackOwnerId),
    id: category.id,
    parent_id: category.parentId ?? null,
    type: category.type,
    name: category.name,
    icon: category.icon,
    color: category.color,
    is_system: Boolean(category.isSystem),
    system_key: category.systemKey ?? null,
    is_archived: Boolean(category.isArchived),
    sort_order: category.sortOrder,
    created_at: category.createdAt,
    updated_at: category.updatedAt,
    deleted_at: null,
  };
}

export function rowToCategory(row: Partial<CategoryRow>): Category {
  const type = row.type;
  return {
    id: str(row.id),
    parentId: nullableStr(row.parent_id),
    type: type === 'expense' || type === 'income' || type === 'transfer' ? type : 'expense',
    name: str(row.name),
    icon: str(row.icon, '📝'),
    color: str(row.color, '#64748B'),
    isSystem: bool(row.is_system),
    systemKey: nullableStr(row.system_key) as Category['systemKey'],
    isArchived: bool(row.is_archived),
    sortOrder: num(row.sort_order),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
    ownerId: str(row.owner_id) || undefined,
  };
}

// ==================== Tag / Merchant ====================

export function tagToRow(tag: Tag, fallbackOwnerId: string): TagRow {
  return {
    owner_id: resolveOwnerId(tag.ownerId, fallbackOwnerId),
    id: tag.id,
    name: tag.name,
    color: tag.color,
    is_archived: Boolean(tag.isArchived),
    created_at: tag.createdAt,
    updated_at: tag.updatedAt,
    deleted_at: null,
  };
}

export function rowToTag(row: Partial<TagRow>): Tag {
  return {
    id: str(row.id),
    name: str(row.name),
    color: str(row.color, '#2563EB'),
    isArchived: bool(row.is_archived),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
    ownerId: str(row.owner_id) || undefined,
  };
}

export function merchantToRow(merchant: Merchant, fallbackOwnerId: string): MerchantRow {
  return {
    owner_id: resolveOwnerId(merchant.ownerId, fallbackOwnerId),
    id: merchant.id,
    name: merchant.name,
    is_archived: Boolean(merchant.isArchived),
    created_at: merchant.createdAt,
    updated_at: merchant.updatedAt,
    deleted_at: null,
  };
}

export function rowToMerchant(row: Partial<MerchantRow>): Merchant {
  return {
    id: str(row.id),
    name: str(row.name),
    isArchived: bool(row.is_archived),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
    ownerId: str(row.owner_id) || undefined,
  };
}

// ==================== RecurringRule ====================

export function recurringRuleToRow(rule: RecurringRule, fallbackOwnerId: string): RecurringRuleRow {
  return {
    owner_id: resolveOwnerId(rule.ownerId, fallbackOwnerId),
    id: rule.id,
    name: rule.name,
    ledger_id: rule.ledgerId,
    type: rule.type,
    amount: rule.amount,
    fee_amount: rule.feeAmount,
    account_id: rule.accountId,
    to_account_id: rule.toAccountId ?? null,
    category_id: rule.categoryId ?? null,
    tag_ids: rule.tagIds ?? [],
    note: rule.note ?? '',
    frequency: rule.frequency,
    next_run_at: rule.nextRunAt,
    last_run_at: rule.lastRunAt ?? null,
    enabled: Boolean(rule.enabled),
    created_at: rule.createdAt,
    updated_at: rule.updatedAt,
    deleted_at: null,
  };
}

export function rowToRecurringRule(row: Partial<RecurringRuleRow>): RecurringRule {
  const frequency = row.frequency;
  return {
    id: str(row.id),
    name: str(row.name),
    ledgerId: str(row.ledger_id, DEFAULT_LEDGER_ID),
    type: row.type === 'income' || row.type === 'transfer' ? row.type : 'expense',
    amount: num(row.amount),
    feeAmount: num(row.fee_amount),
    accountId: str(row.account_id),
    toAccountId: nullableStr(row.to_account_id),
    categoryId: nullableStr(row.category_id),
    tagIds: strList(row.tag_ids),
    note: str(row.note),
    frequency:
      frequency === 'daily' || frequency === 'weekly' || frequency === 'yearly' ? frequency : 'monthly',
    nextRunAt: num(row.next_run_at),
    lastRunAt: nullableNum(row.last_run_at),
    enabled: bool(row.enabled, true),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
    ownerId: str(row.owner_id) || undefined,
  };
}

// ==================== BudgetRule ====================

export function budgetToRow(budget: BudgetRule, fallbackOwnerId: string): BudgetRow {
  return {
    id: budget.id,
    owner_id: resolveOwnerId(budget.ownerId, fallbackOwnerId),
    ledger_id: budget.ledgerId,
    primary_category_id: budget.primaryCategoryId,
    monthly_limit: budget.monthlyLimit,
    updated_at: budget.updatedAt,
    deleted_at: null,
  };
}

export function rowToBudget(row: Partial<BudgetRow>): BudgetRule {
  return {
    id: str(row.id),
    ledgerId: str(row.ledger_id, DEFAULT_LEDGER_ID),
    primaryCategoryId: nullableStr(row.primary_category_id),
    monthlyLimit: num(row.monthly_limit),
    updatedAt: num(row.updated_at),
    ownerId: str(row.owner_id) || undefined,
  };
}

// ==================== Transaction ====================

export interface TransactionRowContext {
  /** 未认领（ownerId 为 local / 空）的流水归属人 */
  userId: string;
  /** 本地存在的账本 id；流水所属账本不在其中时回退到 defaultLedgerId 以满足外键 */
  ledgerIds: Set<string>;
  defaultLedgerId: string;
}

export function transactionToRow(tx: Transaction, ctx: TransactionRowContext): TransactionRow {
  const ownerId = normalizeRemoteId(tx.ownerId) ?? ctx.userId;
  const ledgerId = ctx.ledgerIds.has(tx.ledgerId ?? '') ? tx.ledgerId! : ctx.defaultLedgerId;
  return {
    id: tx.id,
    ledger_id: ledgerId,
    owner_id: ownerId,
    created_by: normalizeRemoteId(tx.createdBy) ?? ownerId,
    created_by_name: tx.createdByName ?? '',
    type: tx.type,
    amount: tx.amount,
    fee_amount: tx.feeAmount ?? 0,
    account_id: tx.accountId,
    to_account_id: tx.toAccountId ?? null,
    account_label: tx.accountLabel ?? '',
    to_account_label: tx.toAccountLabel ?? '',
    category_id: tx.categoryId ?? null,
    category_label: tx.categoryLabel ?? '',
    parent_transaction_id: tx.parentTransactionId ?? null,
    reimbursable_status: tx.reimbursableStatus ?? 'none',
    currency: tx.currency || 'CNY',
    occurred_at: tx.occurredAt,
    merchant: tx.merchant ?? '',
    note: tx.note ?? '',
    tag_ids: tx.tagIds ?? [],
    external_ref: tx.externalRef ?? null,
    created_at: tx.createdAt,
    updated_at: tx.updatedAt,
    deleted_at: null,
  };
}

export function rowToTransaction(row: Partial<TransactionRow>): Transaction {
  return {
    id: str(row.id),
    ledgerId: str(row.ledger_id) || DEFAULT_LEDGER_ID,
    type: str(row.type, 'expense') as TransactionType,
    amount: num(row.amount),
    feeAmount: num(row.fee_amount),
    accountId: str(row.account_id),
    toAccountId: nullableStr(row.to_account_id),
    categoryId: nullableStr(row.category_id),
    parentTransactionId: nullableStr(row.parent_transaction_id),
    reimbursableStatus:
      row.reimbursable_status === 'pending' || row.reimbursable_status === 'settled'
        ? row.reimbursable_status
        : 'none',
    currency: str(row.currency, 'CNY'),
    occurredAt: num(row.occurred_at),
    merchant: str(row.merchant),
    note: str(row.note),
    tagIds: strList(row.tag_ids),
    externalRef: nullableStr(row.external_ref),
    ownerId: str(row.owner_id) || undefined,
    createdBy: str(row.created_by) || undefined,
    createdByName: str(row.created_by_name),
    accountLabel: str(row.account_label),
    toAccountLabel: str(row.to_account_label),
    categoryLabel: str(row.category_label),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
  };
}

/** 'local' / 空视为未认领，返回 null 以便上层用当前用户兜底 */
function normalizeRemoteId(id: string | null | undefined): string | null {
  return !id || id === 'local' ? null : id;
}


// ==================== ReimbursementItem ====================

export function reimbursementItemToRow(
  item: ReimbursementItem,
  ctx: { ledgerId: string; ownerId: string; updatedAt: number }
): ReimbursementItemRow {
  return {
    settlement_transaction_id: item.settlementTransactionId,
    expense_transaction_id: item.expenseTransactionId,
    ledger_id: item.ledgerId || ctx.ledgerId,
    owner_id: normalizeRemoteId(item.ownerId) ?? ctx.ownerId,
    allocated_amount: item.allocatedAmount,
    updated_at: item.updatedAt ?? ctx.updatedAt,
    deleted_at: null,
  };
}

export function rowToReimbursementItem(row: Partial<ReimbursementItemRow>): ReimbursementItem {
  return {
    settlementTransactionId: str(row.settlement_transaction_id),
    expenseTransactionId: str(row.expense_transaction_id),
    allocatedAmount: num(row.allocated_amount),
    ledgerId: str(row.ledger_id) || undefined,
    ownerId: str(row.owner_id) || undefined,
    updatedAt: num(row.updated_at),
  };
}

// ==================== 软删除过滤条件 ====================

/** 批量软删除的过滤条件：按主键 in.(...) */
export function idsFilter(column: string, ids: string[]): Record<string, string> {
  return { [column]: `in.(${ids.map((id) => `"${id.replace(/"/g, '')}"`).join(',')})` };
}

/** 报销明细 tombstone 键（`核销单:垫付单`）➔ PostgREST 复合主键 or=(and(...),...) 过滤 */
export function reimbursementTombstoneFilter(keys: string[]): Record<string, string> {
  const pairs = keys.map((key) => {
    const idx = key.indexOf(':');
    const settlement = key.slice(0, idx).replace(/"/g, '');
    const expense = key.slice(idx + 1).replace(/"/g, '');
    return `and(settlement_transaction_id.eq."${settlement}",expense_transaction_id.eq."${expense}")`;
  });
  return { or: `(${pairs.join(',')})` };
}

/** 个人私有表软删除时必须带上 owner_id 过滤（复合主键 + RLS） */
export function ownedIdsFilter(userId: string, ids: string[]): Record<string, string> {
  return { owner_id: `eq.${userId}`, ...idsFilter('id', ids) };
}
