/**
 * 共享账本（ledger_members）服务：生成邀请码、通过邀请码加入、退出共享、移除成员。
 * 纯 fetch + Publishable Key（复用 relationalSync 的 PostgREST 能力与 supabaseSync 的 RPC），不引入原生依赖。
 * 云端权限由 RLS 保证：仅账本 owner 可生成邀请码 / 移除成员；成员本人可软删除自己的成员行退出。
 */
import { LedgerBook, LedgerMember, LedgerSnapshot, LOCAL_OWNER_ID } from '../types/ledger';
import { RelationalRest } from './relationalSync';
import { ledgerToRow, memberToRow } from './rowMappers';
import { SupabaseSyncError } from './supabaseSync';

export interface SharedLedgerRest extends RelationalRest {
  rpc<T = unknown>(fn: string, args: Record<string, unknown>): Promise<T>;
}

/** 邀请码有效期 24 小时 */
export const INVITE_TTL_MS = 24 * 3600 * 1000;
export const INVITE_MAX_USES = 5;
/** 去掉易混淆字符（0/O、1/I）的大写字母数字表 */
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** 客户端生成 6 位大写字母数字邀请码（默认使用 crypto 随机源；可注入 random 便于测试） */
export function generateInviteCode(random?: () => number): string {
  const bytes = new Uint8Array(6);
  const cryptoObj = typeof globalThis.crypto !== 'undefined' ? globalThis.crypto : undefined;
  if (!random && cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    cryptoObj.getRandomValues(bytes);
  } else {
    const rng = random ?? Math.random;
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(rng() * 256);
  }
  let code = '';
  for (const b of bytes) code += INVITE_ALPHABET[b % INVITE_ALPHABET.length];
  return code;
}

/** 规范化用户输入的邀请码：去空格、转大写 */
export function normalizeInviteCode(input: string): string {
  return input.replace(/\s+/g, '').toUpperCase();
}

export type SharedLedgerResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface CreatedInvite {
  code: string;
  expiresAt: number;
  /** 一键复制 / 分享的文案 */
  message: string;
}

function toError(err: unknown): string {
  return err instanceof Error ? err.message : '操作失败，请稍后重试';
}

/**
 * 发起邀请（仅 owner）：
 * 1. 确保账本行已在云端并标记 is_shared = true；
 * 2. 确保拥有者自己的成员行存在（伴侣加入后成员列表才能显示拥有者昵称）；
 * 3. 写入 24 小时有效的邀请码（主键冲突时换码重试一次）。
 */
export async function createLedgerInvite(
  rest: SharedLedgerRest,
  params: { ledger: LedgerBook; displayName: string; now?: number; random?: () => number }
): Promise<SharedLedgerResult<CreatedInvite>> {
  const now = params.now ?? Date.now();
  const ownerId = params.ledger.ownerId ?? LOCAL_OWNER_ID;
  if (ownerId === LOCAL_OWNER_ID) {
    return { ok: false, error: '请先登录云同步账号后再共享账本' };
  }
  try {
    await rest.upsert('ledgers', 'id', [
      ledgerToRow({ ...params.ledger, isShared: true, myRole: 'owner' }, ownerId),
    ]);
    const ownerMember: LedgerMember = {
      ledgerId: params.ledger.id,
      userId: ownerId,
      role: 'owner',
      displayName: params.displayName,
      joinedAt: params.ledger.createdAt,
    };
    await rest.upsert('ledger_members', 'ledger_id,user_id', [memberToRow(ownerMember)]);
    const expiresAt = now + INVITE_TTL_MS;
    const buildRow = (code: string) => ({
      code,
      ledger_id: params.ledger.id,
      created_by: ownerId,
      role: 'editor',
      expires_at: new Date(expiresAt).toISOString(),
      max_uses: INVITE_MAX_USES,
      used_count: 0,
      created_at: new Date(now).toISOString(),
    });
    let code = generateInviteCode(params.random);
    try {
      await rest.upsert('ledger_invites', 'code', [buildRow(code)]);
    } catch (err) {
      if (!(err instanceof SupabaseSyncError) || err.status !== 409) throw err;
      code = generateInviteCode(params.random);
      await rest.upsert('ledger_invites', 'code', [buildRow(code)]);
    }
    return {
      ok: true,
      value: {
        code,
        expiresAt,
        message: `加入我的「${params.ledger.name}」，邀请码：${code}（24 小时内有效）`,
      },
    };
  } catch (err) {
    return { ok: false, error: toError(err) };
  }
}

/** 输入邀请码加入共享账本（原子 RPC join_ledger_by_invite，普通用户无需直接读 ledger_invites） */
export async function joinLedgerByInvite(
  rest: SharedLedgerRest,
  params: { code: string; displayName: string }
): Promise<SharedLedgerResult<{ ledgerId: string; role: LedgerMember['role'] }>> {
  const code = normalizeInviteCode(params.code);
  if (!/^[A-Z0-9]{4,12}$/.test(code)) {
    return { ok: false, error: '请输入 6 位邀请码（字母与数字）' };
  }
  try {
    const res = await rest.rpc<{ ledger_id?: string; role?: LedgerMember['role'] }>(
      'join_ledger_by_invite',
      { invite_code: code, member_display_name: params.displayName.trim() || '协作成员' }
    );
    if (!res?.ledger_id) {
      return { ok: false, error: '云端返回的加入结果不完整，请重试' };
    }
    return {
      ok: true,
      value: {
        ledgerId: res.ledger_id,
        role: res.role === 'viewer' || res.role === 'owner' ? res.role : 'editor',
      },
    };
  } catch (err) {
    return { ok: false, error: toError(err) };
  }
}

/** 主动退出共享账本：软删除自己的成员行 */
export async function leaveSharedLedger(
  rest: SharedLedgerRest,
  params: { ledgerId: string; userId: string; now?: number }
): Promise<SharedLedgerResult<void>> {
  const now = params.now ?? Date.now();
  try {
    await rest.patch(
      'ledger_members',
      { ledger_id: `eq.${params.ledgerId}`, user_id: `eq.${params.userId}` },
      { deleted_at: now }
    );
    return { ok: true, value: undefined };
  } catch (err) {
    return { ok: false, error: toError(err) };
  }
}

/** 移除成员（仅 owner）：软删除对方成员行；没有其他有效成员时关闭账本共享标记 */
export async function removeLedgerMember(
  rest: SharedLedgerRest,
  params: {
    ledger: LedgerBook;
    targetUserId: string;
    remainingActiveMembers: number;
    now?: number;
  }
): Promise<SharedLedgerResult<void>> {
  const now = params.now ?? Date.now();
  try {
    await rest.patch(
      'ledger_members',
      { ledger_id: `eq.${params.ledger.id}`, user_id: `eq.${params.targetUserId}` },
      { deleted_at: now }
    );
    if (params.remainingActiveMembers <= 1) {
      await rest.patch(
        'ledgers',
        { id: `eq.${params.ledger.id}` },
        { is_shared: false, updated_at: now }
      );
    }
    return { ok: true, value: undefined };
  } catch (err) {
    return { ok: false, error: toError(err) };
  }
}

// ==================== 本地状态（纯函数） ====================

/**
 * 退出 / 被移出共享账本后的本地清理：移除该账本及其全部数据并切回个人默认账本。
 * 不写 tombstone（这些数据仍属于该共享账本的其他成员，不能推成删除）。
 */
export function removeSharedLedgerLocally(
  snapshot: LedgerSnapshot,
  ledgerId: string
): LedgerSnapshot {
  const ledgers = (snapshot.ledgers ?? []).filter((l) => l.id !== ledgerId);
  const transactionIds = new Set(
    snapshot.transactions
      .filter((tx) => (tx.ledgerId ?? '') === ledgerId)
      .map((tx) => tx.id)
  );
  const fallbackActiveId =
    ledgers.find((l) => !l.isArchived && l.isDefault)?.id ?? ledgers.find((l) => !l.isArchived)?.id;
  return {
    ...snapshot,
    ledgers,
    activeLedgerId:
      snapshot.activeLedgerId === ledgerId ? fallbackActiveId : snapshot.activeLedgerId,
    budgets: (snapshot.budgets ?? []).filter((b) => b.ledgerId !== ledgerId),
    recurringRules: (snapshot.recurringRules ?? []).filter((r) => r.ledgerId !== ledgerId),
    transactions: snapshot.transactions.filter((tx) => !transactionIds.has(tx.id)),
    reimbursementItems: snapshot.reimbursementItems.filter(
      (i) => !transactionIds.has(i.settlementTransactionId) && !transactionIds.has(i.expenseTransactionId)
    ),
    ledgerMembers: (snapshot.ledgerMembers ?? []).filter((m) => m.ledgerId !== ledgerId),
  };
}

/** 成员列表变化（移除成员 / 退出）后的本地更新 */
export function removeLedgerMemberLocally(
  snapshot: LedgerSnapshot,
  ledgerId: string,
  userId: string
): LedgerSnapshot {
  const remaining = (snapshot.ledgerMembers ?? []).filter(
    (m) => m.ledgerId === ledgerId && m.userId !== userId
  );
  return {
    ...snapshot,
    ledgerMembers: [
      ...(snapshot.ledgerMembers ?? []).filter((m) => m.ledgerId !== ledgerId),
      ...remaining,
    ],
    ledgers: (snapshot.ledgers ?? []).map((l) =>
      l.id === ledgerId && remaining.length <= 1 ? { ...l, isShared: false } : l
    ),
  };
}

/** 开启共享：本地标记账本并登记拥有者成员行 */
export function markLedgerSharedLocally(
  snapshot: LedgerSnapshot,
  ownerMember: LedgerMember
): LedgerSnapshot {
  return {
    ...snapshot,
    ledgers: (snapshot.ledgers ?? []).map((l) =>
      l.id === ownerMember.ledgerId ? { ...l, isShared: true, myRole: 'owner' } : l
    ),
    ledgerMembers: [
      ...(snapshot.ledgerMembers ?? []).filter(
        (m) => !(m.ledgerId === ownerMember.ledgerId && m.userId === ownerMember.userId)
      ),
      ownerMember,
    ],
  };
}
