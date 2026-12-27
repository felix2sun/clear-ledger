import { LedgerMember, LedgerMemberRole, LedgerSnapshot, Transaction } from '../types/ledger';
import { normalizeOwnerId } from './ledgerEngine';

export type LedgerAccessLevel = 'owner' | 'editor' | 'viewer' | 'none';

/**
 * 当前用户对某账本的访问级别（与云端 ledger_members + RLS 的权限矩阵保持一致）：
 * - 账本拥有者（或尚未认领的本机账本）➔ owner；
 * - 否则按 ledger_members 中自己的角色；
 * - 不是成员 ➔ none。
 */
export function getLedgerAccess(
  snapshot: LedgerSnapshot,
  ledgerId: string | null | undefined,
  userId: string | null | undefined
): LedgerAccessLevel {
  if (!ledgerId) return 'none';
  const ledger = (snapshot.ledgers ?? []).find((l) => l.id === ledgerId);
  if (!ledger) return 'none';
  if (normalizeOwnerId(ledger.ownerId) === null || ledger.ownerId === userId) {
    return 'owner';
  }
  const member = (snapshot.ledgerMembers ?? []).find(
    (m) => m.ledgerId === ledgerId && m.userId === userId
  );
  return member ? member.role : 'none';
}

/** owner / editor 可以写入账本共享数据（流水、预算、报销明细） */
export function canEditLedger(access: LedgerAccessLevel): boolean {
  return access === 'owner' || access === 'editor';
}

/** 账本的有效成员列表（按加入时间排序） */
export function getLedgerMembers(
  snapshot: LedgerSnapshot,
  ledgerId: string
): LedgerMember[] {
  return (snapshot.ledgerMembers ?? [])
    .filter((m) => m.ledgerId === ledgerId)
    .sort((a, b) => a.joinedAt - b.joinedAt);
}

/** 是否为共享账本：显式开启共享，或有效成员多于一人 */
export function isSharedLedger(snapshot: LedgerSnapshot, ledgerId: string): boolean {
  const ledger = (snapshot.ledgers ?? []).find((l) => l.id === ledgerId);
  if (ledger?.isShared) return true;
  return getLedgerMembers(snapshot, ledgerId).length > 1;
}

export const LEDGER_ROLE_LABELS: Record<LedgerMemberRole, string> = {
  owner: '拥有者',
  editor: '共同记账',
  viewer: '只读',
};

/**
 * 当前用户能否编辑 / 删除某笔流水：
 * - owner 可编辑账本内所有流水；
 * - editor 只能编辑自己记的流水；
 * - viewer / 非成员只读。未登录（本机离线数据）视为可编辑。
 */
export function canUserEditTransaction(
  snapshot: LedgerSnapshot,
  tx: Pick<Transaction, 'ledgerId' | 'createdBy'>,
  userId: string | null | undefined
): boolean {
  if (!userId) return true;
  const access = getLedgerAccess(snapshot, tx.ledgerId, userId);
  if (access === 'none' || access === 'viewer') return false;
  if (access === 'editor' && tx.createdBy && tx.createdBy !== userId) return false;
  return true;
}
