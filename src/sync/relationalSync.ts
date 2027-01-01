/**
 * V2 关系表增量同步引擎：Phase 1（user_snapshots 整包）➔ Phase 2（关系表增量）一次性迁移、
 * 分页 Pull、LWW Merge、按外键顺序分批 Upsert Push。
 *
 * 纯 fetch + Publishable Key，不引入任何原生依赖；合并与推送计划均为纯函数，便于单测。
 */
import { buildDefaultSeedData } from '../constants/seed';
import { claimLocalSnapshotForUser } from '../engine/claimEngine';
import { canEditLedger, getLedgerAccess } from '../engine/ledgerAccess';
import { normalizeOwnerId, recalculateAccounts } from '../engine/ledgerEngine';
import { mergeSnapshots, SyncableLedgerPayload } from '../engine/syncEngine';
import { buildDefaultTransferCategories, ensureV3Collections } from '../engine/v3Engine';
import {
  Account,
  AccountTypeDef,
  BudgetRule,
  Category,
  DEFAULT_LEDGER_ID,
  LedgerBook,
  LedgerMember,
  LedgerSnapshot,
  Merchant,
  RecurringRule,
  SyncTombstones,
  Tag,
  Transaction,
} from '../types/ledger';
import {
  AccountRow,
  accountToRow,
  BudgetRow,
  budgetToRow,
  CategoryRow,
  categoryToRow,
  idsFilter,
  LedgerMemberRow,
  LedgerRow,
  ledgerToRow,
  memberToRow,
  MerchantRow,
  merchantToRow,
  ownedIdsFilter,
  ReimbursementItemRow,
  reimbursementItemToRow,
  reimbursementTombstoneFilter,
  RecurringRuleRow,
  recurringRuleToRow,
  rowToAccount,
  rowToBudget,
  rowToCategory,
  rowToLedger,
  rowToMember,
  rowToMerchant,
  rowToReimbursementItem,
  rowToRecurringRule,
  rowToTag,
  rowToTransaction,
  TABLE_KEYS,
  TagRow,
  tagToRow,
  TransactionRow,
  transactionToRow,
  UserSyncMetaRow,
} from './rowMappers';
import { SupabaseSyncError } from './supabaseSync';
import { RemoteSnapshotRecord, SyncState, SyncStats, SyncTableName } from './types';

/** 每页拉取行数（PostgREST limit） */
export const PULL_PAGE_SIZE = 500;
/** 每批 Upsert 行数 */
export const PUSH_BATCH_SIZE = 200;
/** 每批软删除 PATCH 的主键数 */
export const DELETE_BATCH_SIZE = 200;

/** 增量同步用到的 PostgREST 能力（由 store 包装 token 刷新；单测用 mock fetch 实现） */
export interface RelationalRest {
  select<T = Record<string, unknown>>(path: string, query: Record<string, string>): Promise<T[]>;
  upsert(table: string, onConflict: string, rows: unknown[]): Promise<void>;
  patch(table: string, query: Record<string, string>, body: Record<string, unknown>): Promise<void>;
}

/** 本次从云端拉取到的全部行 */
export interface PulledRows {
  ledgers: LedgerRow[];
  members: LedgerMemberRow[];
  accounts: AccountRow[];
  categories: CategoryRow[];
  tags: TagRow[];
  merchants: MerchantRow[];
  recurringRules: RecurringRuleRow[];
  budgets: BudgetRow[];
  transactions: TransactionRow[];
  reimbursementItems: ReimbursementItemRow[];
  meta: UserSyncMetaRow | null;
}

export interface MergeOptions {
  userId: string;
  /** 本机从未推送过（首次同步 / 切换账号后）：与云端同 id 冲突时，未被用户修改过的种子数据让位给云端版本 */
  preferRemoteForPristineSeeds: boolean;
  /** 上次与云端达成一致的 user_sync_meta 摘要 */
  lastSyncedMetaHash: string | null;
}

// ==================== 稳定序列化与摘要 ====================

/** key 排序后的 JSON，用于内容比较 */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .filter((k) => record[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(record[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/** djb2 字符串摘要（仅用于判断「自上次同步以来是否变化」，不用于安全用途） */
export function hashString(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(36);
}

// ==================== 种子数据「未被用户修改」判定 ====================

type SeedCollection = 'ledgers' | 'accounts' | 'categories' | 'tags';

/** 去掉时间戳 / 归属人 / 余额等易变字段后比较内容 */
function stripVolatile(entity: Record<string, unknown>): Record<string, unknown> {
  const { createdAt, updatedAt, ownerId, currentBalance, ...rest } = entity;
  return rest;
}

let pristineSeeds: Map<SeedCollection, Map<string, string>> | null = null;

function fingerprint(entity: Record<string, unknown>): string {
  return stableStringify(stripVolatile(entity));
}

/** 内置种子实体（忽略时间戳 / 归属人 / 余额）的内容指纹 */
function getPristineSeeds(): Map<SeedCollection, Map<string, string>> {
  if (pristineSeeds) return pristineSeeds;
  const seeds = buildDefaultSeedData(0);
  const build = (items: { id: string }[]) =>
    new Map(items.map((item) => [item.id, fingerprint(item as unknown as Record<string, unknown>)]));
  pristineSeeds = new Map([
    ['ledgers', build(seeds.ledgers)],
    ['accounts', build(seeds.accounts)],
    ['categories', build([...seeds.categories, ...buildDefaultTransferCategories(0)])],
    ['tags', build(seeds.tags)],
  ]);
  return pristineSeeds;
}

/** 实体内容与内置种子完全一致（用户从未修改过） */
export function isPristineSeedEntity(collection: SeedCollection, entity: { id: string }): boolean {
  const expected = getPristineSeeds().get(collection)?.get(entity.id);
  return expected !== undefined && expected === fingerprint(entity as unknown as Record<string, unknown>);
}

// ==================== 集合 LWW 合并 ====================

interface Timestamped {
  id: string;
  updatedAt: number;
}

interface CollectionMerge<T> {
  items: T[];
  tombstones: Record<string, number>;
  changed: boolean;
}

function mergeCollection<T extends Timestamped>(
  seedCollection: SeedCollection | null,
  localItems: readonly T[],
  remoteItems: readonly T[],
  remoteRows: readonly { id: string; deleted_at: number | null }[],
  localTombstones: Record<string, number> | undefined,
  options: MergeOptions
): CollectionMerge<T> {
  const tombstones: Record<string, number> = { ...(localTombstones ?? {}) };
  let changed = false;
  for (const row of remoteRows) {
    if (row.deleted_at !== null && !(tombstones[row.id]! >= row.deleted_at)) {
      tombstones[row.id] = row.deleted_at;
      changed = true;
    }
  }

  const byId = new Map<string, T>();
  const order: string[] = [];
  for (const item of localItems) {
    byId.set(item.id, item);
    order.push(item.id);
  }

  for (const remote of remoteItems) {
    const existing = byId.get(remote.id);
    // 远端版本不早于本地删除时间戳时已在上一步被 tombstone 覆盖；本地已删除且远端更旧 ➔ 不复活
    const localDeletedAt = tombstones[remote.id];
    if (!existing) {
      if (localDeletedAt !== undefined && localDeletedAt >= remote.updatedAt) continue;
      byId.set(remote.id, remote);
      order.push(remote.id);
      changed = true;
      continue;
    }
    if (localDeletedAt !== undefined && localDeletedAt >= remote.updatedAt) continue;
    const remoteNewer = remote.updatedAt > existing.updatedAt;
    // 首次同步：用户从未修改过的种子数据让位给云端（避免新设备的默认值覆盖其他设备上的改名 / 归档）
    const pristineYields =
      seedCollection !== null &&
      options.preferRemoteForPristineSeeds &&
      isPristineSeedEntity(seedCollection, existing as unknown as { id: string }) &&
      stableStringify(remote) !== stableStringify(existing);
    if (remoteNewer || pristineYields) {
      byId.set(remote.id, remote);
      changed = true;
    }
  }

  const items = order
    .map((id) => byId.get(id)!)
    .filter((item) => !(tombstones[item.id] !== undefined && tombstones[item.id] >= item.updatedAt));
  return { items, tombstones, changed };
}

/** 仅保留未被软删除的行 */
function liveRows<R extends { deleted_at: number | null }>(rows: readonly R[]): R[] {
  return rows.filter((r) => r.deleted_at == null);
}

const reimbKey = (i: { settlementTransactionId: string; expenseTransactionId: string }) =>
  `${i.settlementTransactionId}:${i.expenseTransactionId}`;
const reimbRowKey = (r: { settlement_transaction_id: string; expense_transaction_id: string }) =>
  `${r.settlement_transaction_id}:${r.expense_transaction_id}`;


/** 过滤越权行：私有表仅本人；共享表仅本人拥有 / 已加入的账本 */
function scopePulledRows(pulled: PulledRows, local: LedgerSnapshot, userId: string): PulledRows {
  const mine = (row: { owner_id?: string }) => row.owner_id === userId;
  const scope = new Set<string>();
  for (const l of local.ledgers ?? []) {
    if (normalizeOwnerId(l.ownerId) === null || l.ownerId === userId) scope.add(l.id);
  }
  for (const l of pulled.ledgers) {
    if (l.owner_id === userId) scope.add(l.id);
  }
  for (const m of pulled.members) {
    if (m.user_id === userId && m.deleted_at == null) scope.add(m.ledger_id);
  }
  const inScope = (row: { ledger_id: string }) => scope.has(row.ledger_id);
  return {
    ledgers: pulled.ledgers.filter((l) => scope.has(l.id)),
    members: pulled.members.filter((m) => scope.has(m.ledger_id)),
    accounts: pulled.accounts.filter(mine),
    categories: pulled.categories.filter(mine),
    tags: pulled.tags.filter(mine),
    merchants: pulled.merchants.filter(mine),
    recurringRules: pulled.recurringRules.filter(mine),
    budgets: pulled.budgets.filter(inScope),
    transactions: pulled.transactions.filter(inScope),
    reimbursementItems: pulled.reimbursementItems.filter(inScope),
    meta: pulled.meta,
  };
}

/** 本次拉取的所有行 ➔ 合并进本地快照（纯函数） */
export function mergeRelationalPull(
  local: LedgerSnapshot,
  pulledRaw: PulledRows,
  options: MergeOptions
): LedgerSnapshot {
  // 纵深防御：云端 RLS 已按归属过滤，这里再兜底一次，只接受
  // - 个人私有表中 owner_id 为本人的行；
  // - 本人拥有或已加入的账本范围内的共享行（防止越权 / 串号数据污染本地）。
  const pulled = scopePulledRows(pulledRaw, local, options.userId);
  const nothingPulled =
    !pulled.meta &&
    pulled.ledgers.length === 0 &&
    pulled.members.length === 0 &&
    pulled.accounts.length === 0 &&
    pulled.categories.length === 0 &&
    pulled.tags.length === 0 &&
    pulled.merchants.length === 0 &&
    pulled.recurringRules.length === 0 &&
    pulled.budgets.length === 0 &&
    pulled.transactions.length === 0 &&
    pulled.reimbursementItems.length === 0;
  if (nothingPulled) return local;

  let tombstones: SyncTombstones = { ...(local.tombstones ?? {}) };
  let changed = false;
  const apply = <T extends Timestamped>(result: CollectionMerge<T>, collection: keyof SyncTombstones) => {
    tombstones = { ...tombstones, [collection]: result.tombstones };
    changed = changed || result.changed;
    return result.items;
  };

  const ledgers0 = apply(
    mergeCollection<LedgerBook>('ledgers', local.ledgers ?? [], liveRows(pulled.ledgers).map(rowToLedger), pulled.ledgers, tombstones.ledgers, options),
    'ledgers'
  );
  const accounts = apply(
    mergeCollection<Account>('accounts', local.accounts, liveRows(pulled.accounts).map(rowToAccount), pulled.accounts, tombstones.accounts, options),
    'accounts'
  );
  const categories = apply(
    mergeCollection<Category>('categories', local.categories, liveRows(pulled.categories).map(rowToCategory), pulled.categories, tombstones.categories, options),
    'categories'
  );
  const tags = apply(
    mergeCollection<Tag>('tags', local.tags, liveRows(pulled.tags).map(rowToTag), pulled.tags, tombstones.tags, options),
    'tags'
  );
  const merchants = apply(
    mergeCollection<Merchant>(null, local.merchants ?? [], liveRows(pulled.merchants).map(rowToMerchant), pulled.merchants, tombstones.merchants, options),
    'merchants'
  );
  const recurringRules0 = apply(
    mergeCollection<RecurringRule>(null, local.recurringRules ?? [], liveRows(pulled.recurringRules).map(rowToRecurringRule), pulled.recurringRules, tombstones.recurringRules, options),
    'recurringRules'
  );
  const budgets0 = apply(
    mergeCollection<BudgetRule>(null, local.budgets ?? [], liveRows(pulled.budgets).map(rowToBudget), pulled.budgets, tombstones.budgets, options),
    'budgets'
  );
  const transactions0 = apply(
    mergeCollection<Transaction>(null, local.transactions, liveRows(pulled.transactions).map(rowToTransaction), pulled.transactions, tombstones.transactions, options),
    'transactions'
  );

  // 报销明细：按「核销单:垫付单」键 LWW；核销单已被删除的明细一并剔除
  const reimbTombstones: Record<string, number> = { ...(tombstones.reimbursementItems ?? {}) };
  for (const row of pulled.reimbursementItems) {
    const key = reimbRowKey(row);
    if (row.deleted_at != null && !(reimbTombstones[key]! >= row.deleted_at)) {
      reimbTombstones[key] = row.deleted_at;
      changed = true;
    }
  }
  const reimbByKey = new Map(local.reimbursementItems.map((i) => [reimbKey(i), i]));
  for (const row of pulled.reimbursementItems) {
    if (row.deleted_at != null) continue;
    const key = reimbRowKey(row);
    const existing = reimbByKey.get(key);
    const remote = rowToReimbursementItem(row);
    if (!existing || (remote.updatedAt ?? 0) > (existing.updatedAt ?? 0)) {
      reimbByKey.set(key, remote);
      changed = true;
    }
  }
  const txTombstones = tombstones.transactions ?? {};
  const reimbursementItems0 = Array.from(reimbByKey.values()).filter((item) => {
    const deletedAt = reimbTombstones[reimbKey(item)];
    if (deletedAt !== undefined && deletedAt >= (item.updatedAt ?? 0)) return false;
    return txTombstones[item.settlementTransactionId] === undefined;
  });
  tombstones = { ...tombstones, reimbursementItems: reimbTombstones };

  // 成员：以云端为准（本机不直接编辑成员），并据此推导账本的 isShared / myRole
  const liveMembers = liveRows(pulled.members).map(rowToMember);
  const ledgerMembers0: LedgerMember[] = liveMembers.length > 0 ? liveMembers : local.ledgerMembers ?? [];
  if (stableStringify(liveMembers) !== stableStringify(local.ledgerMembers ?? [])) changed = true;
  let ledgers = ledgers0.map((ledger) => {
    const members = ledgerMembers0.filter((m) => m.ledgerId === ledger.id);
    const mine = members.find((m) => m.userId === options.userId);
    const myRole =
      normalizeOwnerId(ledger.ownerId) === null || ledger.ownerId === options.userId
        ? ('owner' as const)
        : mine?.role;
    const isShared = Boolean(ledger.isShared) || members.length > 1;
    if (ledger.myRole === myRole && Boolean(ledger.isShared) === isShared) return ledger;
    return { ...ledger, isShared, myRole };
  });

  // 我已被移出 / 已退出的共享账本：本地移除该账本及其数据（不写 tombstone，避免把共享数据推成删除）
  const removedLedgerIds = new Set(
    ledgers
      .filter((ledger) => {
        if (normalizeOwnerId(ledger.ownerId) === null || ledger.ownerId === options.userId) return false;
        const mine = pulled.members.find((m) => m.ledger_id === ledger.id && m.user_id === options.userId);
        return mine !== undefined && mine.deleted_at != null;
      })
      .map((l) => l.id)
  );
  let activeLedgerId = local.activeLedgerId;
  let ledgerMembers = ledgerMembers0;
  let transactions = transactions0;
  let budgets = budgets0;
  let recurringRules = recurringRules0;
  let reimbursementItems = reimbursementItems0;
  if (removedLedgerIds.size > 0) {
    changed = true;
    ledgers = ledgers.filter((l) => !removedLedgerIds.has(l.id));
    ledgerMembers = ledgerMembers.filter((m) => !removedLedgerIds.has(m.ledgerId));
    transactions = transactions.filter((tx) => !removedLedgerIds.has(tx.ledgerId ?? DEFAULT_LEDGER_ID));
    budgets = budgets.filter((b) => !removedLedgerIds.has(b.ledgerId));
    recurringRules = recurringRules.filter((r) => !removedLedgerIds.has(r.ledgerId));
    reimbursementItems = reimbursementItems.filter(
      (i) => !(i.ledgerId && removedLedgerIds.has(i.ledgerId))
    );
    if (activeLedgerId && removedLedgerIds.has(activeLedgerId)) {
      activeLedgerId =
        ledgers.find((l) => !l.isArchived && l.isDefault)?.id ?? ledgers[0]?.id ?? DEFAULT_LEDGER_ID;
    }
  }

  // user_sync_meta：account_types / merchantCategoryMap / 种子标记（整行字段，用摘要判断哪一端变过）
  const meta = mergeSyncMeta(local, pulled.meta, options.lastSyncedMetaHash);
  changed = changed || meta.changed;

  if (!changed) {
    return tombstones === local.tombstones ? local : { ...local, tombstones };
  }

  const merged: LedgerSnapshot = {
    ...local,
    activeLedgerId,
    ledgers,
    budgets,
    recurringRules,
    accounts,
    categories,
    tags,
    merchants,
    transactions,
    reimbursementItems,
    ledgerMembers: ledgerMembers.length > 0 ? ledgerMembers : undefined,
    tombstones,
    ...meta.patch,
  };
  const normalized = ensureV3Collections(merged);
  return {
    ...normalized,
    accounts: recalculateAccounts(normalized.accounts, normalized.transactions),
  };
}

// ==================== user_sync_meta 合并 ====================

export interface SyncMetaPayload {
  merchant_category_map: Record<string, string>;
  account_types: AccountTypeDef[];
  transfer_categories_seeded: boolean;
  expense_categories_v2_synced: boolean;
}

export function metaPayloadFromSnapshot(snapshot: LedgerSnapshot): SyncMetaPayload {
  return {
    merchant_category_map: { ...(snapshot.merchantCategoryMap ?? {}) },
    account_types: [...(snapshot.accountTypes ?? [])],
    transfer_categories_seeded: Boolean(snapshot.transferCategoriesSeeded),
    expense_categories_v2_synced: Boolean(snapshot.expenseCategoriesV2Synced),
  };
}

function normalizeMetaRow(row: UserSyncMetaRow): SyncMetaPayload {
  const rawMap = row.merchant_category_map;
  const merchantCategoryMap: Record<string, string> = {};
  if (rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap)) {
    for (const [k, v] of Object.entries(rawMap)) {
      if (typeof v === 'string') merchantCategoryMap[k] = v;
    }
  }
  const rawTypes = Array.isArray(row.account_types) ? row.account_types : [];
  const accountTypes = rawTypes
    .filter((t): t is AccountTypeDef => Boolean(t) && typeof t === 'object' && typeof t.id === 'string')
    .map((t) => ({ ...t, sortOrder: Number(t.sortOrder) || 0, updatedAt: Number(t.updatedAt) || 0 }));
  return {
    merchant_category_map: merchantCategoryMap,
    account_types: accountTypes,
    transfer_categories_seeded: Boolean(row.transfer_categories_seeded),
    expense_categories_v2_synced: Boolean(row.expense_categories_v2_synced),
  };
}

/** 账户类型按 sortOrder 排序后参与摘要，避免两端顺序不同被误判为变化 */
function metaHash(payload: SyncMetaPayload): string {
  const sorted = {
    ...payload,
    account_types: [...payload.account_types].sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id)),
  };
  return hashString(stableStringify(sorted));
}

/** 账户类型列表按 id 做 LWW（updatedAt 大者胜），顺序按 sortOrder */
function mergeAccountTypes(local: AccountTypeDef[], remote: AccountTypeDef[]): AccountTypeDef[] {
  const byId = new Map<string, AccountTypeDef>();
  for (const t of local) byId.set(t.id, t);
  for (const t of remote) {
    const existing = byId.get(t.id);
    if (!existing || t.updatedAt > existing.updatedAt) byId.set(t.id, t);
  }
  return Array.from(byId.values()).sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
}

/**
 * user_sync_meta 合并：用「上次达成一致的摘要」判断两端各自是否变化。
 * - 云端无行 ➔ 保留本地（随后推送）；
 * - 从未与云端达成一致 ➔ 采用云端（云端是多端已确立的状态）；
 * - 只有一端变化 ➔ 直接采用变化的一端（删除也能正确传播）；
 * - 两端都变化 ➔ account_types 按 id LWW、merchant_category_map 取并集（同 key 本地优先）、种子标记取或。
 */
export function mergeSyncMeta(
  local: LedgerSnapshot,
  remoteRow: UserSyncMetaRow | null,
  lastSyncedMetaHash: string | null
): { patch: Partial<LedgerSnapshot>; changed: boolean } {
  const localPayload = metaPayloadFromSnapshot(local);
  if (!remoteRow) return { patch: {}, changed: false };
  const remote = normalizeMetaRow(remoteRow);
  const localHash = metaHash(localPayload);
  const remoteHash = metaHash(remote);
  if (remoteHash === localHash) return { patch: {}, changed: false };

  let next: SyncMetaPayload;
  if (lastSyncedMetaHash === null) {
    next = remote;
  } else if (remoteHash === lastSyncedMetaHash) {
    next = localPayload;
  } else if (localHash === lastSyncedMetaHash) {
    next = remote;
  } else {
    next = {
      merchant_category_map: { ...remote.merchant_category_map, ...localPayload.merchant_category_map },
      account_types: mergeAccountTypes(localPayload.account_types, remote.account_types),
      transfer_categories_seeded: localPayload.transfer_categories_seeded || remote.transfer_categories_seeded,
      expense_categories_v2_synced:
        localPayload.expense_categories_v2_synced || remote.expense_categories_v2_synced,
    };
  }
  return {
    patch: {
      merchantCategoryMap: next.merchant_category_map,
      accountTypes: next.account_types,
      transferCategoriesSeeded: next.transfer_categories_seeded,
      expenseCategoriesV2Synced: next.expense_categories_v2_synced,
    },
    changed: true,
  };
}

// ==================== 推送计划（纯函数） ====================

export interface PushPlan {
  /** 按外键顺序排列：ledgers ➔ ledger_members ➔ 个人表 ➔ budgets ➔ transactions ➔ reimbursement_items */
  upserts: { table: string; onConflict: string; rows: object[] }[];
  /** 软删除：按主键 PATCH deleted_at */
  patches: { table: string; query: Record<string, string>; body: Record<string, unknown> }[];
  pushedCount: number;
  deletedCount: number;
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * 生成本次推送计划：仅推送本地变更（updatedAt > lastPushedAt）与新删除（tombstone > lastPushedAt），
 * 且只包含当前用户有权写入的数据（个人表仅推自己的；共享表仅推 canEdit 的账本）。
 * 设备本地配置（cloudOcrConfig / activeLedgerId / lastUsedAccountId）没有对应列，天然不会上传。
 */
export function buildPushPlan(
  snapshot: LedgerSnapshot,
  syncState: SyncState,
  userId: string,
  pulled?: PulledRows
): PushPlan {
  const since = syncState.lastPushedAt ?? -1;
  const upserts: PushPlan['upserts'] = [];
  const patches: PushPlan['patches'] = [];
  const addUpsert = (table: string, rows: object[]) => {
    for (const part of chunk(rows, PUSH_BATCH_SIZE)) {
      upserts.push({ table, onConflict: TABLE_KEYS[table as keyof typeof TABLE_KEYS].onConflict, rows: part });
    }
  };

  // 本次拉取到的云端行（去掉 server_updated_at 后的内容指纹）：这些行是否需要推送，以「本地内容是否与之不同」为准，
  // 而不是比较 updatedAt（跨设备的本地时钟不可比，否则伴侣的流水 / 自己的回声会被误判为脏数据而反复推送）。
  const remoteRows = new Map<string, string>();
  if (pulled) {
    const remember = (table: string, key: string, row: object) => {
      const { server_updated_at: _ts, ...rest } = row as Record<string, unknown>;
      remoteRows.set(`${table}:${key}`, stableStringify(rest));
    };
    for (const r of liveRows(pulled.accounts)) remember('accounts', r.id, r);
    for (const r of liveRows(pulled.categories)) remember('categories', r.id, r);
    for (const r of liveRows(pulled.tags)) remember('tags', r.id, r);
    for (const r of liveRows(pulled.merchants)) remember('merchants', r.id, r);
    for (const r of liveRows(pulled.recurringRules)) remember('recurring_rules', r.id, r);
    for (const r of liveRows(pulled.budgets)) remember('budgets', r.id, r);
    for (const r of liveRows(pulled.transactions)) remember('transactions', r.id, r);
    for (const r of liveRows(pulled.ledgers)) remember('ledgers', r.id, r);
    for (const r of liveRows(pulled.members)) remember('ledger_members', `${r.ledger_id}:${r.user_id}`, r);
    for (const r of liveRows(pulled.reimbursementItems)) {
      remember('reimbursement_items', reimbRowKey(r), r);
    }
  }
  /** 未拉取到的行按 updatedAt 判断；拉取到的行按内容是否与云端不同判断 */
  const needsPush = (table: string, key: string, updatedAt: number, row: object) => {
    const remote = remoteRows.get(`${table}:${key}`);
    return remote === undefined ? updatedAt > since : remote !== stableStringify(row);
  };

  const ledgers = snapshot.ledgers ?? [];
  const ledgerIds = new Set(ledgers.map((l) => l.id));
  const isMine = (ownerId: string | undefined) =>
    normalizeOwnerId(ownerId) === null || ownerId === userId;
  const ownedLedgers = ledgers.filter((l) => isMine(l.ownerId));
  const editableLedgerIds = new Set(
    ledgers.filter((l) => canEditLedger(getLedgerAccess(snapshot, l.id, userId))).map((l) => l.id)
  );
  const defaultLedgerId =
    ledgers.find((l) => l.isDefault)?.id ?? ledgers[0]?.id ?? DEFAULT_LEDGER_ID;

  // 1) 账本（仅自己拥有的）
  addUpsert(
    'ledgers',
    ownedLedgers
      .map((l) => ledgerToRow(l, userId))
      .filter((row) => needsPush('ledgers', row.id, row.updated_at, row))
  );
  // 2) 自己在共享账本中的成员行
  addUpsert(
    'ledger_members',
    (snapshot.ledgerMembers ?? [])
      .filter((m) => m.userId === userId && ownedLedgers.some((l) => l.id === m.ledgerId && l.isShared))
      .map(memberToRow)
      .filter((row) => needsPush('ledger_members', `${row.ledger_id}:${row.user_id}`, row.joined_at, row))
  );
  // 3) 个人私有表
  addUpsert(
    'accounts',
    snapshot.accounts
      .filter((a) => isMine(a.ownerId))
      .map((a) => accountToRow(a, userId))
      .filter((row) => needsPush('accounts', row.id, row.updated_at, row))
  );
  addUpsert(
    'categories',
    snapshot.categories
      .filter((c) => isMine(c.ownerId))
      .map((c) => categoryToRow(c, userId))
      .filter((row) => needsPush('categories', row.id, row.updated_at, row))
  );
  addUpsert(
    'tags',
    snapshot.tags
      .filter((t) => isMine(t.ownerId))
      .map((t) => tagToRow(t, userId))
      .filter((row) => needsPush('tags', row.id, row.updated_at, row))
  );
  addUpsert(
    'merchants',
    (snapshot.merchants ?? [])
      .filter((m) => isMine(m.ownerId))
      .map((m) => merchantToRow(m, userId))
      .filter((row) => needsPush('merchants', row.id, row.updated_at, row))
  );
  addUpsert(
    'recurring_rules',
    (snapshot.recurringRules ?? [])
      .filter((r) => isMine(r.ownerId))
      .map((r) => recurringRuleToRow(r, userId))
      .filter((row) => needsPush('recurring_rules', row.id, row.updated_at, row))
  );
  // 4) 账本维度共享表
  addUpsert(
    'budgets',
    (snapshot.budgets ?? [])
      .filter((b) => editableLedgerIds.has(b.ledgerId))
      .map((b) => budgetToRow(b, userId))
      .filter((row) => needsPush('budgets', row.id, row.updated_at, row))
  );
  addUpsert(
    'transactions',
    snapshot.transactions
      .filter((tx) => editableLedgerIds.has(tx.ledgerId ?? DEFAULT_LEDGER_ID))
      .map((tx) => transactionToRow(tx, { userId, ledgerIds, defaultLedgerId }))
      .filter((row) => needsPush('transactions', row.id, row.updated_at, row))
  );
  const settleById = new Map(snapshot.transactions.map((t) => [t.id, t]));
  addUpsert(
    'reimbursement_items',
    snapshot.reimbursementItems
      .map((item) => {
        const settle = settleById.get(item.settlementTransactionId);
        const ledgerId = item.ledgerId ?? settle?.ledgerId ?? DEFAULT_LEDGER_ID;
        const updatedAt = item.updatedAt ?? settle?.updatedAt ?? 0;
        const row = reimbursementItemToRow(item, {
          ledgerId,
          ownerId: normalizeOwnerId(settle?.ownerId) ?? userId,
          updatedAt,
        });
        return editableLedgerIds.has(ledgerId) &&
          needsPush('reimbursement_items', reimbRowKey(row), updatedAt, row)
          ? row
          : null;
      })
      .filter((row): row is ReimbursementItemRow => row !== null)
  );

  // 5) 软删除：按主键分批 PATCH deleted_at（时间戳取批内最大值）
  const tombstones = snapshot.tombstones ?? {};
  const tombstoneSince = syncState.lastPushedAt ?? 0;
  const pendingTombstones = (bucket: Record<string, number> | undefined) =>
    Object.entries(bucket ?? {}).filter(([, deletedAt]) => deletedAt > tombstoneSince);
  const txIds = new Set(snapshot.transactions.map((t) => t.id));
  const liveReimbKeys = new Set(snapshot.reimbursementItems.map(reimbKey));
  const addDeletes = (
    table: string,
    entries: [string, number][],
    buildQuery: (keys: string[]) => Record<string, string>
  ) => {
    for (const part of chunk(entries, DELETE_BATCH_SIZE)) {
      const deletedAt = Math.max(...part.map(([, d]) => d));
      patches.push({
        table,
        query: buildQuery(part.map(([k]) => k)),
        body: { deleted_at: deletedAt, updated_at: deletedAt },
      });
    }
  };
  addDeletes('ledgers', pendingTombstones(tombstones.ledgers).filter(([id]) => !ledgerIds.has(id)), (keys) => idsFilter('id', keys));
  addDeletes('accounts', pendingTombstones(tombstones.accounts), (keys) => ownedIdsFilter(userId, keys));
  addDeletes('categories', pendingTombstones(tombstones.categories), (keys) => ownedIdsFilter(userId, keys));
  addDeletes('tags', pendingTombstones(tombstones.tags), (keys) => ownedIdsFilter(userId, keys));
  addDeletes('merchants', pendingTombstones(tombstones.merchants), (keys) => ownedIdsFilter(userId, keys));
  addDeletes('recurring_rules', pendingTombstones(tombstones.recurringRules), (keys) => ownedIdsFilter(userId, keys));
  addDeletes('budgets', pendingTombstones(tombstones.budgets), (keys) => idsFilter('id', keys));
  addDeletes('transactions', pendingTombstones(tombstones.transactions).filter(([id]) => !txIds.has(id)), (keys) => idsFilter('id', keys));
  addDeletes(
    'reimbursement_items',
    pendingTombstones(tombstones.reimbursementItems).filter(([key]) => !liveReimbKeys.has(key)),
    (keys) => reimbursementTombstoneFilter(keys)
  );

  return {
    upserts,
    patches,
    pushedCount: upserts.reduce((sum, u) => sum + u.rows.length, 0),
    deletedCount: patches.length,
  };
}

// ==================== 分页拉取 ====================

interface Keyset {
  ts: string;
  key: string;
}

/** PostgREST 查询：首页按游标 server_updated_at > cursor；后续页用 (server_updated_at, tieBreak) 键集翻页，避免同一时间戳的行被跳过 */
function pageQuery(
  filter: Record<string, string> | undefined,
  tieBreak: string,
  cursor: string | null | undefined,
  last: Keyset | null
): Record<string, string> {
  const query: Record<string, string> = {
    ...(filter ?? {}),
    select: '*',
    order: `server_updated_at.asc,${tieBreak}.asc`,
    limit: String(PULL_PAGE_SIZE),
  };
  if (last) {
    query.or = `(server_updated_at.gt."${last.ts}",and(server_updated_at.eq."${last.ts}",${tieBreak}.gt."${last.key}"))`;
  } else if (cursor) {
    query.server_updated_at = `gt.${cursor}`;
  }
  return query;
}

async function pullPaged<R extends { server_updated_at?: string | null }>(
  rest: RelationalRest,
  table: SyncTableName,
  tieBreak: string,
  opts: { cursor?: string | null; filter?: Record<string, string> } = {}
): Promise<{ rows: R[]; cursor: string | null }> {
  const rows: R[] = [];
  let last: Keyset | null = null;
  // 防御性上限：单表单次同步最多 2 万页（1000 万行）
  for (let page = 0; page < 20_000; page += 1) {
    const batch: R[] = await rest.select<R>(table, pageQuery(opts.filter, tieBreak, opts.cursor, last));
    rows.push(...batch);
    if (batch.length < PULL_PAGE_SIZE) break;
    const tail = batch[batch.length - 1];
    const ts = tail.server_updated_at;
    if (!ts) break;
    last = { ts, key: String((tail as unknown as Record<string, unknown>)[tieBreak] ?? '') };
  }
  const tailTs: string | null = rows.length > 0 ? rows[rows.length - 1].server_updated_at ?? null : null;
  return { rows, cursor: tailTs ?? opts.cursor ?? null };
}

function inFilter(column: string, ids: string[]): Record<string, string> {
  return { [column]: `in.(${ids.map((id) => `"${id.replace(/"/g, '')}"`).join(',')})` };
}

function dedupeBy<R>(rows: R[], keyOf: (row: R) => string): R[] {
  const seen = new Set<string>();
  return rows.filter((r) => {
    const key = keyOf(r);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * 按顺序拉取：ledgers ➔ ledger_members ➔ 其余业务表 ➔ user_sync_meta。
 * RLS 已按「我的 / 我参与的账本」过滤，无需额外 owner 条件；
 * 新加入的共享账本额外做一次不带游标的全量拉取，避免游标较新漏掉历史流水。
 */
async function pullAll(
  rest: RelationalRest,
  userId: string,
  local: LedgerSnapshot,
  cursors: Partial<Record<SyncTableName, string>>,
  existingMeta: UserSyncMetaRow | null,
  fetchMetaInParallel = false
): Promise<{ pulled: PulledRows; cursors: Partial<Record<SyncTableName, string>>; meta: UserSyncMetaRow | null }> {
  const nextCursors: Partial<Record<SyncTableName, string>> = { ...cursors };

  const pullSimple = async <R extends { server_updated_at?: string | null }>(
    table: SyncTableName,
    tieBreak = 'id'
  ) => {
    const res = await pullPaged<R>(rest, table, tieBreak, { cursor: cursors[table] });
    if (res.cursor) nextCursors[table] = res.cursor;
    return res.rows;
  };

  // 所有互不依赖的表在同一次 Promise.all 中并行拉取，大幅压减跨境 RTT
  const [
    metaRows,
    ledgersPull,
    myMembersPull,
    accounts,
    categories,
    tags,
    merchants,
    recurringRules,
    budgets,
    transactions,
    reimbursementItems,
  ] = await Promise.all([
    fetchMetaInParallel
      ? rest.select<UserSyncMetaRow>('user_sync_meta', {
          user_id: `eq.${userId}`,
          select: '*',
          limit: '1',
        })
      : Promise.resolve<UserSyncMetaRow[] | null>(null),
    pullPaged<LedgerRow>(rest, 'ledgers', 'id', { cursor: cursors.ledgers }),
    // 我的成员行（含已软删除）：用于发现新加入 / 已退出的账本
    pullPaged<LedgerMemberRow>(rest, 'ledger_members', 'ledger_id', {
      cursor: cursors.ledger_members,
      filter: { user_id: `eq.${userId}` },
    }),
    pullSimple<AccountRow>('accounts'),
    pullSimple<CategoryRow>('categories'),
    pullSimple<TagRow>('tags'),
    pullSimple<MerchantRow>('merchants'),
    pullSimple<RecurringRuleRow>('recurring_rules'),
    pullSimple<BudgetRow>('budgets'),
    pullSimple<TransactionRow>('transactions'),
    pullSimple<ReimbursementItemRow>('reimbursement_items', 'expense_transaction_id'),
  ]);

  const resolvedMeta = fetchMetaInParallel ? (metaRows?.[0] ?? null) : existingMeta;
  if (ledgersPull.cursor) nextCursors.ledgers = ledgersPull.cursor;
  if (myMembersPull.cursor) nextCursors.ledger_members = myMembersPull.cursor;

  const localLedgerIds = new Set((local.ledgers ?? []).map((l) => l.id));
  const memberLedgerIds = Array.from(new Set(myMembersPull.rows.map((m) => m.ledger_id)));
  // 账本范围：本地已知 + 增量拉到的 + 我的成员行涉及的
  const scopeLedgerIds = Array.from(new Set([...localLedgerIds, ...ledgersPull.rows.map((l) => l.id), ...memberLedgerIds]));
  // 本机新增的账本（新加入的共享账本 / 其他设备新建的账本）：补拉账本行，并对该账本的数据做一次不带游标的全量兜底拉取，
  // 避免因为游标较新而漏拉该账本的历史流水
  const newLedgerIds = scopeLedgerIds.filter((id) => !localLedgerIds.has(id));
  let ledgerRows = ledgersPull.rows;
  if (newLedgerIds.length > 0) {
    const missing = newLedgerIds.filter((id) => !ledgerRows.some((l) => l.id === id));
    if (missing.length > 0) {
      const extra = await rest.select<LedgerRow>('ledgers', { ...inFilter('id', missing), select: '*' });
      ledgerRows = dedupeBy([...ledgerRows, ...extra], (l) => l.id);
    }
  }

  // 仅在首次同步、发现成员变动或存在共享账本时查询全部成员列表，纯个人账本日常增量跳过此 RTT
  const shouldFetchMembers =
    scopeLedgerIds.length > 0 &&
    (cursors.ledger_members == null ||
      myMembersPull.rows.length > 0 ||
      (local.ledgers ?? []).some((l) => l.isShared) ||
      ledgerRows.some((l) => l.is_shared));
  let memberRows: LedgerMemberRow[] = [];
  if (shouldFetchMembers) {
    memberRows = dedupeBy(
      (await pullPaged<LedgerMemberRow>(rest, 'ledger_members', 'user_id', {
        filter: inFilter('ledger_id', scopeLedgerIds),
      })).rows,
      (m) => `${m.ledger_id}:${m.user_id}`
    );
  }

  // 新增账本兜底：全量拉取该账本的流水 / 预算 / 报销明细（游标较新时历史行不会再出现在增量结果里）
  if (newLedgerIds.length > 0) {
    for (const ledgerId of newLedgerIds) {
      const [txs, bds, ribs] = await Promise.all([
        pullPaged<TransactionRow>(rest, 'transactions', 'id', { filter: { ledger_id: `eq.${ledgerId}` } }),
        pullPaged<BudgetRow>(rest, 'budgets', 'id', { filter: { ledger_id: `eq.${ledgerId}` } }),
        pullPaged<ReimbursementItemRow>(rest, 'reimbursement_items', 'expense_transaction_id', {
          filter: { ledger_id: `eq.${ledgerId}` },
        }),
      ]);
      transactions.push(...txs.rows);
      budgets.push(...bds.rows);
      reimbursementItems.push(...ribs.rows);
    }
  }

  return {
    pulled: {
      ledgers: ledgerRows,
      members: memberRows,
      accounts,
      categories,
      tags,
      merchants,
      recurringRules,
      budgets: dedupeBy(budgets, (b) => b.id),
      transactions: dedupeBy(transactions, (t) => t.id),
      reimbursementItems: dedupeBy(
        reimbursementItems,
        (r) => `${r.settlement_transaction_id}:${r.expense_transaction_id}`
      ),
      meta: resolvedMeta,
    },
    cursors: nextCursors,
    meta: resolvedMeta,
  };
}

// ==================== 编排：迁移检查 ➔ Pull ➔ Merge ➔ Push ====================

export interface RelationalSyncDeps {
  rest: RelationalRest;
  /** 读取 Phase 1 旧表 user_snapshots（迁移源） */
  fetchLegacySnapshot: () => Promise<RemoteSnapshotRecord | null>;
  userId: string;
  displayName: string;
  email: string;
  snapshot: LedgerSnapshot;
  syncState: SyncState;
  /** 网络往返期间本地可能有新改动：合并时以最新快照为准 */
  getLatestSnapshot?: () => LedgerSnapshot;
  /** 合并完成（推送前）回调，便于 UI 尽早展示云端数据 */
  onMerged?: (snapshot: LedgerSnapshot) => void;
  /** 同步阶段进度回调（用于按钮展示当前阶段） */
  onProgress?: (stage: string) => void;
  now?: () => number;
}

export type RelationalSyncResult =
  | {
      ok: true;
      /** 以调用方最后一次 getLatestSnapshot() 为基准的合并结果 */
      snapshot: LedgerSnapshot;
      syncState: SyncState;
      /** 用最新本地快照重新套用本次拉取结果（推送期间的用户改动不会被覆盖） */
      remerge: () => LedgerSnapshot;
      stats: SyncStats;
    }
  | { ok: false; error: string; unauthorized?: boolean };

export async function runRelationalSync(deps: RelationalSyncDeps): Promise<RelationalSyncResult> {
  const { rest, userId } = deps;
  const now = deps.now ?? Date.now;
  try {
    // 1. 迁移检查：已完成 V2 同步的设备跳过独立预检 RTT，把 user_sync_meta 并入 pullAll 并行拉取
    const fastIncremental =
      deps.syncState.syncProtocolVersion === 2 && deps.syncState.lastPushedAt != null;
    let existingMeta: UserSyncMetaRow | null = null;
    let needsMigration = false;
    let legacyPayload: Partial<SyncableLedgerPayload> | null = null;

    if (!fastIncremental) {
      deps.onProgress?.('检查云端状态...');
      const metaRows = await rest.select<UserSyncMetaRow>('user_sync_meta', {
        user_id: `eq.${userId}`,
        select: '*',
        limit: '1',
      });
      existingMeta = metaRows[0] ?? null;
      needsMigration = !existingMeta?.migrated_from_snapshot_at;

      if (needsMigration) {
        let legacy: RemoteSnapshotRecord | null = null;
        try {
          legacy = await deps.fetchLegacySnapshot();
        } catch (err) {
          // 全新 V2 部署可能未创建旧表 user_snapshots（404），视为无旧快照直接继续迁移
          if (!(err instanceof SupabaseSyncError && err.status === 404)) throw err;
        }
        if (legacy?.payload) {
          legacyPayload = legacy.payload as Partial<SyncableLedgerPayload>;
        }
      }
    }

    // 2. 迁移源合并 + 本地认领（幂等）
    const prepareLocal = (snap: LedgerSnapshot): LedgerSnapshot =>
      claimLocalSnapshotForUser(
        legacyPayload ? mergeSnapshots(snap, legacyPayload) : snap,
        userId,
        deps.displayName
      );
    const local = prepareLocal(deps.snapshot);

    // 3. Pull
    deps.onProgress?.('拉取云端变更...');
    const pulledAll = await pullAll(
      rest,
      userId,
      local,
      deps.syncState.tableCursors ?? {},
      existingMeta,
      fastIncremental
    );
    if (fastIncremental) {
      existingMeta = pulledAll.meta;
    }
    const options: MergeOptions = {
      userId,
      preferRemoteForPristineSeeds: deps.syncState.lastPushedAt == null,
      lastSyncedMetaHash: deps.syncState.lastSyncedMetaHash ?? null,
    };
    const remerge = () =>
      mergeRelationalPull(
        deps.getLatestSnapshot ? prepareLocal(deps.getLatestSnapshot()) : local,
        pulledAll.pulled,
        options
      );
    const merged = remerge();
    deps.onMerged?.(merged);

    // 4. Push：分层并行，无变化时跳过 profiles 与 user_sync_meta 冗余请求
    const pushStart = now();
    const shouldPushProfile =
      needsMigration ||
      deps.syncState.lastPushedAt == null ||
      deps.syncState.lastSyncedDisplayName !== deps.displayName;
    const plan = buildPushPlan(merged, deps.syncState, userId, pulledAll.pulled);
    const metaPayload = metaPayloadFromSnapshot(merged);
    const nextMetaHash = metaHash(metaPayload);
    const shouldPushMeta =
      needsMigration ||
      !existingMeta ||
      nextMetaHash !== deps.syncState.lastSyncedMetaHash;

    if (shouldPushProfile || plan.pushedCount > 0 || plan.deletedCount > 0 || shouldPushMeta) {
      deps.onProgress?.('上传本地变更...');
    }
    if (shouldPushProfile) {
      await rest.upsert('profiles', 'user_id', [
        {
          user_id: userId,
          display_name: deps.displayName,
          email: deps.email,
          updated_at: new Date(pushStart).toISOString(),
        },
      ]);
    }
    const runUpsertTables = async (tables: readonly string[]) => {
      const target = new Set(tables);
      const batches = plan.upserts.filter((b) => target.has(b.table));
      if (batches.length > 0) {
        await Promise.all(batches.map((b) => rest.upsert(b.table, b.onConflict, b.rows)));
      }
    };
    await runUpsertTables(['ledgers']);
    await runUpsertTables([
      'ledger_members',
      'accounts',
      'categories',
      'tags',
      'merchants',
      'recurring_rules',
    ]);
    await runUpsertTables(['budgets', 'transactions']);
    const layer5: Promise<void>[] = [
      runUpsertTables(['reimbursement_items']),
      ...plan.patches.map((patch) => rest.patch(patch.table, patch.query, patch.body)),
    ];
    await Promise.all(layer5);

    if (shouldPushMeta) {
      deps.onProgress?.('收尾保存...');
      await rest.upsert('user_sync_meta', 'user_id', [
        {
          user_id: userId,
          schema_version: 2,
          migrated_from_snapshot_at: needsMigration
            ? new Date(pushStart).toISOString()
            : existingMeta?.migrated_from_snapshot_at ?? null,
          ...metaPayload,
        },
      ]);
    }

    const stats: SyncStats = {
      pulled:
        pulledAll.pulled.ledgers.length +
        pulledAll.pulled.members.length +
        pulledAll.pulled.accounts.length +
        pulledAll.pulled.categories.length +
        pulledAll.pulled.tags.length +
        pulledAll.pulled.merchants.length +
        pulledAll.pulled.recurringRules.length +
        pulledAll.pulled.budgets.length +
        pulledAll.pulled.transactions.length +
        pulledAll.pulled.reimbursementItems.length,
      pushed: plan.pushedCount,
      deleted: plan.deletedCount,
      migrated: Boolean(needsMigration),
    };
    return {
      ok: true,
      snapshot: merged,
      syncState: {
        ...deps.syncState,
        syncProtocolVersion: 2,
        tableCursors: pulledAll.cursors,
        lastPushedAt: pushStart,
        lastSyncedAt: now(),
        lastSyncedRevision: null,
        lastSyncedMetaHash: nextMetaHash,
        lastSyncedDisplayName: deps.displayName,
      },
      remerge,
      stats,
    };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message ?? '同步失败',
      unauthorized: err instanceof SupabaseSyncError && err.unauthorized,
    };
  }
}
