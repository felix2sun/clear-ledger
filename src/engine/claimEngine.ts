import {
  DEFAULT_LEDGER_ID,
  LedgerBook,
  LedgerSnapshot,
  SyncTombstones,
  Transaction,
} from '../types/ledger';
import { getTransactionCategorySnapshotLabel, normalizeOwnerId } from './ledgerEngine';

/**
 * 登录认领后个人默认账本的全局唯一 ID。
 * 同一用户的多台设备认领后得到完全相同的 ID，避免产生两个「日常账本」，
 * 也避免把写死的 `ledger_default` 写入云端全局 `ledgers` 表造成不同用户主键冲突。
 */
export function getPersonalDefaultLedgerId(userId: string): string {
  return `ledger_${userId}_default`;
}

export type AccountSwitchDecision = 'claim' | 'confirm';

/**
 * 登录时的账号切换判定：
 * - 从未认领过（lastOwnerUserId 为空）或与上次认领账号相同 ➔ 直接认领并增量合并；
 * - 切换为不同账号 ➔ 需要用户确认清空本机旧账号缓存，避免把 A 的账单认领进 B 的账号。
 */
export function resolveAccountSwitchDecision(
  lastOwnerUserId: string | null | undefined,
  incomingUserId: string | null | undefined
): AccountSwitchDecision {
  if (!incomingUserId || !lastOwnerUserId) return 'claim';
  return lastOwnerUserId === incomingUserId ? 'claim' : 'confirm';
}

/** 当前操作者：登录后为真实 userId；离线时沿用上次认领账号，从未登录则为 'local' */
export interface SyncActor {
  userId: string;
  displayName: string;
}

function claimOwner<T extends { ownerId?: string }>(entity: T, userId: string): T {
  return normalizeOwnerId(entity.ownerId) === null ? { ...entity, ownerId: userId } : entity;
}

/**
 * 把本机离线数据认领到登录用户名下（纯函数、幂等）：
 * 1. `ledger_default` 确定性重映射为 `ledger_${userId}_default`，并级联更新流水 / 预算 / 周期账 /
 *    activeLedgerId / tombstones 中的引用；
 * 2. 所有 ownerId 为空或 'local' 的实体设为 userId（**不修改 updatedAt**，避免把旧离线数据误判为比云端更新）；
 * 3. 流水补充 createdBy / createdByName，以及 accountLabel / toAccountLabel / categoryLabel 展示快照。
 */
export function claimLocalSnapshotForUser(
  snapshot: LedgerSnapshot,
  userId: string,
  displayName = ''
): LedgerSnapshot {
  if (!userId) return snapshot;

  const targetDefaultId = getPersonalDefaultLedgerId(userId);
  const hasLegacyDefault = (snapshot.ledgers ?? []).some((l) => l.id === DEFAULT_LEDGER_ID);
  const remapLedgerId = (ledgerId: string | undefined): string | undefined =>
    hasLegacyDefault && ledgerId === DEFAULT_LEDGER_ID ? targetDefaultId : ledgerId;

  // 账本：重映射默认账本 id；若认领账本已存在而旧备份又带回 ledger_default，则按 updatedAt 保留其一
  const ledgerById = new Map<string, LedgerBook>();
  for (const ledger of snapshot.ledgers ?? []) {
    const remapped: LedgerBook =
      ledger.id === DEFAULT_LEDGER_ID ? { ...ledger, id: targetDefaultId } : ledger;
    const existing = ledgerById.get(remapped.id);
    if (!existing || remapped.updatedAt > existing.updatedAt) {
      ledgerById.set(remapped.id, remapped);
    }
  }
  const ledgers: LedgerBook[] = Array.from(ledgerById.values())
    .map((ledger) => {
      const owned = claimOwner(ledger, userId);
      return owned.ownerId === userId ? { ...owned, myRole: 'owner' as const } : owned;
    })
    .sort((a, b) => a.sortOrder - b.sortOrder);

  const accountNameById = new Map(snapshot.accounts.map((a) => [a.id, a.name]));
  const transactions: Transaction[] = snapshot.transactions.map((tx) => {
    let next: Transaction = { ...tx, ledgerId: remapLedgerId(tx.ledgerId) ?? tx.ledgerId };
    next = claimOwner(next, userId);
    if (normalizeOwnerId(next.createdBy) === null) {
      next.createdBy = userId;
    }
    if (!next.createdByName?.trim() && next.createdBy === userId) {
      next.createdByName = displayName;
    }
    if (!next.accountLabel) {
      next.accountLabel = accountNameById.get(tx.accountId) ?? '';
    }
    if (!next.toAccountLabel && tx.toAccountId) {
      next.toAccountLabel = accountNameById.get(tx.toAccountId) ?? '';
    }
    if (!next.categoryLabel && tx.categoryId) {
      next.categoryLabel = getTransactionCategorySnapshotLabel(snapshot.categories, tx.categoryId);
    }
    return next;
  });

  let tombstones: SyncTombstones | undefined = snapshot.tombstones;
  const legacyLedgerTombstone = snapshot.tombstones?.ledgers?.[DEFAULT_LEDGER_ID];
  if (hasLegacyDefault && typeof legacyLedgerTombstone === 'number') {
    const ledgerTombstones = snapshot.tombstones?.ledgers ?? {};
    const restLedgers = { ...ledgerTombstones };
    delete restLedgers[DEFAULT_LEDGER_ID];
    tombstones = {
      ...snapshot.tombstones,
      ledgers: {
        ...restLedgers,
        [targetDefaultId]: Math.max(legacyLedgerTombstone, restLedgers[targetDefaultId] ?? 0),
      },
    };
  }

  return {
    ...snapshot,
    activeLedgerId: remapLedgerId(snapshot.activeLedgerId) ?? snapshot.activeLedgerId,
    ledgers,
    budgets: (snapshot.budgets ?? []).map((b) =>
      claimOwner({ ...b, ledgerId: remapLedgerId(b.ledgerId) ?? b.ledgerId }, userId)
    ),
    recurringRules: (snapshot.recurringRules ?? []).map((r) =>
      claimOwner({ ...r, ledgerId: remapLedgerId(r.ledgerId) ?? r.ledgerId }, userId)
    ),
    accounts: snapshot.accounts.map((a) => claimOwner(a, userId)),
    categories: snapshot.categories.map((c) => claimOwner(c, userId)),
    tags: snapshot.tags.map((t) => claimOwner(t, userId)),
    merchants: (snapshot.merchants ?? []).map((m) => claimOwner(m, userId)),
    transactions,
    tombstones,
  };
}

/**
 * 为本次变更中「新出现」的实体补盖归属人（store 在每次提交快照前调用）：
 * 引擎是纯函数、不知道登录态，新建实体默认 ownerId = 'local'，这里统一替换为当前操作者。
 * 流水额外补 createdBy / createdByName；不会修改已有归属人的实体（如共享账本中他人的数据）。
 */
export function attributeSnapshotChanges(
  previous: LedgerSnapshot | null | undefined,
  next: LedgerSnapshot,
  actor: SyncActor
): LedgerSnapshot {
  const userId = actor.userId;
  if (normalizeOwnerId(userId) === null) return next;

  const stamp = <T extends { id: string; ownerId?: string }>(items: T[] | undefined, prev: T[] | undefined): T[] =>
    (items ?? []).map((item) => {
      const existed = prev?.some((p) => p.id === item.id);
      return !existed ? claimOwner(item, userId) : item;
    });

  const transactions = next.transactions.map((tx) => {
    let nextTx: Transaction = tx;
    if (normalizeOwnerId(nextTx.ownerId) === null && normalizeOwnerId(nextTx.createdBy) === null) {
      nextTx = { ...nextTx, ownerId: userId };
    }
    if (normalizeOwnerId(nextTx.createdBy) === null) {
      nextTx = { ...nextTx, createdBy: userId };
    }
    if (!nextTx.createdByName?.trim() && nextTx.createdBy === userId && actor.displayName) {
      nextTx = { ...nextTx, createdByName: actor.displayName };
    }
    return nextTx;
  });

  return {
    ...next,
    ledgers: stamp(next.ledgers, previous?.ledgers),
    accounts: stamp(next.accounts, previous?.accounts),
    categories: stamp(next.categories, previous?.categories),
    tags: stamp(next.tags, previous?.tags),
    merchants: stamp(next.merchants, previous?.merchants),
    budgets: stamp(next.budgets, previous?.budgets),
    recurringRules: stamp(next.recurringRules, previous?.recurringRules),
    transactions,
  };
}

/** 供 UI 展示的记账人名称：优先流水上的昵称快照，其次账本成员缓存 */
export function getTransactionCreatorName(
  tx: Pick<Transaction, 'createdByName' | 'createdBy'>,
  members: LedgerSnapshot['ledgerMembers']
): string {
  if (tx.createdByName?.trim()) return tx.createdByName.trim();
  return members?.find((m) => m.userId === tx.createdBy)?.displayName ?? '';
}

/**
 * 该记账人是否值得作为「他人」出现在筛选与徽章里：
 * - 没有记账人、或仍是未登录的本机记录（createdBy 为空 / 'local'）→ 不算；
 * - 记账人就是本人 → 不算。selfUserId 传「我」的 id（已登录取会话；退出登录后本地数据仍归上一位账号）。
 */
export function isOtherCreator(
  createdBy: string | null | undefined,
  selfUserId: string | null | undefined
): boolean {
  return normalizeOwnerId(createdBy) !== null && createdBy !== selfUserId;
}

/** 流水行上的「👤 记账人」徽章文案；本人或本机记录返回 null（不显示） */
export function getOtherCreatorName(
  tx: Pick<Transaction, 'createdByName' | 'createdBy'>,
  members: LedgerSnapshot['ledgerMembers'],
  selfUserId: string | null | undefined
): string | null {
  if (!isOtherCreator(tx.createdBy, selfUserId)) return null;
  return getTransactionCreatorName(tx, members) || '成员';
}
