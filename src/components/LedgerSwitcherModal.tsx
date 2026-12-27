import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { COLORS, PRESET_LEDGER_ICONS, PRESET_TAG_COLORS } from '../constants/theme';
import { getTransactionLedgerId } from '../engine/ledgerEngine';
import { isSharedLedger } from '../engine/ledgerAccess';
import { ledgerActions, useLedgerStore } from '../store/ledgerStore';
import {
  ALL_LEDGERS_VIEW_ID,
  DEFAULT_LEDGER_ID,
  LedgerBook,
  LedgerSnapshot,
} from '../types/ledger';
import { AutoFocusTextInput, useModalKeyboardPadding } from './AutoFocusTextInput';
import { ConfirmDialog, ToastBanner } from './ConfirmDialog';
import { SharedLedgerPanel } from './SharedLedgerPanel';

export interface LedgerSwitcherModalProps {
  visible: boolean;
  snapshot: LedgerSnapshot;
  onClose: () => void;
  onSwitched?: (label: string) => void;
}

export function LedgerSwitcherModal({
  visible,
  snapshot,
  onClose,
  onSwitched,
}: LedgerSwitcherModalProps) {
  const activeLedgers = useMemo(
    () => (snapshot.ledgers ?? []).filter((l) => !l.isArchived),
    [snapshot.ledgers]
  );

  const currentActiveId = snapshot.activeLedgerId ?? DEFAULT_LEDGER_ID;
  // 共享账本需要登录态：未登录时不展示共享 / 加入入口
  const { sync } = useLedgerStore();
  const currentUserId = sync.session?.userId ?? null;
  const loggedIn = currentUserId !== null;
  // 退出登录后本地数据仍归上一位账号：成员面板按其判断「我是谁」（共享操作仍需登录态，由 store 拦截）
  const selfUserId = currentUserId ?? sync.lastOwnerUserId ?? null;

  // 每个账本的累计笔数小提示
  const txCountByLedger = useMemo(() => {
    const map = new Map<string, number>();
    for (const tx of snapshot.transactions) {
      const lid = getTransactionLedgerId(tx);
      map.set(lid, (map.get(lid) ?? 0) + 1);
    }
    return map;
  }, [snapshot.transactions]);

  const [showForm, setShowForm] = useState(false);
  const [editingBook, setEditingBook] = useState<LedgerBook | null>(null);
  const [nameInput, setNameInput] = useState('');
  const [iconInput, setIconInput] = useState('🏠');
  const [colorInput, setColorInput] = useState(PRESET_TAG_COLORS[0]!);
  const [confirmDeleteBook, setConfirmDeleteBook] = useState<LedgerBook | null>(null);
  const [toast, setToast] = useState<{ text: string; type: 'info' | 'error' | 'success' } | null>(
    null
  );
  // 共享 / 成员面板与「加入共享账本」表单
  const [sharingBook, setSharingBook] = useState<LedgerBook | null>(null);
  const [showJoin, setShowJoin] = useState(false);
  const [joinCode, setJoinCode] = useState('');
  const [joinNickname, setJoinNickname] = useState(sync.displayName ?? '');
  const [joining, setJoining] = useState(false);
  const kb = useModalKeyboardPadding(visible);

  /** 关闭抽屉并重置全部临时状态（所有关闭路径统一走这里，避免在 effect 里重置状态） */
  const resetAndClose = () => {
    setShowForm(false);
    setEditingBook(null);
    setConfirmDeleteBook(null);
    setSharingBook(null);
    setShowJoin(false);
    setJoinCode('');
    setToast(null);
    onClose();
  };

  const showToast = (text: string, type: 'info' | 'error' | 'success' = 'info') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 2300);
  };

  const openCreate = () => {
    setEditingBook(null);
    setNameInput('');
    setIconInput('🏠');
    setColorInput(PRESET_TAG_COLORS[activeLedgers.length % PRESET_TAG_COLORS.length]!);
    setShowForm(true);
  };

  const openEdit = (book: LedgerBook) => {
    setEditingBook(book);
    setNameInput(book.name);
    setIconInput(book.icon);
    setColorInput(book.color);
    setShowForm(true);
  };

  const openSharing = (book: LedgerBook) => {
    setJoinNickname(sync.displayName ?? '');
    setSharingBook(book);
  };

  const handleJoin = async () => {
    if (joinCode.trim().length < 4) {
      showToast('请输入 6 位邀请码', 'error');
      return;
    }
    setJoining(true);
    try {
      const res = await ledgerActions.joinSharedLedger(joinCode, joinNickname);
      if (!res.ok) {
        showToast(res.error || '加入失败', 'error');
        return;
      }
      const joined = (snapshot.ledgers ?? []).find((l) => l.id === res.ledgerId);
      onSwitched?.(`已加入共享账本「${joined?.name ?? ''}」`);
      resetAndClose();
    } finally {
      setJoining(false);
    }
  };

  const handleSaveBook = () => {
    try {
      ledgerActions.saveLedgerBook({
        id: editingBook?.id,
        name: nameInput,
        icon: iconInput,
        color: colorInput,
      });
      setShowForm(false);
      if (!editingBook) {
        onSwitched?.(`已新建并切换至「${nameInput.trim()}」`);
        resetAndClose();
      } else {
        showToast('账本信息已更新', 'success');
      }
    } catch (err: any) {
      showToast(err?.message || '保存账本失败', 'error');
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={resetAndClose}>
      <View
        onLayout={kb.onLayout}
        style={[styles.backdrop, kb.paddingBottom > 0 && { paddingBottom: kb.paddingBottom }]}
      >
        <Pressable style={styles.backdropTouch} onPress={resetAndClose} />
        <View style={styles.sheet}>
          <View style={styles.header}>
            <View>
              <Text style={styles.title}>多账本切换与管理</Text>
              <Text style={styles.subtitle}>资产账户全局共享余额，流水、预算与报表按账本独立隔离</Text>
            </View>
            <Pressable onPress={resetAndClose}>
              <Text style={styles.closeText}>关闭</Text>
            </Pressable>
          </View>

          <ToastBanner message={toast?.text ?? null} type={toast?.type} />

          {sharingBook ? (
            <ScrollView
              contentContainerStyle={styles.scrollContent}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              {sharingBook && (
                <SharedLedgerPanel
                  snapshot={snapshot}
                  ledger={sharingBook}
                  currentUserId={selfUserId}
                  onBack={() => setSharingBook(null)}
                  onNotify={(text, type) => showToast(text, type ?? 'info')}
                />
              )}
            </ScrollView>
          ) : (
          <ScrollView
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {/* 全部账本汇总视图 */}
            <Pressable
              style={[
                styles.bookRow,
                currentActiveId === ALL_LEDGERS_VIEW_ID && styles.bookRowActive,
              ]}
              onPress={() => {
                ledgerActions.switchActiveLedger(ALL_LEDGERS_VIEW_ID);
                onSwitched?.('已切换至「全部账本汇总」视图');
                resetAndClose();
              }}
            >
              <View style={[styles.iconBox, { backgroundColor: COLORS.accentSoft }]}>
                <Text style={{ fontSize: 19 }}>🌐</Text>
              </View>
              <View style={styles.bookMeta}>
                <Text style={styles.bookName}>全部账本汇总</Text>
                <Text style={styles.bookSub}>
                  跨账本全局透视（共 {snapshot.transactions.length} 笔流水）
                </Text>
              </View>
              {currentActiveId === ALL_LEDGERS_VIEW_ID && (
                <Text style={styles.activeCheck}>当前 ✓</Text>
              )}
            </Pressable>

            {/* 各个独立账本 */}
            {activeLedgers.map((book) => {
              const isCurrent = currentActiveId === book.id;
              const cnt = txCountByLedger.get(book.id) ?? 0;
              return (
                <Pressable
                  key={book.id}
                  style={[styles.bookRow, isCurrent && styles.bookRowActive]}
                  onPress={() => {
                    ledgerActions.switchActiveLedger(book.id);
                    onSwitched?.(`已切换至「${book.name}」`);
                    resetAndClose();
                  }}
                >
                  <View style={[styles.iconBox, { backgroundColor: `${book.color}18` }]}>
                    <Text style={{ fontSize: 19 }}>{book.icon}</Text>
                  </View>
                  <View style={styles.bookMeta}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Text style={styles.bookName}>{book.name}</Text>
                      {book.isDefault && (
                        <View style={styles.defaultBadge}>
                          <Text style={styles.defaultBadgeText}>默认</Text>
                        </View>
                      )}
                    </View>
                    <Text style={styles.bookSub}>{cnt} 笔账单</Text>
                  </View>

                  <View style={styles.rowActions}>
                    {isCurrent && <Text style={styles.activeCheck}>当前 ✓</Text>}
                    {(loggedIn || book.isShared) && (
                      <Pressable
                        hitSlop={6}
                        style={styles.miniActionBtn}
                        onPress={() => openSharing(book)}
                      >
                        <Text style={[styles.miniActionText, { color: COLORS.accent }]}>
                          {isSharedLedger(snapshot, book.id) ? '👥 成员' : '👥 共享'}
                        </Text>
                      </Pressable>
                    )}
                    <Pressable
                      hitSlop={6}
                      style={styles.miniActionBtn}
                      onPress={() => openEdit(book)}
                    >
                      <Text style={styles.miniActionText}>编辑</Text>
                    </Pressable>
                    {!book.isDefault && (
                      <Pressable
                        hitSlop={6}
                        style={styles.miniActionBtn}
                        onPress={() => setConfirmDeleteBook(book)}
                      >
                        <Text style={[styles.miniActionText, { color: COLORS.danger }]}>移除</Text>
                      </Pressable>
                    )}
                  </View>
                </Pressable>
              );
            })}

            {/* 加入共享账本（输入伴侣给的邀请码） */}
            {loggedIn && !showJoin && (
              <Pressable style={styles.joinBookBtn} onPress={() => setShowJoin(true)}>
                <Text style={styles.joinBookBtnText}>👥 加入共享账本（输入邀请码）</Text>
              </Pressable>
            )}
            {loggedIn && showJoin && (
              <View style={styles.formCard}>
                <Text style={styles.formTitle}>加入共享账本</Text>
                <Text style={styles.fieldLabel}>邀请码（6 位字母数字）</Text>
                <AutoFocusTextInput
                  focusWhen={visible && showJoin}
                  style={[styles.input, styles.joinCodeInput]}
                  value={joinCode}
                  onChangeText={(t) => setJoinCode(t.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12))}
                  placeholder="例如 K8M3P9"
                  placeholderTextColor={COLORS.textMuted}
                  autoCapitalize="characters"
                  autoCorrect={false}
                />
                <Text style={styles.fieldLabel}>我在账本中的昵称</Text>
                <TextInput
                  style={styles.input}
                  value={joinNickname}
                  onChangeText={setJoinNickname}
                  placeholder="例如：小明"
                  placeholderTextColor={COLORS.textMuted}
                />
                <View style={styles.formBtns}>
                  <Pressable
                    style={[styles.formBtn, { backgroundColor: COLORS.primarySoft }]}
                    onPress={() => setShowJoin(false)}
                  >
                    <Text style={styles.cancelText}>取消</Text>
                  </Pressable>
                  <Pressable
                    style={[styles.formBtn, { backgroundColor: COLORS.primary }, joining && styles.btnDisabled]}
                    disabled={joining}
                    onPress={() => void handleJoin()}
                  >
                    {joining ? (
                      <ActivityIndicator size="small" color={COLORS.textInverse} />
                    ) : (
                      <Text style={styles.saveText}>加入并同步</Text>
                    )}
                  </Pressable>
                </View>
              </View>
            )}

            {/* 新建 / 编辑账本折叠表单 */}
            {!showForm ? (
              <Pressable style={styles.newBookBtn} onPress={openCreate}>
                <Text style={styles.newBookBtnText}>+ 新建独立账本（如：家庭公账、装修账本、旅行）</Text>
              </Pressable>
            ) : (
              <View style={styles.formCard}>
                <Text style={styles.formTitle}>
                  {editingBook ? `编辑账本「${editingBook.name}」` : '新建账本'}
                </Text>
                <AutoFocusTextInput
                  focusWhen={visible && showForm}
                  style={styles.input}
                  value={nameInput}
                  onChangeText={setNameInput}
                  placeholder="输入账本名称，例如：装修账本、家庭公账"
                  placeholderTextColor={COLORS.textMuted}
                />

                <Text style={styles.fieldLabel}>选择图标</Text>
                <View style={styles.iconRow}>
                  {PRESET_LEDGER_ICONS.map((ic) => (
                    <Pressable
                      key={ic}
                      style={[styles.iconOpt, iconInput === ic && styles.iconOptActive]}
                      onPress={() => setIconInput(ic)}
                    >
                      <Text style={{ fontSize: 18 }}>{ic}</Text>
                    </Pressable>
                  ))}
                </View>

                <Text style={styles.fieldLabel}>主题色</Text>
                <View style={styles.iconRow}>
                  {['#18181B', ...PRESET_TAG_COLORS].map((c) => (
                    <Pressable
                      key={c}
                      style={[
                        styles.colorDot,
                        { backgroundColor: c },
                        colorInput === c && styles.colorDotActive,
                      ]}
                      onPress={() => setColorInput(c)}
                    />
                  ))}
                </View>

                <View style={styles.formBtns}>
                  <Pressable
                    style={[styles.formBtn, { backgroundColor: COLORS.primarySoft }]}
                    onPress={() => setShowForm(false)}
                  >
                    <Text style={styles.cancelText}>取消</Text>
                  </Pressable>
                  <Pressable
                    style={[styles.formBtn, { backgroundColor: COLORS.primary }]}
                    onPress={handleSaveBook}
                  >
                    <Text style={styles.saveText}>保存</Text>
                  </Pressable>
                </View>
              </View>
            )}
          </ScrollView>
          )}

          <ConfirmDialog
            visible={confirmDeleteBook !== null}
            title="移除账本"
            message={
              confirmDeleteBook
                ? `确认移除「${confirmDeleteBook.name}」吗？若该账本下已有历史账单，系统将自动转为归档隐藏，不会破坏共享账户余额。`
                : ''
            }
            confirmLabel="确认移除"
            destructive
            onCancel={() => setConfirmDeleteBook(null)}
            onConfirm={() => {
              if (!confirmDeleteBook) return;
              try {
                ledgerActions.deleteOrArchiveLedgerBook(confirmDeleteBook.id);
                showToast(`已移除账本「${confirmDeleteBook.name}」`, 'success');
              } catch (err: any) {
                showToast(err?.message || '操作失败', 'error');
              }
              setConfirmDeleteBook(null);
            }}
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: COLORS.bgOverlay,
    justifyContent: 'flex-end',
  },
  backdropTouch: {
    flex: 1,
  },
  sheet: {
    backgroundColor: COLORS.bgCanvas,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: '88%',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: COLORS.bgCard,
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  title: {
    fontSize: 17,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  subtitle: {
    fontSize: 11,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  closeText: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  scrollContent: {
    padding: 14,
    paddingBottom: 30,
    gap: 10,
  },
  bookRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.bgCard,
    borderRadius: 16,
    padding: 13,
    borderWidth: 1.5,
    borderColor: 'transparent',
  },
  bookRowActive: {
    borderColor: COLORS.primary,
    backgroundColor: '#FAFAFB',
  },
  iconBox: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  bookMeta: {
    flex: 1,
  },
  bookName: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  defaultBadge: {
    backgroundColor: COLORS.primarySoft,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 5,
  },
  defaultBadgeText: {
    fontSize: 10,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  bookSub: {
    fontSize: 12,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  rowActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  activeCheck: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.expense,
  },
  miniActionBtn: {
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  miniActionText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  newBookBtn: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: COLORS.textMuted,
  },
  newBookBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  joinBookBtn: {
    backgroundColor: COLORS.accentSoft,
    borderRadius: 14,
    paddingVertical: 12,
    alignItems: 'center',
  },
  joinBookBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.accent,
  },
  joinCodeInput: {
    letterSpacing: 3,
    fontSize: 18,
    fontWeight: '800',
  },
  btnDisabled: {
    opacity: 0.6,
  },
  formCard: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 18,
    padding: 16,
    gap: 10,
  },
  formTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  input: {
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: COLORS.textPrimary,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  iconRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  iconOpt: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: COLORS.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconOptActive: {
    borderWidth: 2,
    borderColor: COLORS.primary,
    backgroundColor: COLORS.bgCard,
  },
  colorDot: {
    width: 28,
    height: 28,
    borderRadius: 14,
  },
  colorDotActive: {
    borderWidth: 3,
    borderColor: COLORS.textPrimary,
  },
  formBtns: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 6,
  },
  formBtn: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: 12,
    alignItems: 'center',
  },
  cancelText: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  saveText: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textInverse,
  },
});
