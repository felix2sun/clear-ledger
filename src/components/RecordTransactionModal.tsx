import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { COLORS, PRESET_TAG_COLORS } from '../constants/theme';
import { useNow } from '../hooks/useNow';
import {
  getCategoryDisplayPath,
  getTransactionLedgerId,
  resolveWritableLedgerId,
} from '../engine/ledgerEngine';
import { ParsedReceiptDraft } from '../ocr/receiptParser';
import { ledgerActions } from '../store/ledgerStore';
import { Category, LedgerSnapshot, Transaction } from '../types/ledger';
import { formatDateTimePill } from '../utils/date';
import {
  centsToPlainInput,
  evaluateAmountExpression,
  formatCents,
  yuanToCents,
} from '../utils/money';
import { CalculatorKeypad } from './CalculatorKeypad';
import { ToastBanner } from './ConfirmDialog';
import { DateTimePickerModal } from './DateTimePickerModal';
import { QuickModal } from './QuickModal';

export type RecordTabType = 'expense' | 'income' | 'transfer';

export interface RecordTransactionModalProps {
  visible: boolean;
  snapshot: LedgerSnapshot;
  editingTransaction?: Transaction | null;
  prefillDraft?: ParsedReceiptDraft | null;
  /** 新建账单时的默认发生时间（如从首页日历点击某天） */
  initialOccurredAt?: number | null;
  /** 新建账单时的默认选中账户（如从账户流水明细页点击记一笔） */
  initialAccountId?: string | null;
  onTriggerOcr?: () => void;
  onClose: () => void;
  onSaved?: (message: string) => void;
}

export function RecordTransactionModal({
  visible,
  snapshot,
  editingTransaction = null,
  prefillDraft = null,
  initialOccurredAt = null,
  initialAccountId = null,
  onTriggerOcr,
  onClose,
  onSaved,
}: RecordTransactionModalProps) {
  const insets = useSafeAreaInsets();
  const now = useNow(visible);
  const activeAccounts = useMemo(
    () => snapshot.accounts.filter((a) => !a.isArchived && !a.isHidden),
    [snapshot.accounts]
  );

  // 账户选择器分组：与资产页一致，分为「资产账户」「信用 / 负债账户」
  const groupedAccounts = useMemo(
    () =>
      [
        { subType: 'asset', label: '资产账户', icon: '💰', kind: 'asset' as const },
        { subType: 'liability', label: '信用 / 负债账户', icon: '💳', kind: 'liability' as const },
      ]
        .map((g) => ({ ...g, accounts: activeAccounts.filter((a) => a.kind === g.kind) }))
        .filter((g) => g.accounts.length > 0),
    [activeAccounts]
  );

  const activeLedgers = useMemo(
    () => (snapshot.ledgers ?? []).filter((l) => !l.isArchived),
    [snapshot.ledgers]
  );

  const activeTags = useMemo(
    () => snapshot.tags.filter((t) => !t.isArchived),
    [snapshot.tags]
  );

  const [tab, setTab] = useState<RecordTabType>('expense');
  const [selectedLedgerId, setSelectedLedgerId] = useState<string>('');
  const [showLedgerPicker, setShowLedgerPicker] = useState(false);
  const [expression, setExpression] = useState('');
  const [keypadVisible, setKeypadVisible] = useState(false);

  const [selectedPrimaryCatId, setSelectedPrimaryCatId] = useState<string | null>(null);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);

  const [accountId, setAccountId] = useState<string>('');
  const [toAccountId, setToAccountId] = useState<string>('');
  const [feeInput, setFeeInput] = useState<string>('');
  const [showFeeInput, setShowFeeInput] = useState(false);

  const [occurredAt, setOccurredAt] = useState<number>(() => Date.now());
  const [showDateTimePicker, setShowDateTimePicker] = useState(false);
  const [showAccountPicker, setShowAccountPicker] = useState<'main' | 'to' | null>(null);

  const [reimbursable, setReimbursable] = useState(false);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [merchant, setMerchant] = useState('');
  const [showMerchantPicker, setShowMerchantPicker] = useState(false);
  const [showQuickTagInput, setShowQuickTagInput] = useState(false);
  const [quickTagName, setQuickTagName] = useState('');
  const [note, setNote] = useState('');
  const middleScrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);

  const [toast, setToast] = useState<{ text: string; type: 'info' | 'error' | 'success' } | null>(
    null
  );

  const showToast = (text: string, type: 'info' | 'error' | 'success' = 'info') => {
    setToast({ text, type });
  };

  // 任意来源触发的 toast（包含渲染期 prefillDraft 自动提示）均在 2.4 秒后自动消失
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2400);
    return () => clearTimeout(timer);
  }, [toast]);

  const dismissKeypad = () => {
    if (keypadVisible) {
      setKeypadVisible(false);
    }
  };

  const openKeypad = () => {
    Keyboard.dismiss();
    setKeypadVisible(true);
  };

  // 当前收支类型的可用一级分类
  const primaryCategories = useMemo(() => {
    return snapshot.categories
      .filter((c) => !c.isArchived && c.type === tab && c.parentId === null)
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }, [snapshot.categories, tab]);

  // 当前选中一级分类下的二级子分类
  const secondaryCategories = useMemo(() => {
    if (!selectedPrimaryCatId) return [];
    return snapshot.categories
      .filter(
        (c) =>
          !c.isArchived &&
          c.type === tab &&
          c.parentId === selectedPrimaryCatId &&
          !c.systemKey
      )
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }, [snapshot.categories, selectedPrimaryCatId, tab]);

  // 初始化或打开弹窗时重置状态（默认收起数字键盘，点击金额时再弹出）。
  // 在渲染期对比上一次的输入并直接重置：不经过 effect，首帧就是重置后的状态，不会先闪一下旧内容
  const [appliedOpenInput, setAppliedOpenInput] = useState<{
    visible: boolean;
    editingTransaction: Transaction | null;
    prefillDraft: ParsedReceiptDraft | null;
    initialOccurredAt: number | null;
    initialAccountId: string | null;
  } | null>(null);
  const openInputChanged =
    !appliedOpenInput ||
    appliedOpenInput.visible !== visible ||
    appliedOpenInput.editingTransaction !== editingTransaction ||
    appliedOpenInput.prefillDraft !== prefillDraft ||
    appliedOpenInput.initialOccurredAt !== initialOccurredAt ||
    appliedOpenInput.initialAccountId !== initialAccountId;
  if (openInputChanged) {
    setAppliedOpenInput({
      visible,
      editingTransaction,
      prefillDraft,
      initialOccurredAt,
      initialAccountId,
    });
  }
  if (openInputChanged && visible) {
    setToast(null);
    setKeypadVisible(false);
    setShowDateTimePicker(false);
    setShowAccountPicker(null);
    setShowLedgerPicker(false);
    setShowMerchantPicker(false);
    setShowQuickTagInput(false);

    const writableLedgerId = editingTransaction
      ? getTransactionLedgerId(editingTransaction)
      : resolveWritableLedgerId(snapshot);
    setSelectedLedgerId(writableLedgerId);

    const defaultAccId =
      (initialAccountId &&
      snapshot.accounts.some((a) => !a.isArchived && a.id === initialAccountId)
        ? initialAccountId
        : snapshot.lastUsedAccountId &&
            activeAccounts.some((a) => a.id === snapshot.lastUsedAccountId)
          ? snapshot.lastUsedAccountId
          : activeAccounts[0]?.id) ?? '';

    const secondAccId =
      activeAccounts.find((a) => a.id !== defaultAccId)?.id ?? defaultAccId;

    if (editingTransaction) {
      const tx = editingTransaction;
      if (tx.type === 'expense' || tx.type === 'income' || tx.type === 'transfer') {
        setTab(tx.type);
      } else {
        setTab('expense');
      }
      setExpression(centsToPlainInput(Math.abs(tx.amount)));
      setAccountId(tx.accountId);
      setToAccountId(tx.toAccountId ?? secondAccId);
      setFeeInput(tx.feeAmount > 0 ? centsToPlainInput(tx.feeAmount) : '');
      setShowFeeInput(tx.feeAmount > 0);
      setOccurredAt(tx.occurredAt);
      setReimbursable(tx.reimbursableStatus === 'pending');
      setSelectedTagIds([...tx.tagIds]);
      setMerchant(tx.merchant ?? '');
      setNote(tx.note);

      const editCat = tx.categoryId
        ? snapshot.categories.find((c) => c.id === tx.categoryId)
        : undefined;
      setSelectedPrimaryCatId(editCat ? editCat.parentId ?? editCat.id : null);
      setSelectedCategoryId(editCat ? editCat.id : null);
    } else if (prefillDraft) {
      setTab(prefillDraft.type);
      setExpression(prefillDraft.amount > 0 ? centsToPlainInput(prefillDraft.amount) : '');
      setAccountId(prefillDraft.accountId || defaultAccId);
      setToAccountId(prefillDraft.toAccountId || secondAccId);
      setFeeInput(prefillDraft.feeAmount > 0 ? centsToPlainInput(prefillDraft.feeAmount) : '');
      setShowFeeInput(prefillDraft.feeAmount > 0);
      setOccurredAt(prefillDraft.occurredAt || now);
      setReimbursable(false);
      setSelectedTagIds([]);
      setMerchant('');
      setNote(prefillDraft.note || '');

      if (prefillDraft.categoryId) {
        const cat = snapshot.categories.find((c) => c.id === prefillDraft.categoryId);
        if (cat) {
          setSelectedPrimaryCatId(cat.parentId ?? cat.id);
          setSelectedCategoryId(cat.id);
        }
      } else if (prefillDraft.type !== 'transfer') {
        const fallbackCat = snapshot.categories.find(
          (c) => !c.isArchived && c.type === prefillDraft.type && c.parentId === null
        );
        setSelectedPrimaryCatId(fallbackCat?.id ?? null);
        setSelectedCategoryId(fallbackCat?.id ?? null);
      } else {
        setSelectedPrimaryCatId(null);
        setSelectedCategoryId(null);
      }

      if (prefillDraft.amount <= 0) {
        setKeypadVisible(true);
        setToast({ text: '截图未识别到清晰金额，请点击补充金额', type: 'info' });
      } else {
        setToast({ text: '✨ 已从截图自动提取，核对无误后点击完成', type: 'success' });
      }
    } else {
      setTab('expense');
      setExpression('');
      setAccountId(defaultAccId);
      setToAccountId(secondAccId);
      setFeeInput('');
      setShowFeeInput(false);
      setOccurredAt(initialOccurredAt ?? now);
      setReimbursable(false);
      setSelectedTagIds([]);
      setMerchant('');
      setNote('');

      const firstExp = snapshot.categories.find(
        (c) => !c.isArchived && c.type === 'expense' && c.parentId === null
      );
      setSelectedPrimaryCatId(firstExp?.id ?? null);
      setSelectedCategoryId(firstExp?.id ?? null);
    }
  }

  // 切换支出 / 收入 / 转账 Tab
  const handleSwitchTab = (nextTab: RecordTabType) => {
    dismissKeypad();
    if (editingTransaction) return;
    setTab(nextTab);
    if (nextTab === 'expense' || nextTab === 'income') {
      const firstCat = snapshot.categories.find(
        (c) => !c.isArchived && c.type === nextTab && c.parentId === null
      );
      setSelectedPrimaryCatId(firstCat?.id ?? null);
      setSelectedCategoryId(firstCat?.id ?? null);
    } else {
      // 转账分类可选，默认不分类
      setSelectedPrimaryCatId(null);
      setSelectedCategoryId(null);
    }
    if (nextTab !== 'expense') {
      setReimbursable(false);
    }
  };

  const handleSelectPrimaryCategory = (cat: Category) => {
    dismissKeypad();
    // 转账分类可再次点击取消
    if (tab === 'transfer' && selectedPrimaryCatId === cat.id) {
      setSelectedPrimaryCatId(null);
      setSelectedCategoryId(null);
      return;
    }
    setSelectedPrimaryCatId(cat.id);
    setSelectedCategoryId(cat.id);
  };

  const evalInfo = evaluateAmountExpression(expression);

  const accentColor =
    tab === 'income'
      ? COLORS.income
      : tab === 'expense'
        ? COLORS.expense
        : COLORS.primary;

  const mainAccount = snapshot.accounts.find((a) => a.id === accountId);
  const targetAccount = snapshot.accounts.find((a) => a.id === toAccountId);

  const currentCatDisplay = useMemo(
    () => getCategoryDisplayPath(snapshot.categories, selectedCategoryId),
    [snapshot.categories, selectedCategoryId]
  );

  const handleQuickCreateTag = () => {
    const trimmed = quickTagName.trim().replace(/^#/, '');
    if (!trimmed) return;
    try {
      const color = PRESET_TAG_COLORS[activeTags.length % PRESET_TAG_COLORS.length]!;
      ledgerActions.saveTag({ name: trimmed, color });
      setQuickTagName('');
      setShowQuickTagInput(false);
    } catch (err: any) {
      showToast(err?.message || '添加标签失败', 'error');
    }
  };

  const handleSubmit = (keepOpen: boolean) => {
    if (!evalInfo.isValid || evalInfo.valueCents <= 0) {
      openKeypad();
      showToast('请输入大于 0 的金额', 'error');
      return;
    }

    try {
      if (editingTransaction) {
        const feeCents = tab === 'transfer' ? Math.max(0, yuanToCents(feeInput || '0')) : 0;
        if (Number.isNaN(feeCents)) {
          showToast('手续费格式不正确', 'error');
          return;
        }
        ledgerActions.updateTransaction({
          id: editingTransaction.id,
          ledgerId: selectedLedgerId,
          amount: evalInfo.valueCents,
          feeAmount: feeCents,
          accountId,
          toAccountId: tab === 'transfer' ? toAccountId : null,
          categoryId: selectedCategoryId,
          occurredAt,
          merchant,
          note,
          tagIds: selectedTagIds,
          reimbursable: tab === 'expense' ? reimbursable : false,
        });
        onSaved?.('账单修改已保存');
        onClose();
        return;
      }

      if (tab === 'transfer') {
        const feeCents = Math.max(0, yuanToCents(feeInput || '0'));
        if (Number.isNaN(feeCents)) {
          showToast('请输入有效的手续费金额', 'error');
          return;
        }
        ledgerActions.createTransfer({
          ledgerId: selectedLedgerId,
          amount: evalInfo.valueCents,
          feeAmount: feeCents,
          fromAccountId: accountId,
          toAccountId,
          categoryId: selectedCategoryId,
          occurredAt,
          merchant,
          note,
          tagIds: selectedTagIds,
        });
      } else {
        if (!selectedCategoryId) {
          showToast('请选择分类', 'error');
          return;
        }
        ledgerActions.createExpenseOrIncome({
          ledgerId: selectedLedgerId,
          type: tab,
          amount: evalInfo.valueCents,
          accountId,
          categoryId: selectedCategoryId,
          occurredAt,
          merchant,
          note,
          tagIds: selectedTagIds,
          reimbursable: tab === 'expense' ? reimbursable : false,
        });
        if (merchant.trim()) {
          ledgerActions.learnMerchantCategory(merchant.trim(), selectedCategoryId);
        } else if (prefillDraft?.merchant) {
          ledgerActions.learnMerchantCategory(prefillDraft.merchant, selectedCategoryId);
        }
      }

      const savedFormatted = formatCents(evalInfo.valueCents, { showSymbol: true });
      if (keepOpen) {
        setExpression('');
        setMerchant('');
        setShowMerchantPicker(false);
        setNote('');
        setFeeInput('');
        showToast(`已记一笔 ${savedFormatted}，可继续输入`, 'success');
      } else {
        onSaved?.(`已记录 ${savedFormatted}`);
        onClose();
      }
    } catch (err: any) {
      showToast(err?.message || '记账失败', 'error');
    }
  };

  const parsedFeePreview = Math.max(0, yuanToCents(feeInput || '0') || 0);

  return (
    <QuickModal
      visible={visible}
      onRequestClose={onClose}
      openDuration={220}
      closeDuration={160}
      contentStyle={styles.sheetWrap}
      onBackdropPress={() => {
        if (keypadVisible) {
          setKeypadVisible(false);
        } else {
          onClose();
        }
      }}
      overlay={
        <DateTimePickerModal
          inline
          visible={showDateTimePicker}
          value={occurredAt}
          accentColor={accentColor}
          onConfirm={(ts) => {
            setOccurredAt(ts);
            setShowDateTimePicker(false);
          }}
          onClose={() => setShowDateTimePicker(false)}
        />
      }
    >
        <View style={styles.sheet}>
          {/* 顶部栏：关闭 + 支出/收入/转账分段（点击顶部任意处收起数字键盘） */}
          <View
            style={styles.topBar}
            onStartShouldSetResponderCapture={() => {
              dismissKeypad();
              return false;
            }}
          >
            <Pressable style={styles.closeBtn} onPress={onClose}>
              <Text style={styles.closeText}>取消</Text>
            </Pressable>

            {editingTransaction &&
            (editingTransaction.type === 'refund' ||
              editingTransaction.type === 'balance_adjustment') ? (
              <Text style={styles.editingSpecialTitle}>
                {editingTransaction.type === 'refund' ? '编辑退款记录' : '编辑平账记录'}
              </Text>
            ) : (
              <View style={styles.typeTabs}>
                {(
                  [
                    { key: 'expense', label: '支出' },
                    { key: 'income', label: '收入' },
                    { key: 'transfer', label: '转账' },
                  ] as const
                ).map((item) => {
                  const active = tab === item.key;
                  const disabled = Boolean(editingTransaction && tab !== item.key);
                  return (
                    <Pressable
                      key={item.key}
                      disabled={disabled}
                      style={[
                        styles.typeTabBtn,
                        active && { backgroundColor: COLORS.bgCard },
                        disabled && { opacity: 0.4 },
                      ]}
                      onPress={() => handleSwitchTab(item.key)}
                    >
                      <Text
                        style={[
                          styles.typeTabText,
                          active && {
                            color:
                              item.key === 'income'
                                ? COLORS.income
                                : item.key === 'expense'
                                  ? COLORS.expense
                                  : COLORS.textPrimary,
                            fontWeight: '700',
                          },
                        ]}
                      >
                        {item.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            )}

            {!editingTransaction && onTriggerOcr ? (
              <Pressable
                style={styles.ocrHeaderBtn}
                onPress={() => {
                  dismissKeypad();
                  onTriggerOcr();
                }}
              >
                <Text style={styles.ocrHeaderBtnText} numberOfLines={1}>
                  📷 识图
                </Text>
              </Pressable>
            ) : (
              <View style={{ width: 52 }} />
            )}
          </View>

          <ToastBanner message={toast?.text ?? null} type={toast?.type} />

          {/* 金额与分类实时回显头卡：左侧点击收起键盘，右侧点击金额弹出数字键盘 */}
          <View style={styles.amountHeader}>
            <Pressable style={styles.amountHeaderLeft} onPress={dismissKeypad}>
              <View style={[styles.selectedIconBubble, { backgroundColor: `${accentColor}15` }]}>
                <Text style={{ fontSize: 18 }}>
                  {tab === 'transfer'
                    ? selectedCategoryId
                      ? currentCatDisplay.icon
                      : '⇄'
                    : currentCatDisplay.icon}
                </Text>
              </View>
              <View style={{ flexShrink: 1 }}>
                <Text style={styles.selectedCatTitle} numberOfLines={1}>
                  {tab === 'transfer'
                    ? `${mainAccount?.name ?? '转出'} ➔ ${targetAccount?.name ?? '转入'}`
                    : editingTransaction?.type === 'refund'
                      ? '订单退款'
                      : currentCatDisplay.label}
                </Text>
                {tab === 'transfer' && selectedCategoryId && (
                  <Text style={styles.selectedCatHint}>{currentCatDisplay.label}</Text>
                )}
                {tab !== 'transfer' && !currentCatDisplay.secondary && selectedPrimaryCatId && (
                  <Text style={styles.selectedCatHint}>可直接保存，也可点选二级分类</Text>
                )}
              </View>
            </Pressable>

            <Pressable
              style={[
                styles.amountTriggerBox,
                keypadVisible
                  ? { borderColor: accentColor, backgroundColor: COLORS.bgCard }
                  : { borderColor: COLORS.border, backgroundColor: COLORS.bgCard },
              ]}
              onPress={openKeypad}
            >
              <Text
                style={[
                  styles.amountExpressionText,
                  { color: expression ? accentColor : COLORS.textMuted },
                ]}
                numberOfLines={1}
              >
                {expression
                  ? `${tab === 'income' ? '+' : tab === 'expense' ? '-' : ''}¥${expression}`
                  : '¥0.00'}
              </Text>
              {evalInfo.hasOperator ? (
                <Text style={styles.evalSubText}>= ¥{evalInfo.formattedPreview}</Text>
              ) : !keypadVisible && !expression ? (
                <Text style={styles.tapToInputHint}>点击输入金额</Text>
              ) : null}
            </Pressable>
          </View>

          {/* 中部可滚动内容：点击或滑动任意非金额区域均自动收起数字键盘，且不拦截原生滚动手势 */}
          <View
            style={styles.middleWrap}
            onStartShouldSetResponderCapture={() => {
              dismissKeypad();
              return false;
            }}
          >
            <ScrollView
              ref={middleScrollRef}
              style={styles.middleScroll}
              contentContainerStyle={styles.middleContent}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              onScrollBeginDrag={dismissKeypad}
            >
              <View style={styles.middleInnerPressable}>
              {tab === 'transfer' ? (
                <View style={styles.transferBox}>
                  <View style={styles.transferRow}>
                    <Pressable
                      style={styles.transferAccCard}
                      onPress={() => {
                        dismissKeypad();
                        setShowAccountPicker(showAccountPicker === 'main' ? null : 'main');
                      }}
                    >
                      <Text style={styles.transferRoleLabel}>转出账户</Text>
                      <Text style={styles.transferAccName}>
                        {mainAccount ? `${mainAccount.icon} ${mainAccount.name}` : '请选择'}
                      </Text>
                      {mainAccount && (
                        <Text style={styles.transferAccBal}>
                          当前 {formatCents(mainAccount.currentBalance, { showSymbol: true })}
                        </Text>
                      )}
                    </Pressable>

                    <Pressable
                      style={styles.swapBtn}
                      onPress={() => {
                        dismissKeypad();
                        const prevFrom = accountId;
                        setAccountId(toAccountId);
                        setToAccountId(prevFrom);
                      }}
                    >
                      <Text style={styles.swapBtnText}>⇄</Text>
                    </Pressable>

                    <Pressable
                      style={styles.transferAccCard}
                      onPress={() => {
                        dismissKeypad();
                        setShowAccountPicker(showAccountPicker === 'to' ? null : 'to');
                      }}
                    >
                      <Text style={styles.transferRoleLabel}>转入账户</Text>
                      <Text style={styles.transferAccName}>
                        {targetAccount ? `${targetAccount.icon} ${targetAccount.name}` : '请选择'}
                      </Text>
                      {targetAccount && (
                        <Text style={styles.transferAccBal}>
                          {targetAccount.kind === 'liability' && targetAccount.currentBalance < 0
                            ? `欠款 ¥${formatCents(Math.abs(targetAccount.currentBalance))}`
                            : `当前 ${formatCents(targetAccount.currentBalance, { showSymbol: true })}`}
                        </Text>
                      )}
                    </Pressable>
                  </View>

                  {/* 转账手续费可选栏 */}
                  <View style={styles.feeSection}>
                    {!showFeeInput ? (
                      <Pressable
                        style={styles.addFeeBtn}
                        onPress={() => {
                          dismissKeypad();
                          setShowFeeInput(true);
                        }}
                      >
                        <Text style={styles.addFeeBtnText}>
                          + 添加转账/提现手续费（默认免手续费）
                        </Text>
                      </Pressable>
                    ) : (
                      <View style={styles.feeInputRow}>
                        <Text style={styles.feeLabel}>手续费 (元)：</Text>
                        <TextInput
                          style={styles.feeInput}
                          value={feeInput}
                          onFocus={dismissKeypad}
                          onChangeText={setFeeInput}
                          keyboardType="decimal-pad"
                          placeholder="0.00"
                          placeholderTextColor={COLORS.textMuted}
                        />
                        <Pressable
                          onPress={() => {
                            dismissKeypad();
                            setFeeInput('');
                            setShowFeeInput(false);
                          }}
                        >
                          <Text style={styles.clearFeeText}>免手续费</Text>
                        </Pressable>
                      </View>
                    )}
                    {parsedFeePreview > 0 && evalInfo.valueCents > 0 && (
                      <Text style={styles.feeHintText}>
                        转出账户将合计扣除{' '}
                        {formatCents(evalInfo.valueCents + parsedFeePreview, { showSymbol: true })}
                        ，其中手续费 {formatCents(parsedFeePreview, { showSymbol: true })}{' '}
                        自动计入当月支出
                      </Text>
                    )}
                  </View>
                </View>
              ) : null}
              {(tab !== 'transfer' || primaryCategories.length > 0) &&
                editingTransaction?.type !== 'refund' &&
                editingTransaction?.type !== 'balance_adjustment' && (
                  <View style={styles.categorySection}>
                    {tab === 'transfer' && (
                      <Text style={styles.transferCatTitle}>转账分类（可选，再次点击取消）</Text>
                    )}
                    {/* 紧凑版一级分类网格（每行 4 个，图标与文字横排以减小高度） */}
                    <View style={styles.primaryCatGrid}>
                      {primaryCategories.map((cat) => {
                        const active = selectedPrimaryCatId === cat.id;
                        return (
                          <Pressable
                            key={cat.id}
                            style={[
                              styles.primaryCatItem,
                              active && {
                                backgroundColor: `${accentColor}14`,
                                borderColor: accentColor,
                              },
                            ]}
                            onPress={() => handleSelectPrimaryCategory(cat)}
                          >
                            <Text style={styles.primaryCatIcon}>{cat.icon}</Text>
                            <Text
                              style={[
                                styles.primaryCatName,
                                active && { color: accentColor, fontWeight: '700' },
                              ]}
                              numberOfLines={1}
                            >
                              {cat.name}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>

                    {/* 二级子分类展开胶囊条 */}
                    {secondaryCategories.length > 0 && selectedPrimaryCatId && (
                      <View style={styles.subCatBox}>
                        <View style={styles.subCatWrap}>
                          <Pressable
                            style={[
                              styles.subCatChip,
                              selectedCategoryId === selectedPrimaryCatId && {
                                backgroundColor: accentColor,
                                borderColor: accentColor,
                              },
                            ]}
                            onPress={() => {
                              dismissKeypad();
                              setSelectedCategoryId(selectedPrimaryCatId);
                            }}
                          >
                            <Text
                              style={[
                                styles.subCatChipText,
                                selectedCategoryId === selectedPrimaryCatId && {
                                  color: COLORS.textInverse,
                                },
                              ]}
                            >
                              直接记一级
                            </Text>
                          </Pressable>
                          {secondaryCategories.map((sub) => {
                            const isSubActive = selectedCategoryId === sub.id;
                            return (
                              <Pressable
                                key={sub.id}
                                style={[
                                  styles.subCatChip,
                                  isSubActive && {
                                    backgroundColor: accentColor,
                                    borderColor: accentColor,
                                  },
                                ]}
                                onPress={() => {
                                  dismissKeypad();
                                  setSelectedCategoryId(sub.id);
                                }}
                              >
                                <Text
                                  style={[
                                    styles.subCatChipText,
                                    isSubActive && { color: COLORS.textInverse },
                                  ]}
                                >
                                  {sub.name}
                                </Text>
                              </Pressable>
                            );
                          })}
                        </View>
                      </View>
                    )}
                  </View>
                )}

              {/* 账户就地展开选择器 */}
              {showAccountPicker !== null && (
                <View style={styles.inlinePickerCard}>
                  <Text style={styles.inlinePickerTitle}>
                    选择{showAccountPicker === 'to' ? '转入账户' : '账户'}
                  </Text>
                  {groupedAccounts.map((group) => (
                  <View key={group.subType} style={styles.accGroup}>
                  <Text style={styles.accGroupTitle}>
                    {group.label}
                  </Text>
                  <View style={styles.accountChipsWrap}>
                    {group.accounts.map((acc) => {
                      const currentId = showAccountPicker === 'to' ? toAccountId : accountId;
                      const active = currentId === acc.id;
                      return (
                        <Pressable
                          key={acc.id}
                          style={[styles.accSelectChip, active && styles.accSelectChipActive]}
                          onPress={() => {
                            dismissKeypad();
                            if (showAccountPicker === 'to') {
                              setToAccountId(acc.id);
                            } else {
                              setAccountId(acc.id);
                            }
                            setShowAccountPicker(null);
                          }}
                        >
                          <Text
                            style={[
                              styles.accSelectChipText,
                              active && styles.accSelectChipTextActive,
                            ]}
                          >
                            {acc.icon} {acc.name}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  </View>
                  ))}
                </View>
              )}

              {/* 账本就地展开选择器（当存在多个账本时） */}
              {showLedgerPicker && activeLedgers.length > 1 && (
                <View style={styles.inlinePickerCard}>
                  <Text style={styles.inlinePickerTitle}>记入哪个账本</Text>
                  <View style={styles.accountChipsWrap}>
                    {activeLedgers.map((book) => {
                      const active = selectedLedgerId === book.id;
                      return (
                        <Pressable
                          key={book.id}
                          style={[styles.accSelectChip, active && styles.accSelectChipActive]}
                          onPress={() => {
                            dismissKeypad();
                            setSelectedLedgerId(book.id);
                            setShowLedgerPicker(false);
                          }}
                        >
                          <Text
                            style={[
                              styles.accSelectChipText,
                              active && styles.accSelectChipTextActive,
                            ]}
                          >
                            {book.icon} {book.name}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              )}

              {/* 商户就地展开选择器 */}
              {showMerchantPicker && (
                <View style={styles.inlinePickerCard}>
                  <Text style={styles.inlinePickerTitle}>选择或输入商户</Text>
                  <View style={styles.merchantInputRow}>
                    <TextInput
                      style={styles.merchantInput}
                      value={merchant}
                      onFocus={dismissKeypad}
                      onChangeText={setMerchant}
                      placeholder="输入商户名，如 瑞幸咖啡、盒马..."
                      placeholderTextColor={COLORS.textMuted}
                    />
                    {merchant.trim().length > 0 && (
                      <Pressable
                        style={styles.merchantClearBtn}
                        onPress={() => setMerchant('')}
                      >
                        <Text style={styles.merchantClearText}>清空</Text>
                      </Pressable>
                    )}
                  </View>
                  {(snapshot.merchants ?? []).filter((m) => !m.isArchived).length > 0 && (
                    <View style={[styles.accountChipsWrap, { marginTop: 8 }]}>
                      {(snapshot.merchants ?? [])
                        .filter((m) => !m.isArchived)
                        .map((m) => {
                          const active = merchant.trim() === m.name;
                          return (
                            <Pressable
                              key={m.id}
                              style={[styles.accSelectChip, active && styles.accSelectChipActive]}
                              onPress={() => {
                                dismissKeypad();
                                setMerchant(active ? '' : m.name);
                                setShowMerchantPicker(false);
                              }}
                            >
                              <Text
                                style={[
                                  styles.accSelectChipText,
                                  active && styles.accSelectChipTextActive,
                                ]}
                              >
                                🏪 {m.name}
                              </Text>
                            </Pressable>
                          );
                        })}
                    </View>
                  )}
                </View>
              )}

              {/* 快捷属性条：账本（多账本时显示）、账户、商户、日期时间选择器（精确到时:分）、可报销 */}
              <View style={styles.metaPillsRow}>
                {activeLedgers.length > 1 && (() => {
                  const curBook = activeLedgers.find((l) => l.id === selectedLedgerId);
                  return (
                    <Pressable
                      style={styles.metaPill}
                      onPress={() => {
                        dismissKeypad();
                        setShowLedgerPicker((v) => !v);
                      }}
                    >
                      <Text style={styles.metaPillText}>
                        {curBook ? `${curBook.icon} ${curBook.name}` : '选择账本'} ▾
                      </Text>
                    </Pressable>
                  );
                })()}

                {tab !== 'transfer' && (
                  <Pressable
                    style={styles.metaPill}
                    onPress={() => {
                      dismissKeypad();
                      setShowAccountPicker(showAccountPicker === 'main' ? null : 'main');
                    }}
                  >
                    <Text style={styles.metaPillText}>
                      {mainAccount ? `${mainAccount.icon} ${mainAccount.name}` : '选择账户'} ▾
                    </Text>
                  </Pressable>
                )}

                <Pressable
                  style={[styles.metaPill, merchant.trim() ? styles.merchantPillActive : null]}
                  onPress={() => {
                    dismissKeypad();
                    setShowMerchantPicker((v) => !v);
                  }}
                >
                  <Text
                    style={[
                      styles.metaPillText,
                      merchant.trim() ? styles.merchantPillTextActive : null,
                    ]}
                    numberOfLines={1}
                  >
                    🏪 {merchant.trim() || '商户'} ▾
                  </Text>
                </Pressable>

                <Pressable
                  style={styles.metaPill}
                  onPress={() => {
                    dismissKeypad();
                    Keyboard.dismiss();
                    setShowDateTimePicker(true);
                  }}
                >
                  <Text style={styles.metaPillText}>
                    🕒 {formatDateTimePill(occurredAt)} ▾
                  </Text>
                </Pressable>

                {tab === 'expense' && (
                  <Pressable
                    style={[styles.metaPill, reimbursable && styles.reimbursePillActive]}
                    onPress={() => {
                      dismissKeypad();
                      setReimbursable((v) => !v);
                    }}
                  >
                    <Text
                      style={[
                        styles.metaPillText,
                        reimbursable && { color: COLORS.reimburse, fontWeight: '700' },
                      ]}
                    >
                      {reimbursable ? '✓ 可报销垫付' : '🧾 可报销'}
                    </Text>
                  </Pressable>
                )}
              </View>

              {/* 标签多选栏 */}
              <View style={styles.tagsRow}>
                {activeTags.map((tag) => {
                  const selected = selectedTagIds.includes(tag.id);
                  return (
                    <Pressable
                      key={tag.id}
                      style={[
                        styles.tagChip,
                        selected && {
                          backgroundColor: `${tag.color}18`,
                          borderColor: tag.color,
                        },
                      ]}
                      onPress={() => {
                        dismissKeypad();
                        setSelectedTagIds((prev) =>
                          prev.includes(tag.id)
                            ? prev.filter((id) => id !== tag.id)
                            : [...prev, tag.id]
                        );
                      }}
                    >
                      <Text
                        style={[
                          styles.tagChipText,
                          selected && { color: tag.color, fontWeight: '700' },
                        ]}
                      >
                        #{tag.name}
                      </Text>
                    </Pressable>
                  );
                })}

                {!showQuickTagInput ? (
                  <Pressable
                    style={styles.addTagChip}
                    onPress={() => {
                      dismissKeypad();
                      setShowQuickTagInput(true);
                    }}
                  >
                    <Text style={styles.addTagChipText}>+ 标签</Text>
                  </Pressable>
                ) : (
                  <View style={styles.quickTagBox}>
                    <TextInput
                      style={styles.quickTagInput}
                      value={quickTagName}
                      onFocus={dismissKeypad}
                      onChangeText={setQuickTagName}
                      placeholder="新标签名"
                      placeholderTextColor={COLORS.textMuted}
                      onSubmitEditing={handleQuickCreateTag}
                    />
                    <Pressable
                      style={styles.quickTagSaveBtn}
                      onPress={() => {
                        dismissKeypad();
                        handleQuickCreateTag();
                      }}
                    >
                      <Text style={styles.quickTagSaveText}>添加</Text>
                    </Pressable>
                  </View>
                )}
              </View>

              {/* 备注输入 */}
              <TextInput
                style={styles.noteInput}
                value={note}
                onFocus={() => {
                  dismissKeypad();
                  setTimeout(() => middleScrollRef.current?.scrollToEnd({ animated: true }), 260);
                }}
                onChangeText={setNote}
                placeholder="写点备注（如：和朋友聚餐、双十一凑单...）"
                placeholderTextColor={COLORS.textMuted}
              />
              </View>
            </ScrollView>
          </View>

          {/* 按需弹出的数字键盘 vs 收起时的紧凑保存操作栏 */}
          {keypadVisible ? (
            <CalculatorKeypad
              expression={expression}
              onChangeExpression={setExpression}
              onSubmit={handleSubmit}
              showSaveAnother={!editingTransaction}
              accentColor={accentColor}
              submitLabel={editingTransaction ? '保存修改' : '完成'}
              onCollapse={() => setKeypadVisible(false)}
            />
          ) : (
            <View
              style={[
                styles.collapsedFooter,
                {
                  paddingBottom:
                    Platform.OS === 'web' ? 16 : Math.max(insets.bottom, 12) + 10,
                },
              ]}
            >
              {!editingTransaction && (
                <Pressable
                  style={styles.footerSecondaryBtn}
                  onPress={() => handleSubmit(true)}
                >
                  <Text style={styles.footerSecondaryText}>再记一笔</Text>
                </Pressable>
              )}
              <Pressable
                style={[styles.footerPrimaryBtn, { backgroundColor: accentColor }]}
                onPress={() => handleSubmit(false)}
              >
                <Text style={styles.footerPrimaryText}>
                  {editingTransaction ? '保存修改' : '完成'}
                </Text>
              </Pressable>
            </View>
          )}

        </View>
    </QuickModal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: COLORS.bgOverlay,
    justifyContent: 'flex-end',
  },
  backdropDismiss: {
    flex: 1,
  },
  sheet: {
    backgroundColor: COLORS.bgCard,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    flexShrink: 1,
    overflow: 'hidden',
  },
  sheetWrap: {
    maxHeight: '93%',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  closeBtn: {
    paddingVertical: 6,
    paddingHorizontal: 4,
  },
  closeText: {
    fontSize: 15,
    color: COLORS.textSecondary,
    fontWeight: '500',
  },
  ocrHeaderBtn: {
    backgroundColor: COLORS.accentSoft,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 9,
    flexShrink: 0,
  },
  ocrHeaderBtnText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    color: COLORS.accent,
    paddingRight: 1,
  },
  editingSpecialTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  typeTabs: {
    flexDirection: 'row',
    backgroundColor: COLORS.primarySoft,
    borderRadius: 12,
    padding: 3,
    width: 210,
  },
  typeTabBtn: {
    flex: 1,
    paddingVertical: 6,
    borderRadius: 9,
    alignItems: 'center',
  },
  typeTabText: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  amountHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: COLORS.bgMuted,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
    gap: 10,
  },
  amountHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    flex: 1,
  },
  selectedIconBubble: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selectedCatTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  selectedCatHint: {
    fontSize: 11,
    color: COLORS.textMuted,
    marginTop: 1,
  },
  amountTriggerBox: {
    alignItems: 'flex-end',
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 12,
    borderWidth: 1.5,
    minWidth: 118,
  },
  amountExpressionText: {
    fontSize: 23,
    fontWeight: '800',
  },
  evalSubText: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textSecondary,
    marginTop: 1,
  },
  tapToInputHint: {
    fontSize: 10,
    color: COLORS.textMuted,
    marginTop: 1,
  },
  middleWrap: {
    flexShrink: 1,
  },
  middleScroll: {
    maxHeight: 420,
  },
  middleContent: {
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  middleInnerPressable: {
    gap: 10,
  },
  categorySection: {
    gap: 8,
  },
  primaryCatGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  primaryCatItem: {
    width: '23.3%',
    flexDirection: 'row',
    paddingVertical: 6,
    paddingHorizontal: 5,
    borderRadius: 10,
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  primaryCatIcon: {
    fontSize: 14,
  },
  primaryCatName: {
    fontSize: 12,
    color: COLORS.textSecondary,
    fontWeight: '500',
    flexShrink: 1,
  },
  subCatBox: {
    backgroundColor: COLORS.bgMuted,
    borderRadius: 12,
    padding: 8,
  },
  subCatWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  subCatChip: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: COLORS.bgCard,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  subCatChipText: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  transferBox: {
    gap: 10,
  },
  transferRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  transferAccCard: {
    flex: 1,
    backgroundColor: COLORS.bgMuted,
    borderRadius: 14,
    padding: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  transferRoleLabel: {
    fontSize: 11,
    color: COLORS.textMuted,
    fontWeight: '600',
  },
  transferAccName: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textPrimary,
    marginTop: 4,
  },
  transferAccBal: {
    fontSize: 11,
    color: COLORS.textSecondary,
    marginTop: 3,
  },
  swapBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: COLORS.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swapBtnText: {
    fontSize: 18,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  feeSection: {
    backgroundColor: COLORS.bgMuted,
    borderRadius: 12,
    padding: 10,
  },
  addFeeBtn: {
    paddingVertical: 2,
  },
  addFeeBtnText: {
    fontSize: 12,
    color: COLORS.accent,
    fontWeight: '600',
  },
  feeInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  feeLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  feeInput: {
    flex: 1,
    backgroundColor: COLORS.bgCard,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 14,
    color: COLORS.textPrimary,
  },
  clearFeeText: {
    fontSize: 12,
    color: COLORS.textMuted,
    fontWeight: '600',
  },
  feeHintText: {
    fontSize: 11,
    color: COLORS.textSecondary,
    marginTop: 6,
    lineHeight: 16,
  },
  inlinePickerCard: {
    backgroundColor: COLORS.bgMuted,
    borderRadius: 14,
    padding: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  inlinePickerTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textSecondary,
    marginBottom: 8,
  },
  transferCatTitle: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textMuted,
    marginBottom: 4,
  },
  accGroup: {
    marginBottom: 6,
  },
  accGroupTitle: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textMuted,
    marginBottom: 4,
  },
  accountChipsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  accSelectChip: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: COLORS.bgCard,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  accSelectChipActive: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  accSelectChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  accSelectChipTextActive: {
    color: COLORS.textInverse,
  },
  merchantInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  merchantInput: {
    flex: 1,
    backgroundColor: COLORS.bgCard,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 13,
    color: COLORS.textPrimary,
  },
  merchantClearBtn: {
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  merchantClearText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textMuted,
  },
  merchantPillActive: {
    backgroundColor: COLORS.accentSoft,
    borderColor: COLORS.accent,
  },
  merchantPillTextActive: {
    color: COLORS.accent,
  },
  metaPillsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
  },
  metaPill: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: COLORS.primarySoft,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  reimbursePillActive: {
    backgroundColor: COLORS.reimburseSoft,
    borderColor: '#F59E0B',
  },
  metaPillText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  tagsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 7,
  },
  tagChip: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  tagChipText: {
    fontSize: 12,
    color: COLORS.textSecondary,
    fontWeight: '500',
  },
  addTagChip: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: COLORS.textMuted,
  },
  addTagChipText: {
    fontSize: 12,
    color: COLORS.textSecondary,
    fontWeight: '600',
  },
  quickTagBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  quickTagInput: {
    width: 96,
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
    fontSize: 12,
    color: COLORS.textPrimary,
  },
  quickTagSaveBtn: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  quickTagSaveText: {
    fontSize: 12,
    color: COLORS.textInverse,
    fontWeight: '600',
  },
  noteInput: {
    backgroundColor: COLORS.bgMuted,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13,
    color: COLORS.textPrimary,
  },
  collapsedFooter: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 20,
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
    backgroundColor: COLORS.bgCard,
  },
  footerSecondaryBtn: {
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: COLORS.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footerSecondaryText: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  footerPrimaryBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footerPrimaryText: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textInverse,
  },
});
