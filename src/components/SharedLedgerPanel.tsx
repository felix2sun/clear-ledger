import React, { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../constants/theme';
import {
  canEditLedger,
  getLedgerAccess,
  getLedgerMembers,
  LEDGER_ROLE_LABELS,
} from '../engine/ledgerAccess';
import { ledgerActions } from '../store/ledgerStore';
import { LedgerBook, LedgerSnapshot } from '../types/ledger';
import { copyOrShareText } from '../utils/clipboard';
import { ConfirmDialog, ToastBanner } from './ConfirmDialog';

export interface SharedLedgerPanelProps {
  snapshot: LedgerSnapshot;
  ledger: LedgerBook;
  currentUserId: string | null;
  /** 关闭面板返回账本列表 */
  onBack: () => void;
  onNotify: (text: string, type?: 'info' | 'error' | 'success') => void;
}

type Toast = { text: string; type: 'info' | 'error' | 'success' } | null;

/**
 * 共享账本 / 成员管理面板（扁平紧凑风格）：
 * 成员列表、生成 24 小时邀请码（一键复制 / 分享）、移除成员（拥有者）、退出共享（成员）。
 */
export function SharedLedgerPanel({
  snapshot,
  ledger,
  currentUserId,
  onBack,
  onNotify,
}: SharedLedgerPanelProps) {
  const access = getLedgerAccess(snapshot, ledger.id, currentUserId);
  const isOwner = access === 'owner';
  const members = useMemo(() => getLedgerMembers(snapshot, ledger.id), [snapshot, ledger.id]);
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState<{ code: string; message: string } | null>(null);
  const [toast, setToast] = useState<Toast>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [memberToRemove, setMemberToRemove] = useState<string | null>(null);

  const showToast = (text: string, type: 'info' | 'error' | 'success' = 'info') => {
    setToast({ text, type });
    onNotify(text, type);
    setTimeout(() => setToast(null), 2400);
  };

  const handleCreateInvite = async () => {
    setBusy(true);
    try {
      const res = await ledgerActions.createLedgerInvite(ledger.id);
      if (!res.ok) {
        showToast(res.error, 'error');
        return;
      }
      setInvite({ code: res.code, message: res.message });
    } finally {
      setBusy(false);
    }
  };

  const handleCopyInvite = async () => {
    if (!invite) return;
    const outcome = await copyOrShareText(invite.message);
    if (outcome === 'copied') showToast('邀请文案已复制，发给对方即可', 'success');
    else if (outcome === 'dismissed') showToast('已取消', 'info');
  };

  const handleRemoveMember = async (userId: string) => {
    setMemberToRemove(null);
    setBusy(true);
    try {
      const res = await ledgerActions.removeLedgerMember(ledger.id, userId);
      if (!res.ok) {
        showToast(res.error ?? '移除成员失败', 'error');
        return;
      }
      showToast('已移除成员', 'success');
    } finally {
      setBusy(false);
    }
  };

  const handleLeave = async () => {
    setConfirmLeave(false);
    setBusy(true);
    try {
      const res = await ledgerActions.leaveSharedLedger(ledger.id);
      if (!res.ok) {
        showToast(res.error ?? '退出共享账本失败', 'error');
        return;
      }
      onNotify(`已退出「${ledger.name}」，本机已切换回个人账本`, 'info');
      onBack();
    } finally {
      setBusy(false);
    }
  };

  // 成员缓存尚未同步到本机时，至少展示拥有者自己
  const rows: { userId: string; displayName: string; role: keyof typeof LEDGER_ROLE_LABELS }[] =
    members.length > 0
      ? members
      : [{ userId: currentUserId ?? '', displayName: '我', role: isOwner ? 'owner' : 'viewer' }];

  return (
    <View style={styles.panel}>
      <ToastBanner message={toast?.text ?? null} type={toast?.type} />

      <View style={styles.header}>
        <Pressable hitSlop={8} onPress={onBack}>
          <Text style={styles.backText}>‹ 返回</Text>
        </Pressable>
        <Text style={styles.title} numberOfLines={1}>
          👥 共享 / 成员 · {ledger.icon} {ledger.name}
        </Text>
      </View>
      <Text style={styles.hint}>
        账户归属个人、流水归属账本：彼此的账户余额互不影响；
        {canEditLedger(access) ? '你可以记自己的账，' : '你只能查看，'}
        统计报表汇总全部成员的流水。
      </Text>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>成员（{rows.length}）</Text>
        {rows.map((m) => {
          const isMe = m.userId === currentUserId;
          return (
            <View key={m.userId || 'self'} style={styles.memberRow}>
              <View style={styles.memberAvatar}>
                <Text style={styles.memberAvatarText}>👤</Text>
              </View>
              <View style={styles.memberMeta}>
                <View style={styles.memberNameRow}>
                  <Text style={styles.memberName} numberOfLines={1}>
                    {m.displayName || '成员'}
                  </Text>
                  {isMe && (
                    <View style={styles.meBadge}>
                      <Text style={styles.meBadgeText}>我</Text>
                    </View>
                  )}
                </View>
                <Text style={styles.memberRole}>{LEDGER_ROLE_LABELS[m.role]}</Text>
              </View>
              {isOwner && !isMe && (
                <Pressable
                  hitSlop={6}
                  style={styles.miniBtn}
                  disabled={busy}
                  onPress={() => setMemberToRemove(m.userId)}
                >
                  <Text style={[styles.miniBtnText, { color: COLORS.danger }]}>移除</Text>
                </Pressable>
              )}
            </View>
          );
        })}
        {members.length === 0 && (
          <Text style={styles.hint}>成员列表将在下一次云同步后更新。</Text>
        )}
      </View>

      {isOwner ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>邀请伴侣加入</Text>
          {invite ? (
            <View style={styles.inviteBox}>
              <Text style={styles.inviteCode}>{invite.code}</Text>
              <Text style={styles.hint}>24 小时内有效，最多可使用 5 次</Text>
              <Pressable style={styles.primaryBtn} onPress={() => void handleCopyInvite()}>
                <Text style={styles.primaryBtnText}>📋 复制 / 分享邀请文案</Text>
              </Pressable>
              <Pressable
                style={styles.secondaryBtn}
                disabled={busy}
                onPress={() => void handleCreateInvite()}
              >
                <Text style={styles.secondaryBtnText}>重新生成</Text>
              </Pressable>
            </View>
          ) : (
            <Pressable
              style={[styles.primaryBtn, busy && styles.btnDisabled]}
              disabled={busy}
              onPress={() => void handleCreateInvite()}
            >
              {busy ? <ActivityIndicator size="small" color={COLORS.textInverse} /> : null}
              <Text style={styles.primaryBtnText}>{busy ? '生成中...' : '生成 24 小时邀请码'}</Text>
            </Pressable>
          )}
        </View>
      ) : (
        <View style={styles.section}>
          <Pressable style={styles.secondaryBtn} onPress={() => setConfirmLeave(true)}>
            <Text style={[styles.secondaryBtnText, { color: COLORS.danger }]}>退出共享账本</Text>
          </Pressable>
        </View>
      )}

      <ConfirmDialog
        visible={confirmLeave}
        title="退出共享账本"
        message={`确认退出「${ledger.name}」吗？本机会移除该账本及仅属于该账本的流水，其他成员的账本不受影响。`}
        confirmLabel="确认退出"
        destructive
        onCancel={() => setConfirmLeave(false)}
        onConfirm={() => void handleLeave()}
      />
      <ConfirmDialog
        visible={memberToRemove !== null}
        title="移除成员"
        message="确认移除该成员吗？对方将无法再查看此账本，已记录的流水会保留。"
        confirmLabel="确认移除"
        destructive
        onCancel={() => setMemberToRemove(null)}
        onConfirm={() => {
          if (memberToRemove) void handleRemoveMember(memberToRemove);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { gap: 8 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  backText: { fontSize: 13, fontWeight: '600', color: COLORS.textSecondary },
  title: { flex: 1, fontSize: 15, fontWeight: '700', color: COLORS.textPrimary },
  hint: { fontSize: 12, lineHeight: 18, color: COLORS.textMuted },
  section: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 12,
    padding: 10,
    gap: 8,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  sectionTitle: { fontSize: 13, fontWeight: '700', color: COLORS.textSecondary },
  memberRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  memberAvatar: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: COLORS.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  memberAvatarText: { fontSize: 16 },
  memberMeta: { flex: 1 },
  memberNameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  memberName: { fontSize: 14, fontWeight: '600', color: COLORS.textPrimary },
  meBadge: {
    backgroundColor: COLORS.accentSoft,
    borderRadius: 5,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  meBadgeText: { fontSize: 10, fontWeight: '700', color: COLORS.accent },
  primaryBtn: {
    backgroundColor: COLORS.primary,
    borderRadius: 12,
    paddingVertical: 9,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 6,
    minHeight: 36,
  },
  primaryBtnText: { fontSize: 14, fontWeight: '700', color: COLORS.textInverse },
  secondaryBtn: {
    backgroundColor: COLORS.primarySoft,
    borderRadius: 12,
    paddingVertical: 9,
    alignItems: 'center',
    minHeight: 36,
  },
  secondaryBtnText: { fontSize: 14, fontWeight: '600', color: COLORS.textSecondary },
  btnDisabled: { opacity: 0.6 },
  miniBtn: { paddingHorizontal: 6, paddingVertical: 4 },
  miniBtnText: { fontSize: 12, fontWeight: '600' },
  inviteBox: { gap: 6, alignItems: 'center' },
  inviteCode: {
    fontSize: 26,
    fontWeight: '800',
    letterSpacing: 4,
    color: COLORS.textPrimary,
    fontVariant: ['tabular-nums'],
  },
  memberRole: { fontSize: 11, color: COLORS.textMuted, marginTop: 1 },
});
