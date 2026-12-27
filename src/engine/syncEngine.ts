import {
  Account,
  AccountTypeDef,
  BudgetRule,
  Category,
  LedgerBook,
  LedgerMember,
  LedgerSnapshot,
  Merchant,
  RecurringRule,
  ReimbursementItem,
  SyncTombstones,
  Tag,
  TombstoneCollection,
  Transaction,
} from '../types/ledger';
import {
  markReimbursementItemTombstones,
  markTombstones,
  recalculateAccounts,
} from './ledgerEngine';
import { ensureV3Collections } from './v3Engine';

/** 可同步到云端的业务数据：剥离设备本地配置（API Key、当前账本/账户）后的快照 */
export type SyncableLedgerPayload = Omit<
  LedgerSnapshot,
  'cloudOcrConfig' | 'activeLedgerId' | 'lastUsedAccountId'
>;

/**
 * 从本地快照提取可上云的业务数据。
 * 设备级配置（cloudOcrConfig / activeLedgerId / lastUsedAccountId）永远不上传、不被远端覆盖。
 */
export function extractSyncPayload(snapshot: LedgerSnapshot): SyncableLedgerPayload {
  const {
    cloudOcrConfig: _cloudOcrConfig,
    activeLedgerId: _activeLedgerId,
    lastUsedAccountId: _lastUsedAccountId,
    ...payload
  } = snapshot;
  return payload;
}

type Timestamped = { id: string; updatedAt: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** 宽松归一化远端 payload，避免畸形数据（缺字段 / 类型错误）导致整次同步失败 */
/** 归一化后的远端数据：所有集合字段都补齐为数组，后续合并无需再处理缺省 */
type NormalizedPayload = { [K in keyof SyncableLedgerPayload]-?: SyncableLedgerPayload[K] };

function normalizeRemotePayload(remote: Partial<SyncableLedgerPayload> | null | undefined): {
  snapshot: NormalizedPayload;
  tombstones: SyncTombstones;
} {
  const raw = (remote ?? {}) as Record<string, unknown>;
  const arr = <T>(key: string): T[] => (Array.isArray(raw[key]) ? (raw[key] as T[]) : []);
  const rawTombstones = isRecord(raw.tombstones) ? (raw.tombstones as SyncTombstones) : {};
  const tombstones: SyncTombstones = {};
  for (const collection of Object.keys(rawTombstones) as TombstoneCollection[]) {
    const bucket = rawTombstones[collection];
    if (!isRecord(bucket)) continue;
    const cleaned: Record<string, number> = {};
    for (const [id, deletedAt] of Object.entries(bucket)) {
      if (typeof deletedAt === 'number' && Number.isFinite(deletedAt)) {
        cleaned[id] = deletedAt;
      }
    }
    tombstones[collection] = cleaned;
  }
  return {
    tombstones,
    snapshot: {
      version: Number(raw.version) || 3,
      exportedAt: Number(raw.exportedAt) || 0,
      ledgers: arr<LedgerBook>('ledgers'),
      budgets: arr<BudgetRule>('budgets'),
      recurringRules: arr<RecurringRule>('recurringRules'),
      accounts: arr<LedgerSnapshot['accounts'][number]>('accounts'),
      categories: arr<Category>('categories'),
      tags: arr<Tag>('tags'),
      merchants: arr<Merchant>('merchants'),
      transactions: arr<Transaction>('transactions'),
      reimbursementItems: arr<ReimbursementItem>('reimbursementItems'),
      ledgerMembers: arr<LedgerMember>('ledgerMembers'),
      merchantCategoryMap: isRecord(raw.merchantCategoryMap)
        ? (raw.merchantCategoryMap as Record<string, string>)
        : {},
      accountTypes: arr<AccountTypeDef>('accountTypes'),
      transferCategoriesSeeded: Boolean(raw.transferCategoriesSeeded),
      expenseCategoriesV2Synced: Boolean(raw.expenseCategoriesV2Synced),
      tombstones,
    },
  };
}

/** 合并 Tombstone：同一 collection + id 取较大的 deletedAt */
function mergeTombstones(a: SyncTombstones, b: SyncTombstones): SyncTombstones {
  const merged: SyncTombstones = {};
  for (const [collection, bucket] of Object.entries(a) as [TombstoneCollection, Record<string, number>][]) {
    merged[collection] = { ...bucket };
  }
  for (const [collection, bucket] of Object.entries(b) as [TombstoneCollection, Record<string, number>][]) {
    const target = (merged[collection] = merged[collection] ?? {});
    for (const [id, deletedAt] of Object.entries(bucket)) {
      if (!(target[id]! >= deletedAt)) {
        target[id] = deletedAt;
      }
    }
  }
  return merged;
}

function isTombstoned(tombstones: SyncTombstones, collection: TombstoneCollection, item: Timestamped) {
  const deletedAt = tombstones[collection]?.[item.id];
  return typeof deletedAt === 'number' && deletedAt >= item.updatedAt;
}

/** 按 id 合并同集合实体：同 id 取 updatedAt 更大者（相等时保留本地），顺序为本地在前、远端独有追加在后 */
function mergeEntityList<T extends Timestamped>(
  localItems: readonly T[],
  remoteItems: readonly T[]
): T[] {
  const byId = new Map<string, T>();
  for (const item of localItems) byId.set(item.id, item);
  for (const item of remoteItems) {
    const existing = byId.get(item.id);
    if (!existing || item.updatedAt > existing.updatedAt) {
      byId.set(item.id, item);
    }
  }
  return Array.from(byId.values());
}

/**
 * 多端快照合并（纯函数）：
 * 1. 合并 tombstones（同 collection + id 取较大 deletedAt），并据此剔除已删除实体；
 * 2. 各实体数组按 id LWW（updatedAt 大者胜）；
 * 3. reimbursementItems 按 `settlementTransactionId:expenseTransactionId` 并集去重，剔除引用已删除流水的孤立项；
 * 4. merchantCategoryMap / accountTypes 并集合并；
 * 5. 保留 local 的设备本地字段，最后 ensureV3Collections() + recalculateAccounts() 重算余额。
 */
export function mergeSnapshots(
  local: LedgerSnapshot,
  remote: Partial<SyncableLedgerPayload> | null | undefined
): LedgerSnapshot {
  const { snapshot: rem, tombstones: remoteTombstones } = normalizeRemotePayload(remote);
  const tombstones = mergeTombstones(local.tombstones ?? {}, remoteTombstones);

  /** 合并单个集合并剔除已被 Tombstone 的实体 */
  const mergeCollection = <T extends Timestamped>(
    collection: TombstoneCollection,
    localItems: readonly T[] | undefined,
    remoteItems: readonly T[]
  ): T[] => {
    const merged = mergeEntityList<T>(localItems ?? [], remoteItems);
    return merged.filter((item) => !isTombstoned(tombstones, collection, item));
  };

  const ledgers = mergeCollection<LedgerBook>('ledgers', local.ledgers, rem.ledgers);
  const budgets = mergeCollection<BudgetRule>('budgets', local.budgets, rem.budgets);
  const recurringRules = mergeCollection<RecurringRule>('recurringRules', local.recurringRules, rem.recurringRules);
  const accounts = mergeCollection<Account>('accounts', local.accounts, rem.accounts);
  const categories = mergeCollection<Category>('categories', local.categories, rem.categories);
  const tags = mergeCollection<Tag>('tags', local.tags, rem.tags);
  const merchants = mergeCollection<Merchant>('merchants', local.merchants, rem.merchants);
  const transactions = mergeCollection<Transaction>('transactions', local.transactions, rem.transactions);

  // 报销明细：按「核销单:垫付单」键取并集（同键保留本地），并剔除引用了不存在/已删除流水的孤立项
  const txIds = new Set(transactions.map((t) => t.id));
  const reimbKey = (i: ReimbursementItem) => `${i.settlementTransactionId}:${i.expenseTransactionId}`;
  const reimbTombstones = tombstones.reimbursementItems ?? {};
  const reimbMap = new Map<string, ReimbursementItem>();
  for (const item of [...rem.reimbursementItems, ...local.reimbursementItems]) {
    reimbMap.set(reimbKey(item), item);
  }
  const reimbursementItems = Array.from(reimbMap.values()).filter(
    (i) =>
      txIds.has(i.settlementTransactionId) &&
      txIds.has(i.expenseTransactionId) &&
      !(typeof reimbTombstones[reimbKey(i)] === 'number' && reimbTombstones[reimbKey(i)]! >= (i.updatedAt ?? 0))
  );

  // 共享账本成员缓存：按「账本:用户」键取并集，保留 joinedAt 较新者
  const memberKey = (m: LedgerMember) => `${m.ledgerId}:${m.userId}`;
  const memberMap = new Map<string, LedgerMember>();
  for (const m of [...local.ledgerMembers ?? [], ...rem.ledgerMembers]) {
    const existing = memberMap.get(memberKey(m));
    if (!existing || m.joinedAt >= existing.joinedAt) memberMap.set(memberKey(m), m);
  }
  const ledgerMembers = Array.from(memberMap.values());

  // 账户类型按 updatedAt LWW 合并；商户分类映射做并集（同 key 保留本地版本）
  const accountTypes = mergeEntityList<AccountTypeDef>(local.accountTypes ?? [], rem.accountTypes);
  const merchantCategoryMap: Record<string, string> = { ...rem.merchantCategoryMap };
  Object.assign(merchantCategoryMap, local.merchantCategoryMap ?? {});

  const merged: LedgerSnapshot = {
    version: Math.max(local.version || 0, rem.version),
    exportedAt: Math.max(local.exportedAt || 0, rem.exportedAt),
    // 设备本地字段始终保留本机的
    lastUsedAccountId: local.lastUsedAccountId,
    activeLedgerId: local.activeLedgerId,
    cloudOcrConfig: local.cloudOcrConfig,
    ledgers,
    budgets,
    recurringRules,
    accounts,
    categories,
    tags,
    merchants,
    transactions,
    reimbursementItems,
    ledgerMembers,
    tombstones,
    merchantCategoryMap,
    accountTypes,
    transferCategoriesSeeded: Boolean(local.transferCategoriesSeeded || rem.transferCategoriesSeeded),
    expenseCategoriesV2Synced: Boolean(
      local.expenseCategoriesV2Synced || rem.expenseCategoriesV2Synced
    ),
  };

  const normalized = ensureV3Collections(merged);
  return {
    ...normalized,
    accounts: recalculateAccounts(normalized.accounts, normalized.transactions),
  };
}

/**
 * 整体替换数据（重置 / 导入备份）时，为「旧快照有、新快照没有」的实体补 Tombstone，
 * 否则其他设备上的这些实体会随下次同步合并回来。新快照中仍然存在的同 ID 实体不受影响。
 */
export function tombstoneReplacedEntities(
  previous: LedgerSnapshot,
  next: LedgerSnapshot,
  now: number = Date.now()
): LedgerSnapshot {
  let tombstones = next.tombstones ?? {};
  const collections: [TombstoneCollection, Timestamped[], Timestamped[]][] = [
    ['ledgers', previous.ledgers ?? [], next.ledgers ?? []],
    ['budgets', previous.budgets ?? [], next.budgets ?? []],
    ['recurringRules', previous.recurringRules ?? [], next.recurringRules ?? []],
    ['accounts', previous.accounts, next.accounts],
    ['categories', previous.categories, next.categories],
    ['tags', previous.tags, next.tags],
    ['merchants', previous.merchants ?? [], next.merchants ?? []],
    ['transactions', previous.transactions, next.transactions],
  ];
  for (const [collection, before, after] of collections) {
    const kept = new Set(after.map((item) => item.id));
    const removed = before.filter((item) => !kept.has(item.id)).map((item) => item.id);
    if (removed.length === 0) continue;
    tombstones = markTombstones({ ...next, tombstones }, collection, removed, now);
  }
  // 报销明细没有 id，按「核销单:垫付单」键补 Tombstone
  const keptReimbKeys = new Set(
    (next.reimbursementItems ?? []).map(
      (i) => `${i.settlementTransactionId}:${i.expenseTransactionId}`
    )
  );
  const removedReimbItems = (previous.reimbursementItems ?? []).filter(
    (i) => !keptReimbKeys.has(`${i.settlementTransactionId}:${i.expenseTransactionId}`)
  );
  if (removedReimbItems.length > 0) {
    tombstones = markReimbursementItemTombstones(tombstones, removedReimbItems, now);
  }
  return tombstones === next.tombstones ? next : { ...next, tombstones };
}
