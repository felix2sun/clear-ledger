import React, { useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { COLORS } from '../constants/theme';
import { useNow } from '../hooks/useNow';
import {
  getCategoryDisplayPath,
  getRefundedAmountForExpense,
} from '../engine/ledgerEngine';
import { ledgerActions } from '../store/ledgerStore';
import { LedgerSnapshot } from '../types/ledger';
import { formatDateInput, parseDateInputToTimestamp } from '../utils/date';
import { centsToPlainInput, formatCents, yuanToCents } from '../utils/money';
import { ToastBanner } from './ConfirmDialog';

export interface ReimbursementModalProps {
  visible: boolean;
  snapshot: LedgerSnapshot;
  onClose: () => void;
  onSettled?: (msg: string) => void;
}

export function ReimbursementModal({
  visible,
  snapshot,
  onClose,
  onSettled,
}: ReimbursementModalProps) {
  const pendingItems = useMemo(() => {
    return snapshot.transactions
      .filter((tx) => tx.type === 'expense' && tx.reimbursableStatus === 'pending')
      .map((tx) => {
        const refunded = getRefundedAmountForExpense(snapshot, tx.id);
        const netPending = Math.max(0, tx.amount - refunded);
        return { tx, netPending };
      })
      .filter((item) => item.netPending > 0)
      .sort((a, b) => b.tx.occurredAt - a.tx.occurredAt);
  }, [snapshot]);

  const activeAccounts = useMemo(
    () => snapshot.accounts.filter((a) => !a.isArchived),
    [snapshot.accounts]
  );

  const now = useNow(visible);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [actualAmountInput, setActualAmountInput] = useState('');
  const [receiveAccountId, setReceiveAccountId] = useState('');
  const [settleDateInput, setSettleDateInput] = useState(() => formatDateInput(Date.now()));
  const [note, setNote] = useState('');
  const [toast, setToast] = useState<{ text: string; type: 'info' | 'error' | 'success' } | null>(
    null
  );

  const showToast = (text: string, type: 'info' | 'error' | 'success' = 'info') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 2400);
  };

  // 打开弹窗时在渲染期重置为初始状态（不经过 effect，首帧即为重置后的状态）
  const [appliedVisible, setAppliedVisible] = useState<boolean | null>(null);
  if (appliedVisible !== visible) {
    setAppliedVisible(visible);
    if (visible) {
      setSelectedIds([]);
      setActualAmountInput('');
      const defaultDebit =
        activeAccounts.find((a) => a.subType === 'debit_card')?.id ??
        activeAccounts[0]?.id ??
        '';
      setReceiveAccountId(defaultDebit);
      setSettleDateInput(formatDateInput(now));
      setNote('');
      setToast(null);
    }
  }

  const selectedTotalPrincipal = useMemo(() => {
    const idSet = new Set(selectedIds);
    return pendingItems
      .filter((i) => idSet.has(i.tx.id))
      .reduce((sum, i) => sum + i.netPending, 0);
  }, [pendingItems, selectedIds]);

  // 勾选变化时自动同步默认实收金额
  const updateSelection = (nextIds: string[]) => {
    setSelectedIds(nextIds);
    const idSet = new Set(nextIds);
    const sum = pendingItems
      .filter((i) => idSet.has(i.tx.id))
      .reduce((acc, i) => acc + i.netPending, 0);
    setActualAmountInput(sum > 0 ? centsToPlainInput(sum) : '');
  };

  const toggleItem = (id: string) => {
    if (selectedIds.includes(id)) {
      updateSelection(selectedIds.filter((x) => x !== id));
    } else {
      updateSelection([...selectedIds, id]);
    }
  };

  const toggleSelectAll = () => {
    if (selectedIds.length === pendingItems.length) {
      updateSelection([]);
    } else {
      updateSelection(pendingItems.map((i) => i.tx.id));
    }
  };

  const actualCents = yuanToCents(actualAmountInput || '0');
  const diffCents =
    !Number.isNaN(actualCents) && selectedIds.length > 0
      ? actualCents - selectedTotalPrincipal
      : 0;

  const handleSettle = () => {
    if (selectedIds.length === 0) {
      showToast('请先勾选需要核销的待报销账单', 'error');
      return;
    }
    if (Number.isNaN(actualCents) || actualCents < 0) {
      showToast('请输入有效的实收报销金额', 'error');
      return;
    }
    try {
      const occurredAt = parseDateInputToTimestamp(settleDateInput, Date.now());
      ledgerActions.settleReimbursements({
        expenseIds: selectedIds,
        actualReceivedAmount: actualCents,
        receiveAccountId,
        occurredAt,
        note: note.trim() || undefined,
      });
      onSettled?.(`已核销 ${selectedIds.length} 笔报销单，入账 ¥${formatCents(actualCents)}`);
      onClose();
    } catch (err: any) {
      showToast(err?.message || '报销核销失败', 'error');
    }
  };

  return (
    <Modal visible={visible} animationType="fade" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.title}>待报销管理与批量核销</Text>
            <Pressable onPress={onClose}>
              <Text style={styles.closeText}>关闭</Text>
            </Pressable>
          </View>

          <ToastBanner message={toast?.text ?? null} type={toast?.type} />

          <ScrollView
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {pendingItems.length === 0 ? (
              <View style={styles.emptyBox}>
                <Text style={{ fontSize: 34, marginBottom: 8 }}>🎉</Text>
                <Text style={styles.emptyTitle}>当前没有待报销垫付账单</Text>
                <Text style={styles.emptySub}>
                  在「记一笔 ➔ 支出」时点亮「🧾 可报销」，该笔垫付就会出现在这里供后续批量回款核销。
                </Text>
              </View>
            ) : (
              <>
                <View style={styles.selectBar}>
                  <Text style={styles.selectSummary}>
                    共 {pendingItems.length} 笔待报销 · 已选 {selectedIds.length} 笔
                  </Text>
                  <Pressable onPress={toggleSelectAll}>
                    <Text style={styles.selectAllBtn}>
                      {selectedIds.length === pendingItems.length ? '取消全选' : '全选'}
                    </Text>
                  </Pressable>
                </View>

                <View style={styles.listCard}>
                  {pendingItems.map(({ tx, netPending }) => {
                    const checked = selectedIds.includes(tx.id);
                    const cat = getCategoryDisplayPath(snapshot.categories, tx.categoryId);
                    const acc = snapshot.accounts.find((a) => a.id === tx.accountId);
                    return (
                      <Pressable
                        key={tx.id}
                        style={[styles.itemRow, checked && styles.itemRowChecked]}
                        onPress={() => toggleItem(tx.id)}
                      >
                        <View style={[styles.checkbox, checked && styles.checkboxChecked]}>
                          {checked && <Text style={styles.checkmark}>✓</Text>}
                        </View>
                        <View style={styles.itemMeta}>
                          <Text style={styles.itemTitle}>
                            {cat.icon} {cat.label}
                          </Text>
                          <Text style={styles.itemSub}>
                            {formatDateInput(tx.occurredAt)} · {acc?.name ?? '账户'}
                            {tx.note ? ` · ${tx.note}` : ''}
                          </Text>
                        </View>
                        <Text style={styles.itemAmount}>¥{formatCents(netPending)}</Text>
                      </Pressable>
                    );
                  })}
                </View>

                {selectedIds.length > 0 && (
                  <View style={styles.settleFormCard}>
                    <View style={styles.principalRow}>
                      <Text style={styles.principalLabel}>已勾选垫付本金合计</Text>
                      <Text style={styles.principalVal}>
                        ¥{formatCents(selectedTotalPrincipal)}
                      </Text>
                    </View>

                    <Text style={styles.fieldLabel}>实际报销到账金额 (元)</Text>
                    <TextInput
                      style={styles.input}
                      value={actualAmountInput}
                      onChangeText={setActualAmountInput}
                      keyboardType="decimal-pad"
                      placeholder="0.00"
                      placeholderTextColor={COLORS.textMuted}
                    />

                    {diffCents !== 0 ? (
                      <View
                        style={[
                          styles.diffNotice,
                          {
                            backgroundColor:
                              diffCents > 0 ? COLORS.incomeSoft : COLORS.expenseSoft,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.diffNoticeText,
                            { color: diffCents > 0 ? COLORS.income : COLORS.expense },
                          ]}
                        >
                          {diffCents > 0
                            ? `比垫付多报 ¥${formatCents(diffCents)}，盈余部分将自动计入到账月收入`
                            : `比垫付少报 ¥${formatCents(Math.abs(diffCents))}，差额将自动计入到账月个人支出`}
                        </Text>
                      </View>
                    ) : (
                      <Text style={styles.equalHint}>
                        与垫付金额一致，核销后不产生额外个人收支
                      </Text>
                    )}

                    <Text style={styles.fieldLabel}>收款入账账户</Text>
                    <View style={styles.accChips}>
                      {activeAccounts.map((acc) => (
                        <Pressable
                          key={acc.id}
                          style={[
                            styles.accChip,
                            receiveAccountId === acc.id && styles.accChipActive,
                          ]}
                          onPress={() => setReceiveAccountId(acc.id)}
                        >
                          <Text
                            style={[
                              styles.accChipText,
                              receiveAccountId === acc.id && styles.accChipTextActive,
                            ]}
                          >
                            {acc.icon} {acc.name}
                          </Text>
                        </Pressable>
                      ))}
                    </View>

                    <Text style={styles.fieldLabel}>报销到账日期</Text>
                    <TextInput
                      style={styles.input}
                      value={settleDateInput}
                      onChangeText={setSettleDateInput}
                      placeholder="YYYY-MM-DD"
                      placeholderTextColor={COLORS.textMuted}
                    />

                    <Text style={styles.fieldLabel}>备注（可选）</Text>
                    <TextInput
                      style={styles.input}
                      value={note}
                      onChangeText={setNote}
                      placeholder="例如：12月差旅费报销打款"
                      placeholderTextColor={COLORS.textMuted}
                    />

                    <Pressable style={styles.submitBtn} onPress={handleSettle}>
                      <Text style={styles.submitBtnText}>
                        确认核销入账 (+¥{formatCents(Math.max(0, actualCents || 0))})
                      </Text>
                    </Pressable>
                  </View>
                )}
              </>
            )}
          </ScrollView>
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
  sheet: {
    backgroundColor: COLORS.bgCanvas,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: '90%',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: COLORS.bgCard,
    paddingHorizontal: 18,
    paddingVertical: 15,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  title: {
    fontSize: 17,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  closeText: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 36,
    gap: 12,
  },
  emptyBox: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 18,
    padding: 28,
    alignItems: 'center',
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  emptySub: {
    fontSize: 13,
    lineHeight: 19,
    color: COLORS.textSecondary,
    textAlign: 'center',
    marginTop: 8,
  },
  selectBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 4,
  },
  selectSummary: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  selectAllBtn: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.accent,
  },
  listCard: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 16,
    overflow: 'hidden',
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 13,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  itemRowChecked: {
    backgroundColor: '#FFFBEB',
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 7,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
    backgroundColor: COLORS.bgCard,
  },
  checkboxChecked: {
    backgroundColor: COLORS.reimburse,
    borderColor: COLORS.reimburse,
  },
  checkmark: {
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.textInverse,
  },
  itemMeta: {
    flex: 1,
    marginRight: 8,
  },
  itemTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  itemSub: {
    fontSize: 12,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  itemAmount: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.reimburse,
  },
  settleFormCard: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 18,
    padding: 16,
  },
  principalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  principalLabel: {
    fontSize: 13,
    color: COLORS.textSecondary,
    fontWeight: '600',
  },
  principalVal: {
    fontSize: 17,
    fontWeight: '800',
    color: COLORS.reimburse,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textSecondary,
    marginTop: 12,
    marginBottom: 6,
  },
  input: {
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingHorizontal: 13,
    paddingVertical: 10,
    fontSize: 15,
    color: COLORS.textPrimary,
  },
  diffNotice: {
    marginTop: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 9,
  },
  diffNoticeText: {
    fontSize: 12,
    fontWeight: '600',
  },
  equalHint: {
    fontSize: 12,
    color: COLORS.textMuted,
    marginTop: 6,
  },
  accChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  accChip: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: COLORS.primarySoft,
  },
  accChipActive: {
    backgroundColor: COLORS.primary,
  },
  accChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  accChipTextActive: {
    color: COLORS.textInverse,
  },
  submitBtn: {
    marginTop: 18,
    backgroundColor: COLORS.primary,
    paddingVertical: 13,
    borderRadius: 13,
    alignItems: 'center',
  },
  submitBtnText: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textInverse,
  },
});
