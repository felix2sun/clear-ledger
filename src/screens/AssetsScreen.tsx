import React, { useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { AutoFocusTextInput, useModalKeyboardPadding } from '../components/AutoFocusTextInput';
import { ConfirmDialog, ToastBanner } from '../components/ConfirmDialog';
import { COLORS } from '../constants/theme';
import { getAccountTypeMeta, getAccountTypes } from '../engine/v3Engine';
import { computeNetWorthSummary } from '../engine/ledgerEngine';
import { ledgerActions } from '../store/ledgerStore';
import { Account, AccountKind, AccountSubType, LedgerSnapshot } from '../types/ledger';
import { centsToPlainInput, formatCents, yuanToCents } from '../utils/money';

export interface AssetsScreenProps {
  snapshot: LedgerSnapshot;
  onViewAccountTransactions: (accountId: string) => void;
  onOpenReimbursementModal: () => void;
}

const ACCOUNT_ICONS = ['💬', '💙', '💳', '💵', '🏦', '🛍️', '🪙', '🧧', '📈', '🗂️'];

export function AssetsScreen({
  snapshot,
  onViewAccountTransactions,
  onOpenReimbursementModal,
}: AssetsScreenProps) {
  const summary = useMemo(() => computeNetWorthSummary(snapshot), [snapshot]);

  const activeAccounts = useMemo(
    () => snapshot.accounts.filter((a) => !a.isArchived),
    [snapshot.accounts]
  );
  const archivedAccounts = useMemo(
    () => snapshot.accounts.filter((a) => a.isArchived),
    [snapshot.accounts]
  );

  const assetAccounts = useMemo(
    () => activeAccounts.filter((a) => a.kind === 'asset' && !a.isHidden),
    [activeAccounts]
  );
  const liabilityAccounts = useMemo(
    () => activeAccounts.filter((a) => a.kind === 'liability' && !a.isHidden),
    [activeAccounts]
  );
  const hiddenAccounts = useMemo(
    () => activeAccounts.filter((a) => Boolean(a.isHidden)),
    [activeAccounts]
  );

  const pendingCount = useMemo(
    () =>
      snapshot.transactions.filter(
        (t) => t.type === 'expense' && t.reimbursableStatus === 'pending'
      ).length,
    [snapshot.transactions]
  );

  const [selectedAccount, setSelectedAccount] = useState<Account | null>(null);
  const [showActionSheet, setShowActionSheet] = useState(false);

  // 新增 / 编辑账户弹窗状态
  const [showFormModal, setShowFormModal] = useState(false);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [formName, setFormName] = useState('');
  const [formSubType, setFormSubType] = useState<AccountSubType>('ewallet');
  const [formKind, setFormKind] = useState<AccountKind>('asset');
  const [formIcon, setFormIcon] = useState('💳');
  const [formInitialInput, setFormInitialInput] = useState('0');
  const [formIncludeNetWorth, setFormIncludeNetWorth] = useState(true);
  const [formIsHidden, setFormIsHidden] = useState(false);
  const [formBillingDayInput, setFormBillingDayInput] = useState('');
  const [formRepaymentDayInput, setFormRepaymentDayInput] = useState('');

  // 平账弹窗状态
  const [showAdjustModal, setShowAdjustModal] = useState(false);
  const [adjustInput, setAdjustInput] = useState('');
  const [adjustLiabilityIsDebt, setAdjustLiabilityIsDebt] = useState(true);
  const [adjustNote, setAdjustNote] = useState('');

  const [showHidden, setShowHidden] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  // 账户大类折叠/展开状态（默认折叠，点击大类后展开其下的二级账户）
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const kb = useModalKeyboardPadding(showFormModal || showAdjustModal);

  const toggleGroupExpand = (groupKey: string) => {
    setExpandedGroups((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }));
  };
  const [confirmDeleteAcc, setConfirmDeleteAcc] = useState<Account | null>(null);
  const [toastMsg, setToastMsg] = useState<{ text: string; type: 'info' | 'error' | 'success' } | null>(null);

  const showToast = (text: string, type: 'info' | 'error' | 'success' = 'info') => {
    setToastMsg({ text, type });
    setTimeout(() => setToastMsg(null), 2600);
  };

  const accountTypes = useMemo(() => getAccountTypes(snapshot), [snapshot]);

  const buildSubTypeGroups = (accounts: Account[], kind: AccountKind) => {
    const bySubType = new Map<string, Account[]>();
    for (const acc of accounts) {
      const list = bySubType.get(acc.subType);
      if (list) list.push(acc);
      else bySubType.set(acc.subType, [acc]);
    }
    const orderIndex = new Map(accountTypes.map((t, idx) => [t.id, idx]));
    return Array.from(bySubType.entries())
      .sort(([a], [b]) => (orderIndex.get(a) ?? 999) - (orderIndex.get(b) ?? 999))
      .map(([subType, list]) => {
        const meta = getAccountTypeMeta(accountTypes, subType);
        const totalBalance = list.reduce((sum, acc) => sum + acc.currentBalance, 0);
        return {
          key: `${kind}:${subType}`,
          subType,
          kind,
          name: meta.name,
          icon: meta.icon,
          color: meta.color,
          accounts: list,
          totalBalance,
        };
      });
  };

  const assetGroups = useMemo(
    () => buildSubTypeGroups(assetAccounts, 'asset'),
    [assetAccounts, accountTypes]
  );
  const liabilityGroups = useMemo(
    () => buildSubTypeGroups(liabilityAccounts, 'liability'),
    [liabilityAccounts, accountTypes]
  );
  const pickDefaultSubType = (kind: AccountKind): string => {
    const preferred = kind === 'asset' ? 'debit_card' : 'credit_card';
    const ofKind = accountTypes.filter((t) => t.kind === kind);
    return (ofKind.find((t) => t.id === preferred) ?? ofKind[0])?.id ?? preferred;
  };

  const openCreateAccount = (defaultKind: AccountKind = 'asset') => {
    const defaultSub = pickDefaultSubType(defaultKind);
    setEditingAccount(null);
    setFormName('');
    setFormKind(defaultKind);
    setFormSubType(defaultSub);
    setFormIcon(getAccountTypeMeta(accountTypes, defaultSub).icon);
    setFormInitialInput('');
    setFormIncludeNetWorth(true);
    setFormIsHidden(false);
    setFormBillingDayInput('');
    setFormRepaymentDayInput('');
    setShowFormModal(true);
  };

  const openEditAccount = (acc: Account) => {
    setShowActionSheet(false);
    setEditingAccount(acc);
    setFormName(acc.name);
    setFormKind(acc.kind);
    setFormSubType(acc.subType);
    setFormIcon(acc.icon);
    setFormInitialInput(centsToPlainInput(Math.abs(acc.initialBalance)));
    setFormIncludeNetWorth(acc.includeInNetWorth);
    setFormIsHidden(Boolean(acc.isHidden));
    setFormBillingDayInput(acc.billingDay ? String(acc.billingDay) : '');
    setFormRepaymentDayInput(acc.repaymentDay ? String(acc.repaymentDay) : '');
    setShowFormModal(true);
  };

  const openAdjustModal = (acc: Account) => {
    setShowActionSheet(false);
    setSelectedAccount(acc);
    if (acc.kind === 'liability') {
      // 负债账户默认按“当前欠款金额”输入，更贴合直觉
      const isDebt = acc.currentBalance <= 0;
      setAdjustLiabilityIsDebt(isDebt);
      setAdjustInput(centsToPlainInput(Math.abs(acc.currentBalance)));
    } else {
      setAdjustInput(centsToPlainInput(acc.currentBalance));
    }
    setAdjustNote('');
    setShowAdjustModal(true);
  };

  const parseOptionalDayInput = (raw: string, label: string): number | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (!/^\d+$/.test(trimmed)) {
      throw new Error(`${label}请输入 1~31 的整数`);
    }
    const n = Number(trimmed);
    if (n < 1 || n > 31) {
      throw new Error(`${label}必须在 1~31 之间`);
    }
    return n;
  };

  const handleSaveAccountForm = () => {
    try {
      const billingDay =
        formKind === 'liability' ? parseOptionalDayInput(formBillingDayInput, '账单日') : null;
      const repaymentDay =
        formKind === 'liability' ? parseOptionalDayInput(formRepaymentDayInput, '还款日') : null;

      if (editingAccount) {
        ledgerActions.updateAccount({
          id: editingAccount.id,
          name: formName,
          kind: formKind,
          subType: formSubType,
          icon: formIcon,
          color: getAccountTypeMeta(accountTypes, formSubType).color,
          includeInNetWorth: formIncludeNetWorth,
          isHidden: formIsHidden,
          billingDay,
          repaymentDay,
        });
        showToast('账户信息已更新', 'success');
      } else {
        const parsed = yuanToCents(formInitialInput || '0');
        if (Number.isNaN(parsed)) {
          showToast('请输入有效的初始金额', 'error');
          return;
        }
        // 负债账户新建时填入的金额默认代表“当前欠款”
        const signedInitial = formKind === 'liability' ? -Math.abs(parsed) : parsed;
        ledgerActions.addAccount({
          name: formName,
          kind: formKind,
          subType: formSubType,
          initialBalance: signedInitial,
          icon: formIcon,
          color: getAccountTypeMeta(accountTypes, formSubType).color,
          includeInNetWorth: formIncludeNetWorth,
          isHidden: formIsHidden,
          billingDay,
          repaymentDay,
        });
        setExpandedGroups((prev) => ({ ...prev, [`${formKind}:${formSubType}`]: true }));
        showToast('新账户已创建', 'success');
      }
      setShowFormModal(false);
    } catch (err: any) {
      showToast(err?.message || '保存失败', 'error');
    }
  };

  const computeTargetAdjustCents = (): number | null => {
    if (!selectedAccount) return null;
    const raw = yuanToCents(adjustInput || '0');
    if (Number.isNaN(raw)) return null;
    if (selectedAccount.kind === 'liability') {
      return adjustLiabilityIsDebt ? -Math.abs(raw) : Math.abs(raw);
    }
    return raw;
  };

  const handleConfirmAdjust = () => {
    if (!selectedAccount) return;
    const target = computeTargetAdjustCents();
    if (target === null) {
      showToast('请输入有效的金额数字', 'error');
      return;
    }
    try {
      ledgerActions.adjustBalance({
        accountId: selectedAccount.id,
        targetBalance: target,
        note: adjustNote.trim() || undefined,
      });
      setShowAdjustModal(false);
      showToast('账户余额已完成平账校准', 'success');
    } catch (err: any) {
      showToast(err?.message || '平账失败', 'error');
    }
  };

  const renderAccountRow = (acc: Account, nested: boolean = false) => {
    const isLiability = acc.kind === 'liability';
    const bal = acc.currentBalance;

    let balanceLabel = '';
    let balanceColor = COLORS.textPrimary;
    if (isLiability) {
      if (bal < 0) {
        balanceLabel = `欠款 ¥${formatCents(Math.abs(bal))}`;
        balanceColor = COLORS.income; // 红色提醒待还欠款
      } else if (bal === 0) {
        balanceLabel = '无欠款';
        balanceColor = COLORS.textMuted;
      } else {
        balanceLabel = `溢缴 ¥${formatCents(bal)}`;
        balanceColor = COLORS.expense;
      }
    } else {
      balanceLabel = formatCents(bal, { showSymbol: true });
      balanceColor = bal < 0 ? COLORS.income : COLORS.textPrimary;
    }

    const subInfo = [
      !nested ? getAccountTypeMeta(accountTypes, acc.subType).name : null,
      acc.kind === 'liability' && acc.billingDay ? `账单日 ${acc.billingDay}日` : null,
      acc.kind === 'liability' && acc.repaymentDay ? `还款日 ${acc.repaymentDay}日` : null,
    ]
      .filter(Boolean)
      .join(' · ');

    return (
      <Pressable
        key={acc.id}
        style={({ pressed }) => [
          styles.accountRow,
          nested && styles.nestedAccountRow,
          pressed && { backgroundColor: '#F1F5F9' },
        ]}
        onPress={() => {
          setSelectedAccount(acc);
          setShowActionSheet(true);
        }}
      >
        <View
          style={[
            styles.accountIconBox,
            nested && styles.nestedAccountIconBox,
            { backgroundColor: `${acc.color}15` },
          ]}
        >
          <Text style={[styles.accountIcon, nested && styles.nestedAccountIcon]}>{acc.icon}</Text>
        </View>
        <View style={styles.accountMeta}>
          <View style={styles.accountTitleRow}>
            <Text style={styles.accountName}>{acc.name}</Text>
            {acc.isHidden && (
              <View style={styles.excludedBadge}>
                <Text style={styles.excludedBadgeText}>已隐藏</Text>
              </View>
            )}
            {!acc.includeInNetWorth && (
              <View style={styles.excludedBadge}>
                <Text style={styles.excludedBadgeText}>不计净资产</Text>
              </View>
            )}
          </View>
          {subInfo ? (
            <Text style={styles.accountSubLabel} numberOfLines={1}>
              {subInfo}
            </Text>
          ) : null}
        </View>
        <View style={styles.accountRight}>
          <Text style={[styles.accountBalance, { color: balanceColor }]}>{balanceLabel}</Text>
          <Text style={styles.chevron}>›</Text>
        </View>
      </Pressable>
    );
  };

  const renderAccountGroup = (group: ReturnType<typeof buildSubTypeGroups>[number]) => {
    const isExpanded = Boolean(expandedGroups[group.key]);
    const isLiability = group.kind === 'liability';
    const bal = group.totalBalance;

    let totalLabel = '';
    let totalColor = COLORS.textPrimary;
    if (isLiability) {
      if (bal < 0) {
        totalLabel = `欠款 ¥${formatCents(Math.abs(bal))}`;
        totalColor = COLORS.income;
      } else if (bal === 0) {
        totalLabel = '无欠款';
        totalColor = COLORS.textMuted;
      } else {
        totalLabel = `溢缴 ¥${formatCents(bal)}`;
        totalColor = COLORS.expense;
      }
    } else {
      totalLabel = formatCents(bal, { showSymbol: true });
      totalColor = bal < 0 ? COLORS.income : COLORS.textPrimary;
    }

    return (
      <View key={group.key} style={styles.groupBlock}>
        <Pressable
          style={({ pressed }) => [styles.groupHeaderRow, pressed && { backgroundColor: '#F8FAFC' }]}
          onPress={() => toggleGroupExpand(group.key)}
        >
          <Text style={styles.groupChevron}>{isExpanded ? '▾' : '▸'}</Text>
          <View style={[styles.accountIconBox, { backgroundColor: `${group.color}15` }]}>
            <Text style={styles.accountIcon}>{group.icon}</Text>
          </View>
          <View style={styles.accountMeta}>
            <View style={styles.accountTitleRow}>
              <Text style={styles.accountName}>{group.name}</Text>
              <Text style={styles.groupCountBadge}>{group.accounts.length}</Text>
            </View>
          </View>
          <View style={styles.accountRight}>
            <Text style={[styles.accountBalance, { color: totalColor }]}>{totalLabel}</Text>
          </View>
        </Pressable>

        {isExpanded && (
          <View style={styles.groupChildrenWrap}>
            {group.accounts.map((acc) => renderAccountRow(acc, true))}
          </View>
        )}
      </View>
    );
  };

  const previewTarget = computeTargetAdjustCents();
  const previewDelta =
    selectedAccount && previewTarget !== null ? previewTarget - selectedAccount.currentBalance : 0;

  return (
    <View style={styles.screen}>
      <ToastBanner message={toastMsg?.text ?? null} type={toastMsg?.type} />
      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* 顶部净资产黑金卡片 */}
        <View style={styles.heroCard}>
          <Text style={styles.heroLabel}>净资产 (元)</Text>
          <Text style={styles.heroAmount}>{formatCents(summary.netWorth, { showSymbol: true })}</Text>
          <View style={styles.heroDivider} />
          <View style={styles.heroSubRow}>
            <View style={styles.heroSubCol}>
              <Text style={styles.heroSubLabel}>总资产</Text>
              <Text style={styles.heroSubValue}>
                {formatCents(summary.totalAssets, { showSymbol: true })}
              </Text>
            </View>
            <View style={styles.heroSubCol}>
              <Text style={styles.heroSubLabel}>总负债</Text>
              <Text style={styles.heroSubValue}>
                {formatCents(summary.totalLiabilities, { showSymbol: true })}
              </Text>
            </View>
          </View>
        </View>

        {/* 待报销管理快捷卡 */}
        <Pressable
          style={({ pressed }) => [styles.reimburseCard, pressed && { opacity: 0.9 }]}
          onPress={onOpenReimbursementModal}
        >
          <View style={styles.reimburseLeft}>
            <View style={styles.reimburseIconWrap}>
              <Text style={{ fontSize: 18 }}>🧾</Text>
            </View>
            <View>
              <Text style={styles.reimburseTitle}>待报销垫付款</Text>
              <Text style={styles.reimburseSub}>
                {pendingCount > 0 ? `${pendingCount} 笔垫付待入账核销` : '当前暂无待报销垫付'}
              </Text>
            </View>
          </View>
          <View style={styles.reimburseRight}>
            <Text style={styles.reimburseAmount}>
              {formatCents(summary.pendingReimbursement, { showSymbol: true })}
            </Text>
            <Text style={styles.reimburseLink}>管理 ›</Text>
          </View>
        </Pressable>

        {/* 资产账户分组（按账户大类折叠展示，点击大类展开二级账户） */}
        <View style={styles.sectionCard}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>资产账户</Text>
            <Pressable onPress={() => openCreateAccount('asset')}>
              <Text style={styles.sectionAction}>+ 添加资产</Text>
            </Pressable>
          </View>
          {assetGroups.length === 0 ? (
            <Text style={styles.emptyHint}>暂无资产账户</Text>
          ) : (
            assetGroups.map(renderAccountGroup)
          )}
        </View>

        {/* 负债/信用账户分组（按账户大类折叠展示，点击大类展开二级账户） */}
        <View style={styles.sectionCard}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>信用 / 负债账户</Text>
            <Pressable onPress={() => openCreateAccount('liability')}>
              <Text style={styles.sectionAction}>+ 添加负债</Text>
            </Pressable>
          </View>
          {liabilityGroups.length === 0 ? (
            <Text style={styles.emptyHint}>暂无信用/负债账户</Text>
          ) : (
            liabilityGroups.map(renderAccountGroup)
          )}
        </View>

        {/* 已隐藏账户折叠区 */}
        {hiddenAccounts.length > 0 && (
          <View style={styles.archivedWrap}>
            <Pressable
              style={styles.archivedToggle}
              onPress={() => setShowHidden((prev) => !prev)}
            >
              <Text style={styles.archivedToggleText}>
                {showHidden ? '收起' : '查看'}已隐藏账户 ({hiddenAccounts.length})
              </Text>
            </Pressable>
            {showHidden && (
              <View style={styles.sectionCard}>
                {hiddenAccounts.map((acc) => renderAccountRow(acc))}
              </View>
            )}
          </View>
        )}

        {/* 已归档账户恢复入口 */}
        {archivedAccounts.length > 0 && (
          <View style={styles.archivedWrap}>
            <Pressable
              style={styles.archivedToggle}
              onPress={() => setShowArchived((prev) => !prev)}
            >
              <Text style={styles.archivedToggleText}>
                {showArchived ? '收起' : '查看'}已归档账户 ({archivedAccounts.length})
              </Text>
            </Pressable>
            {showArchived && (
              <View style={styles.sectionCard}>
                {archivedAccounts.map((acc) => (
                  <View key={acc.id} style={styles.accountRow}>
                    <Text style={styles.accountIcon}>{acc.icon}</Text>
                    <View style={[styles.accountMeta, { marginLeft: 10 }]}>
                      <Text style={styles.accountName}>{acc.name}</Text>
                      <Text style={styles.accountSubLabel}>
                        余额 {formatCents(acc.currentBalance, { showSymbol: true })}
                      </Text>
                    </View>
                    <Pressable
                      style={styles.restoreBtn}
                      onPress={() => {
                        ledgerActions.updateAccount({ id: acc.id, isArchived: false });
                        showToast(`已恢复账户「${acc.name}」`, 'success');
                      }}
                    >
                      <Text style={styles.restoreBtnText}>恢复启用</Text>
                    </Pressable>
                  </View>
                ))}
              </View>
            )}
          </View>
        )}
      </ScrollView>

      {/* 账户操作抽屉 */}
      <Modal
        visible={showActionSheet && selectedAccount !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setShowActionSheet(false)}
      >
        <Pressable style={styles.sheetBackdrop} onPress={() => setShowActionSheet(false)}>
          <Pressable style={styles.actionSheet} onPress={(e) => e.stopPropagation()}>
            {selectedAccount && (
              <>
                <View style={styles.sheetHeader}>
                  <Text style={styles.sheetTitle}>
                    {selectedAccount.icon} {selectedAccount.name}
                  </Text>
                  <Text style={styles.sheetSub}>
                    当前{selectedAccount.kind === 'liability' && selectedAccount.currentBalance < 0 ? '欠款 ' : '余额 '}
                    {formatCents(
                      selectedAccount.kind === 'liability' && selectedAccount.currentBalance < 0
                        ? Math.abs(selectedAccount.currentBalance)
                        : selectedAccount.currentBalance,
                      { showSymbol: true }
                    )}
                  </Text>
                </View>

                <Pressable
                  style={styles.sheetItem}
                  onPress={() => {
                    setShowActionSheet(false);
                    onViewAccountTransactions(selectedAccount.id);
                  }}
                >
                  <Text style={styles.sheetItemText}>📄 查看该账户流水明细</Text>
                </Pressable>

                <Pressable
                  style={styles.sheetItem}
                  onPress={() => openAdjustModal(selectedAccount)}
                >
                  <Text style={styles.sheetItemText}>⚖️ 修改当前余额（平账校准）</Text>
                </Pressable>

                <Pressable
                  style={styles.sheetItem}
                  onPress={() => openEditAccount(selectedAccount)}
                >
                  <Text style={styles.sheetItemText}>✏️ 编辑账户信息</Text>
                </Pressable>

                <Pressable
                  style={styles.sheetItem}
                  onPress={() => {
                    const nextHidden = !selectedAccount.isHidden;
                    ledgerActions.updateAccount({
                      id: selectedAccount.id,
                      isHidden: nextHidden,
                    });
                    setShowActionSheet(false);
                    showToast(
                      nextHidden
                        ? `已隐藏「${selectedAccount.name}」`
                        : `已恢复显示「${selectedAccount.name}」`,
                      'success'
                    );
                  }}
                >
                  <Text style={styles.sheetItemText}>
                    {selectedAccount.isHidden ? '👁️ 取消隐藏该账户' : '🙈 隐藏该账户'}
                  </Text>
                </Pressable>

                <Pressable
                  style={styles.sheetItem}
                  onPress={() => {
                    setShowActionSheet(false);
                    setConfirmDeleteAcc(selectedAccount);
                  }}
                >
                  <Text style={[styles.sheetItemText, { color: COLORS.danger }]}>
                    🗑️ 删除 / 归档该账户
                  </Text>
                </Pressable>
              </>
            )}
          </Pressable>
        </Pressable>
      </Modal>

      {/* 平账校准弹窗 */}
      <Modal
        visible={showAdjustModal && selectedAccount !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setShowAdjustModal(false)}
      >
        <Pressable
          onLayout={kb.onLayout}
          style={[styles.sheetBackdrop, kb.paddingBottom > 0 && { paddingBottom: kb.paddingBottom }]}
          onPress={() => setShowAdjustModal(false)}
        >
          <Pressable style={styles.formModal} onPress={(e) => e.stopPropagation()}>
            {selectedAccount && (
              <>
                <Text style={styles.modalTitle}>修改当前余额（平账）</Text>
                <Text style={styles.modalDesc}>
                  直接输入「{selectedAccount.name}」此刻的真实金额，差额将生成独立的平账流水，不会污染月度收支统计。
                </Text>

                {selectedAccount.kind === 'liability' && (
                  <View style={styles.segmentRow}>
                    <Pressable
                      style={[
                        styles.segmentBtn,
                        adjustLiabilityIsDebt && styles.segmentBtnActive,
                      ]}
                      onPress={() => setAdjustLiabilityIsDebt(true)}
                    >
                      <Text
                        style={[
                          styles.segmentBtnText,
                          adjustLiabilityIsDebt && styles.segmentBtnTextActive,
                        ]}
                      >
                        当前待还欠款
                      </Text>
                    </Pressable>
                    <Pressable
                      style={[
                        styles.segmentBtn,
                        !adjustLiabilityIsDebt && styles.segmentBtnActive,
                      ]}
                      onPress={() => setAdjustLiabilityIsDebt(false)}
                    >
                      <Text
                        style={[
                          styles.segmentBtnText,
                          !adjustLiabilityIsDebt && styles.segmentBtnTextActive,
                        ]}
                      >
                        溢缴正余额
                      </Text>
                    </Pressable>
                  </View>
                )}

                <Text style={styles.fieldLabel}>
                  {selectedAccount.kind === 'liability'
                    ? adjustLiabilityIsDebt
                      ? '真实欠款金额 (元)'
                      : '真实溢缴余额 (元)'
                    : '真实账户余额 (元)'}
                </Text>
                <AutoFocusTextInput
                  focusWhen={showAdjustModal && selectedAccount !== null}
                  style={styles.input}
                  value={adjustInput}
                  onChangeText={setAdjustInput}
                  keyboardType="decimal-pad"
                  placeholder="0.00"
                  placeholderTextColor={COLORS.textMuted}
                />

                {previewDelta !== 0 && (
                  <View style={styles.deltaPreviewBox}>
                    <Text style={styles.deltaPreviewText}>
                      将自动生成一笔{' '}
                      <Text style={{ fontWeight: '700' }}>
                        {formatCents(previewDelta, { showSymbol: true, showPlus: true })}
                      </Text>{' '}
                      的余额调整记录
                    </Text>
                  </View>
                )}

                <Text style={styles.fieldLabel}>平账备注（可选）</Text>
                <TextInput
                  style={styles.input}
                  value={adjustNote}
                  onChangeText={setAdjustNote}
                  placeholder="例如：月底对账校准"
                  placeholderTextColor={COLORS.textMuted}
                />

                <View style={styles.modalActions}>
                  <Pressable
                    style={[styles.modalBtn, styles.modalCancelBtn]}
                    onPress={() => setShowAdjustModal(false)}
                  >
                    <Text style={styles.modalCancelText}>取消</Text>
                  </Pressable>
                  <Pressable
                    style={[styles.modalBtn, styles.modalPrimaryBtn]}
                    onPress={handleConfirmAdjust}
                  >
                    <Text style={styles.modalPrimaryText}>确认平账</Text>
                  </Pressable>
                </View>
              </>
            )}
          </Pressable>
        </Pressable>
      </Modal>

      {/* 新增 / 编辑账户弹窗 */}
      <Modal
        visible={showFormModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowFormModal(false)}
      >
        <Pressable
          onLayout={kb.onLayout}
          style={[styles.sheetBackdrop, kb.paddingBottom > 0 && { paddingBottom: kb.paddingBottom }]}
          onPress={() => setShowFormModal(false)}
        >
          <Pressable style={[styles.formModal, { maxHeight: '88%' }]} onPress={(e) => e.stopPropagation()}>
            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <Text style={styles.modalTitle}>{editingAccount ? '编辑账户' : '新增账户'}</Text>

            <View style={styles.segmentRow}>
              <Pressable
                style={[styles.segmentBtn, formKind === 'asset' && styles.segmentBtnActive]}
                onPress={() => {
                  setFormKind('asset');
                  setFormSubType(pickDefaultSubType('asset'));
                }}
              >
                <Text
                  style={[
                    styles.segmentBtnText,
                    formKind === 'asset' && styles.segmentBtnTextActive,
                  ]}
                >
                  资产账户
                </Text>
              </Pressable>
              <Pressable
                style={[styles.segmentBtn, formKind === 'liability' && styles.segmentBtnActive]}
                onPress={() => {
                  setFormKind('liability');
                  setFormSubType(pickDefaultSubType('liability'));
                }}
              >
                <Text
                  style={[
                    styles.segmentBtnText,
                    formKind === 'liability' && styles.segmentBtnTextActive,
                  ]}
                >
                  信用 / 负债账户
                </Text>
              </Pressable>
            </View>

            <Text style={styles.fieldLabel}>账户类型（可在「管理 › 分类 › 账户分类」中增删）</Text>
            <View style={styles.chipWrap}>
              {accountTypes.filter((t) => t.kind === formKind).map((t) => (
                <Pressable
                  key={t.id}
                  style={[styles.chip, formSubType === t.id && styles.chipActive]}
                  onPress={() => {
                    setFormSubType(t.id);
                    if (!editingAccount) {
                      setFormIcon(t.icon);
                    }
                  }}
                >
                  <Text style={[styles.chipText, formSubType === t.id && styles.chipTextActive]}>
                    {t.icon} {t.name}
                  </Text>
                </Pressable>
              ))}
            </View>

            <Text style={styles.fieldLabel}>账户名称</Text>
            <AutoFocusTextInput
              focusWhen={showFormModal}
              style={styles.input}
              value={formName}
              onChangeText={setFormName}
              placeholder="例如：招商银行卡、京东白条"
              placeholderTextColor={COLORS.textMuted}
            />

            {!editingAccount && (
              <>
                <Text style={styles.fieldLabel}>
                  {formKind === 'liability' ? '当前已欠款金额 (元，无欠款填 0)' : '初始余额 (元)'}
                </Text>
                <TextInput
                  style={styles.input}
                  value={formInitialInput}
                  onChangeText={setFormInitialInput}
                  keyboardType="decimal-pad"
                  placeholder="0.00"
                  placeholderTextColor={COLORS.textMuted}
                />
              </>
            )}

            <Text style={styles.fieldLabel}>选择图标</Text>
            <View style={styles.iconGrid}>
              {ACCOUNT_ICONS.map((ic) => (
                <Pressable
                  key={ic}
                  style={[styles.iconOption, formIcon === ic && styles.iconOptionActive]}
                  onPress={() => setFormIcon(ic)}
                >
                  <Text style={{ fontSize: 18 }}>{ic}</Text>
                </Pressable>
              ))}
            </View>

            {formKind === 'liability' && (
              <View style={styles.creditDaysRow}>
                <View style={styles.creditDayCol}>
                  <Text style={styles.fieldLabel}>账单日（每月 1-31 日）</Text>
                  <TextInput
                    style={styles.input}
                    value={formBillingDayInput}
                    onChangeText={setFormBillingDayInput}
                    keyboardType="number-pad"
                    maxLength={2}
                    placeholder="如 10（选填）"
                    placeholderTextColor={COLORS.textMuted}
                  />
                </View>
                <View style={styles.creditDayCol}>
                  <Text style={styles.fieldLabel}>还款日（每月 1-31 日）</Text>
                  <TextInput
                    style={styles.input}
                    value={formRepaymentDayInput}
                    onChangeText={setFormRepaymentDayInput}
                    keyboardType="number-pad"
                    maxLength={2}
                    placeholder="如 28（选填）"
                    placeholderTextColor={COLORS.textMuted}
                  />
                </View>
              </View>
            )}

            <View style={styles.switchRow}>
              <Text style={styles.switchLabel}>计入净资产统计</Text>
              <Switch value={formIncludeNetWorth} onValueChange={setFormIncludeNetWorth} />
            </View>

            <View style={styles.switchRow}>
              <Text style={styles.switchLabel}>隐藏该账户（不在日常与记账列表显示）</Text>
              <Switch value={formIsHidden} onValueChange={setFormIsHidden} />
            </View>

            <View style={styles.modalActions}>
              <Pressable
                style={[styles.modalBtn, styles.modalCancelBtn]}
                onPress={() => setShowFormModal(false)}
              >
                <Text style={styles.modalCancelText}>取消</Text>
              </Pressable>
              <Pressable
                style={[styles.modalBtn, styles.modalPrimaryBtn]}
                onPress={handleSaveAccountForm}
              >
                <Text style={styles.modalPrimaryText}>保存</Text>
              </Pressable>
            </View>
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      <ConfirmDialog
        visible={confirmDeleteAcc !== null}
        title="删除 / 归档账户"
        message={
          confirmDeleteAcc
            ? `确认移除「${confirmDeleteAcc.name}」吗？若该账户已有历史流水，系统将自动转为“归档停用”以保护历史账目完整。`
            : ''
        }
        confirmLabel="确认移除"
        destructive
        onCancel={() => setConfirmDeleteAcc(null)}
        onConfirm={() => {
          if (!confirmDeleteAcc) return;
          try {
            ledgerActions.deleteOrArchiveAccount(confirmDeleteAcc.id);
            showToast(`已移除账户「${confirmDeleteAcc.name}」`, 'success');
          } catch (err: any) {
            showToast(err?.message || '操作失败', 'error');
          }
          setConfirmDeleteAcc(null);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: COLORS.bgCanvas,
  },
  scrollContent: {
    padding: 10,
    paddingBottom: 65,
    gap: 9,
  },
  heroCard: {
    backgroundColor: COLORS.primary,
    borderRadius: 12,
    padding: 13,
  },
  heroLabel: {
    fontSize: 13,
    color: '#A1A1AA',
    fontWeight: '500',
  },
  heroAmount: {
    fontSize: 32,
    fontWeight: '800',
    color: COLORS.textInverse,
    marginTop: 4,
    letterSpacing: -0.5,
  },
  heroDivider: {
    height: 1,
    backgroundColor: 'rgba(255,255,255,0.12)',
    marginVertical: 10,
  },
  heroSubRow: {
    flexDirection: 'row',
  },
  heroSubCol: {
    flex: 1,
  },
  heroSubLabel: {
    fontSize: 12,
    color: '#A1A1AA',
  },
  heroSubValue: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.textInverse,
    marginTop: 3,
  },
  reimburseCard: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 12,
    padding: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderColor: '#FDE68A',
  },
  reimburseLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  reimburseIconWrap: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: COLORS.reimburseSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reimburseTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  reimburseSub: {
    fontSize: 12,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  reimburseRight: {
    alignItems: 'flex-end',
  },
  reimburseAmount: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.reimburse,
  },
  reimburseLink: {
    fontSize: 12,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  sectionCard: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 12,
    paddingVertical: 5,
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  sectionAction: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.accent,
  },
  emptyHint: {
    fontSize: 13,
    color: COLORS.textMuted,
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  groupBlock: {
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
  },
  groupHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  groupChevron: {
    fontSize: 13,
    color: COLORS.textMuted,
    width: 16,
    textAlign: 'center',
    marginRight: 4,
  },
  groupCountBadge: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textMuted,
    backgroundColor: COLORS.bgMuted,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
    overflow: 'hidden',
  },
  groupChildrenWrap: {
    marginHorizontal: 10,
    marginBottom: 8,
    backgroundColor: COLORS.bgMuted,
    borderRadius: 10,
    overflow: 'hidden',
  },
  accountRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
  },
  nestedAccountRow: {
    paddingLeft: 12,
    paddingRight: 10,
    paddingVertical: 8,
  },
  accountIconBox: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 8,
  },
  nestedAccountIconBox: {
    width: 34,
    height: 34,
    borderRadius: 10,
  },
  accountIcon: {
    fontSize: 20,
  },
  nestedAccountIcon: {
    fontSize: 17,
  },
  accountMeta: {
    flex: 1,
  },
  accountTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  accountName: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  excludedBadge: {
    backgroundColor: COLORS.primarySoft,
    paddingHorizontal: 4,
    paddingVertical: 2,
    borderRadius: 6,
  },
  excludedBadgeText: {
    fontSize: 10,
    color: COLORS.textMuted,
    fontWeight: '600',
  },
  accountSubLabel: {
    fontSize: 12,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  accountRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  accountBalance: {
    fontSize: 15,
    fontWeight: '700',
  },
  chevron: {
    fontSize: 18,
    color: COLORS.textMuted,
  },
  archivedWrap: {
    gap: 5,
  },
  archivedToggle: {
    alignSelf: 'center',
    paddingVertical: 4,
  },
  archivedToggleText: {
    fontSize: 13,
    color: COLORS.textMuted,
    fontWeight: '500',
  },
  restoreBtn: {
    backgroundColor: COLORS.accentSoft,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  restoreBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.accent,
  },
  sheetBackdrop: {
    flex: 1,
    backgroundColor: COLORS.bgOverlay,
    justifyContent: 'flex-end',
  },
  actionSheet: {
    backgroundColor: COLORS.bgCard,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 10,
    paddingTop: 12,
    paddingBottom: 21,
  },
  sheetHeader: {
    paddingBottom: 9,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
    marginBottom: 4,
  },
  sheetTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  sheetSub: {
    fontSize: 13,
    color: COLORS.textSecondary,
    marginTop: 3,
  },
  sheetItem: {
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  sheetItemText: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  formModal: {
    backgroundColor: COLORS.bgCard,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 13,
    paddingBottom: 21,
    maxHeight: '88%',
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: COLORS.textPrimary,
    marginBottom: 5,
  },
  modalDesc: {
    fontSize: 13,
    color: COLORS.textSecondary,
    lineHeight: 19,
    marginBottom: 9,
  },
  segmentRow: {
    flexDirection: 'row',
    backgroundColor: COLORS.primarySoft,
    borderRadius: 12,
    padding: 3,
    marginBottom: 8,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 5,
    borderRadius: 10,
    alignItems: 'center',
  },
  segmentBtnActive: {
    backgroundColor: COLORS.bgCard,
  },
  segmentBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  segmentBtnTextActive: {
    color: COLORS.textPrimary,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textSecondary,
    marginTop: 6,
    marginBottom: 4,
  },
  input: {
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingHorizontal: 9,
    paddingVertical: 7,
    fontSize: 15,
    color: COLORS.textPrimary,
  },
  deltaPreviewBox: {
    marginTop: 6,
    backgroundColor: COLORS.accentSoft,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 10,
  },
  deltaPreviewText: {
    fontSize: 13,
    color: COLORS.accent,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
  },
  chip: {
    paddingHorizontal: 7,
    paddingVertical: 5,
    borderRadius: 10,
    backgroundColor: COLORS.primarySoft,
  },
  chipActive: {
    backgroundColor: COLORS.primary,
  },
  chipText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  chipTextActive: {
    color: COLORS.textInverse,
  },
  iconGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
  },
  iconOption: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: COLORS.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconOptionActive: {
    borderWidth: 2,
    borderColor: COLORS.primary,
    backgroundColor: COLORS.bgCard,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 9,
    marginBottom: 4,
    gap: 8,
  },
  switchLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textPrimary,
    flex: 1,
  },
  creditDaysRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 2,
  },
  creditDayCol: {
    flex: 1,
  },
  modalActions: {
    flexDirection: 'row',
    gap: 6,
    marginTop: 12,
  },
  modalBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 12,
    alignItems: 'center',
  },
  modalCancelBtn: {
    backgroundColor: COLORS.primarySoft,
  },
  modalPrimaryBtn: {
    backgroundColor: COLORS.primary,
  },
  modalCancelText: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  modalPrimaryText: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textInverse,
  },
});
