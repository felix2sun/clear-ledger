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
import { resolveWritableLedgerId } from '../engine/ledgerEngine';
import { ledgerActions } from '../store/ledgerStore';
import { LedgerSnapshot } from '../types/ledger';
import { centsToPlainInput, formatCents, yuanToCents } from '../utils/money';
import { AutoFocusTextInput, useModalKeyboardPadding } from './AutoFocusTextInput';
import { ToastBanner } from './ConfirmDialog';

export interface BudgetSetupModalProps {
  visible: boolean;
  snapshot: LedgerSnapshot;
  onClose: () => void;
  onSaved?: (msg: string) => void;
}

export function BudgetSetupModal({
  visible,
  snapshot,
  onClose,
  onSaved,
}: BudgetSetupModalProps) {
  const activeLedgers = useMemo(
    () => (snapshot.ledgers ?? []).filter((l) => !l.isArchived),
    [snapshot.ledgers]
  );

  const primaryExpenseCats = useMemo(
    () =>
      snapshot.categories.filter(
        (c) => !c.isArchived && c.type === 'expense' && c.parentId === null && !c.isSystem
      ),
    [snapshot.categories]
  );

  const [targetLedgerId, setTargetLedgerId] = useState<string>('');
  const [totalInput, setTotalInput] = useState<string>('');
  const [catInputs, setCatInputs] = useState<Record<string, string>>({});
  const [toast, setToast] = useState<{ text: string; type: 'info' | 'error' | 'success' } | null>(
    null
  );
  const kb = useModalKeyboardPadding(visible);

  const loadForLedger = (lid: string) => {
    setTargetLedgerId(lid);
    const rules = (snapshot.budgets ?? []).filter((b) => b.ledgerId === lid);
    const totalRule = rules.find((b) => b.primaryCategoryId === null);
    setTotalInput(totalRule && totalRule.monthlyLimit > 0 ? centsToPlainInput(totalRule.monthlyLimit) : '');

    const nextCatMap: Record<string, string> = {};
    for (const cat of primaryExpenseCats) {
      const r = rules.find((b) => b.primaryCategoryId === cat.id);
      nextCatMap[cat.id] = r && r.monthlyLimit > 0 ? centsToPlainInput(r.monthlyLimit) : '';
    }
    setCatInputs(nextCatMap);
  };

  // 打开弹窗时在渲染期载入该账本的预算（不经过 effect，首帧即为初始值）
  const [appliedVisible, setAppliedVisible] = useState<boolean | null>(null);
  if (appliedVisible !== visible) {
    setAppliedVisible(visible);
    if (visible) {
      setToast(null);
      loadForLedger(resolveWritableLedgerId(snapshot));
    }
  }

  const categorySumCents = useMemo(() => {
    let sum = 0;
    for (const val of Object.values(catInputs)) {
      const c = yuanToCents(val || '0');
      if (!Number.isNaN(c) && c > 0) {
        sum += c;
      }
    }
    return sum;
  }, [catInputs]);

  const handleSaveAll = () => {
    const parsedTotal = yuanToCents(totalInput || '0');
    if (Number.isNaN(parsedTotal) || parsedTotal < 0) {
      setToast({ text: '请输入有效的月度总预算金额', type: 'error' });
      return;
    }

    for (const cat of primaryExpenseCats) {
      const raw = catInputs[cat.id] ?? '';
      const c = yuanToCents(raw || '0');
      if (Number.isNaN(c) || c < 0) {
        setToast({ text: `分类「${cat.name}」预算金额格式不正确`, type: 'error' });
        return;
      }
    }

    ledgerActions.upsertBudgetRule({
      ledgerId: targetLedgerId,
      primaryCategoryId: null,
      monthlyLimit: parsedTotal,
    });

    for (const cat of primaryExpenseCats) {
      const raw = catInputs[cat.id] ?? '';
      const c = Math.max(0, yuanToCents(raw || '0') || 0);
      ledgerActions.upsertBudgetRule({
        ledgerId: targetLedgerId,
        primaryCategoryId: cat.id,
        monthlyLimit: c,
      });
    }

    const ledgerName = activeLedgers.find((l) => l.id === targetLedgerId)?.name ?? '账本';
    onSaved?.(`已保存「${ledgerName}」月度预算配置`);
    onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View
        onLayout={kb.onLayout}
        style={[styles.backdrop, kb.paddingBottom > 0 && { paddingBottom: kb.paddingBottom }]}
      >
        <Pressable style={styles.backdropTouch} onPress={onClose} />
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.title}>🎯 月度与分类预算设置</Text>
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
            {activeLedgers.length > 1 && (
              <View style={styles.ledgerPickRow}>
                {activeLedgers.map((l) => (
                  <Pressable
                    key={l.id}
                    style={[
                      styles.ledgerChip,
                      targetLedgerId === l.id && styles.ledgerChipActive,
                    ]}
                    onPress={() => loadForLedger(l.id)}
                  >
                    <Text
                      style={[
                        styles.ledgerChipText,
                        targetLedgerId === l.id && styles.ledgerChipTextActive,
                      ]}
                    >
                      {l.icon} {l.name}
                    </Text>
                  </Pressable>
                ))}
              </View>
            )}

            {/* 月度总预算卡 */}
            <View style={styles.card}>
              <View style={styles.totalTitleRow}>
                <Text style={styles.cardTitle}>月度总预算 (元)</Text>
                {categorySumCents > 0 && (
                  <Pressable
                    onPress={() => setTotalInput(centsToPlainInput(categorySumCents))}
                  >
                    <Text style={styles.sumFillLink}>
                      按分类合计填入 (¥{formatCents(categorySumCents)})
                    </Text>
                  </Pressable>
                )}
              </View>
              <Text style={styles.cardHint}>
                留空或填 0 表示取消总预算限制。达到 80% 时橙色提醒，超过 100% 时红色超支预警。
              </Text>
              <AutoFocusTextInput
                focusWhen={visible}
                style={styles.totalInput}
                value={totalInput}
                onChangeText={setTotalInput}
                keyboardType="decimal-pad"
                placeholder="例如：3000"
                placeholderTextColor={COLORS.textMuted}
              />
            </View>

            {/* 一级分类预算列表 */}
            <View style={styles.card}>
              <Text style={styles.cardTitle}>一级分类月预算（可选）</Text>
              <Text style={styles.cardHint}>为重点控制花销的分类（如餐饮、购物）单独设定月度上限：</Text>

              {primaryExpenseCats.map((cat) => (
                <View key={cat.id} style={styles.catBudgetRow}>
                  <View style={styles.catInfo}>
                    <Text style={{ fontSize: 18 }}>{cat.icon}</Text>
                    <Text style={styles.catName}>{cat.name}</Text>
                  </View>
                  <View style={styles.catInputWrap}>
                    <Text style={styles.yuanPrefix}>¥</Text>
                    <TextInput
                      style={styles.catInput}
                      value={catInputs[cat.id] ?? ''}
                      onChangeText={(v) =>
                        setCatInputs((prev) => ({ ...prev, [cat.id]: v }))
                      }
                      keyboardType="decimal-pad"
                      placeholder="不限"
                      placeholderTextColor={COLORS.textMuted}
                    />
                  </View>
                </View>
              ))}
            </View>
          </ScrollView>

          <View style={styles.footer}>
            <Pressable style={styles.saveBtn} onPress={handleSaveAll}>
              <Text style={styles.saveBtnText}>保存预算配置</Text>
            </Pressable>
          </View>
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
    maxHeight: '90%',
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
  closeText: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  scrollContent: {
    padding: 14,
    paddingBottom: 24,
    gap: 12,
  },
  ledgerPickRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  ledgerChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: COLORS.bgCard,
  },
  ledgerChipActive: {
    backgroundColor: COLORS.primary,
  },
  ledgerChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  ledgerChipTextActive: {
    color: COLORS.textInverse,
  },
  card: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 18,
    padding: 16,
    gap: 10,
  },
  totalTitleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  sumFillLink: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.accent,
  },
  cardHint: {
    fontSize: 12,
    lineHeight: 17,
    color: COLORS.textMuted,
  },
  totalInput: {
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 18,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  catBudgetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
  },
  catInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  catName: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  catInputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    paddingHorizontal: 10,
    width: 130,
  },
  yuanPrefix: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textSecondary,
    marginRight: 4,
  },
  catInput: {
    flex: 1,
    paddingVertical: 7,
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.textPrimary,
    textAlign: 'right',
  },
  footer: {
    backgroundColor: COLORS.bgCard,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 22,
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
  },
  saveBtn: {
    backgroundColor: COLORS.primary,
    paddingVertical: 13,
    borderRadius: 13,
    alignItems: 'center',
  },
  saveBtnText: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textInverse,
  },
});
