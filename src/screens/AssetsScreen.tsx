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
import { ConfirmDialog, ToastBanner } from '../components/ConfirmDialog';
import { ACCOUNT_SUBTYPE_META, COLORS } from '../constants/theme';
import { computeNetWorthSummary } from '../engine/ledgerEngine';
import { ledgerActions } from '../store/ledgerStore';
import { Account, AccountKind, AccountSubType, LedgerSnapshot } from '../types/ledger';
import { centsToPlainInput, formatCents, yuanToCents } from '../utils/money';

export interface AssetsScreenProps {
  snapshot: LedgerSnapshot;
  onViewAccountTransactions: (accountId: string) => void;
  onOpenReimbursementModal: () => void;
}

const SUBTYPE_OPTIONS: AccountSubType[] = [
  'ewallet',
  'debit_card',
  'cash',
  'credit_card',
  'credit_pay',
  'other',
];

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
    () => activeAccounts.filter((a) => a.kind === 'asset'),
    [activeAccounts]
  );
  const liabilityAccounts = useMemo(
    () => activeAccounts.filter((a) => a.kind === 'liability'),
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

  // 平账弹窗状态
  const [showAdjustModal, setShowAdjustModal] = useState(false);
  const [adjustInput, setAdjustInput] = useState('');
  const [adjustLiabilityIsDebt, setAdjustLiabilityIsDebt] = useState(true);
  const [adjustNote, setAdjustNote] = useState('');

  const [showArchived, setShowArchived] = useState(false);
  const [confirmDeleteAcc, setConfirmDeleteAcc] = useState<Account | null>(null);
  const [toastMsg, setToastMsg] = useState<{ text: string; type: 'info' | 'error' | 'success' } | null>(null);

  const showToast = (text: string, type: 'info' | 'error' | 'success' = 'info') => {
    setToastMsg({ text, type });
    setTimeout(() => setToastMsg(null), 2600);
  };

  const openCreateAccount = (defaultKind: AccountKind = 'asset') => {
    const defaultSub: AccountSubType = defaultKind === 'asset' ? 'debit_card' : 'credit_card';
    setEditingAccount(null);
    setFormName('');
    setFormKind(defaultKind);
    setFormSubType(defaultSub);
    setFormIcon(ACCOUNT_SUBTYPE_META[defaultSub].icon);
    setFormInitialInput('');
    setFormIncludeNetWorth(true);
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

  const handleSaveAccountForm = () => {
    try {
      if (editingAccount) {
        ledgerActions.updateAccount({
          id: editingAccount.id,
          name: formName,
          kind: formKind,
          subType: formSubType,
          icon: formIcon,
          color: ACCOUNT_SUBTYPE_META[formSubType].color,
          includeInNetWorth: formIncludeNetWorth,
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
          color: ACCOUNT_SUBTYPE_META[formSubType].color,
          includeInNetWorth: formIncludeNetWorth,
        });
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

  const renderAccountRow = (acc: Account) => {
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

    return (
      <Pressable
        key={acc.id}
        style={({ pressed }) => [styles.accountRow, pressed && { backgroundColor: '#F8FAFC' }]}
        onPress={() => {
          setSelectedAccount(acc);
          setShowActionSheet(true);
        }}
      >
        <View style={[styles.accountIconBox, { backgroundColor: `${acc.color}15` }]}>
          <Text style={styles.accountIcon}>{acc.icon}</Text>
        </View>
        <View style={styles.accountMeta}>
          <View style={styles.accountTitleRow}>
            <Text style={styles.accountName}>{acc.name}</Text>
            {!acc.includeInNetWorth && (
              <View style={styles.excludedBadge}>
                <Text style={styles.excludedBadgeText}>不计净资产</Text>
              </View>
            )}
          </View>
          <Text style={styles.accountSubLabel}>{ACCOUNT_SUBTYPE_META[acc.subType].label}</Text>
        </View>
        <View style={styles.accountRight}>
          <Text style={[styles.accountBalance, { color: balanceColor }]}>{balanceLabel}</Text>
          <Text style={styles.chevron}>›</Text>
        </View>
      </Pressable>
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

        {/* 资产账户分组 */}
        <View style={styles.sectionCard}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>资产账户</Text>
            <Pressable onPress={() => openCreateAccount('asset')}>
              <Text style={styles.sectionAction}>+ 添加资产</Text>
            </Pressable>
          </View>
          {assetAccounts.length === 0 ? (
            <Text style={styles.emptyHint}>暂无资产账户</Text>
          ) : (
            assetAccounts.map(renderAccountRow)
          )}
        </View>

        {/* 负债/信用账户分组 */}
        <View style={styles.sectionCard}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>信用 / 负债账户</Text>
            <Pressable onPress={() => openCreateAccount('liability')}>
              <Text style={styles.sectionAction}>+ 添加负债</Text>
            </Pressable>
          </View>
          {liabilityAccounts.length === 0 ? (
            <Text style={styles.emptyHint}>暂无信用/负债账户</Text>
          ) : (
            liabilityAccounts.map(renderAccountRow)
          )}
        </View>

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
        animationType="slide"
        onRequestClose={() => setShowAdjustModal(false)}
      >
        <Pressable style={styles.sheetBackdrop} onPress={() => setShowAdjustModal(false)}>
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
                <TextInput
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
        animationType="slide"
        onRequestClose={() => setShowFormModal(false)}
      >
        <Pressable style={styles.sheetBackdrop} onPress={() => setShowFormModal(false)}>
          <Pressable style={styles.formModal} onPress={(e) => e.stopPropagation()}>
            <Text style={styles.modalTitle}>{editingAccount ? '编辑账户' : '新增账户'}</Text>

            <View style={styles.segmentRow}>
              <Pressable
                style={[styles.segmentBtn, formKind === 'asset' && styles.segmentBtnActive]}
                onPress={() => {
                  setFormKind('asset');
                  setFormSubType('debit_card');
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
                  setFormSubType('credit_card');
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

            <Text style={styles.fieldLabel}>账户子类型</Text>
            <View style={styles.chipWrap}>
              {SUBTYPE_OPTIONS.filter(
                (st) =>
                  st === 'other' || ACCOUNT_SUBTYPE_META[st].defaultKind === formKind
              ).map((st) => (
                <Pressable
                  key={st}
                  style={[styles.chip, formSubType === st && styles.chipActive]}
                  onPress={() => {
                    setFormSubType(st);
                    if (!editingAccount) {
                      setFormIcon(ACCOUNT_SUBTYPE_META[st].icon);
                    }
                  }}
                >
                  <Text style={[styles.chipText, formSubType === st && styles.chipTextActive]}>
                    {ACCOUNT_SUBTYPE_META[st].icon} {ACCOUNT_SUBTYPE_META[st].label}
                  </Text>
                </Pressable>
              ))}
            </View>

            <Text style={styles.fieldLabel}>账户名称</Text>
            <TextInput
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

            <View style={styles.switchRow}>
              <Text style={styles.switchLabel}>计入净资产统计</Text>
              <Switch value={formIncludeNetWorth} onValueChange={setFormIncludeNetWorth} />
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
    padding: 16,
    paddingBottom: 100,
    gap: 14,
  },
  heroCard: {
    backgroundColor: COLORS.primary,
    borderRadius: 20,
    padding: 20,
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
    marginTop: 6,
    letterSpacing: -0.5,
  },
  heroDivider: {
    height: 1,
    backgroundColor: 'rgba(255,255,255,0.12)',
    marginVertical: 16,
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
    marginTop: 4,
  },
  reimburseCard: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 16,
    padding: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderColor: '#FDE68A',
  },
  reimburseLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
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
    borderRadius: 18,
    paddingVertical: 8,
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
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
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  accountRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 13,
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
  },
  accountIconBox: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  accountIcon: {
    fontSize: 20,
  },
  accountMeta: {
    flex: 1,
  },
  accountTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  accountName: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  excludedBadge: {
    backgroundColor: COLORS.primarySoft,
    paddingHorizontal: 6,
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
    gap: 6,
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
    gap: 8,
  },
  archivedToggle: {
    alignSelf: 'center',
    paddingVertical: 6,
  },
  archivedToggleText: {
    fontSize: 13,
    color: COLORS.textMuted,
    fontWeight: '500',
  },
  restoreBtn: {
    backgroundColor: COLORS.accentSoft,
    paddingHorizontal: 12,
    paddingVertical: 6,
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
    paddingHorizontal: 16,
    paddingTop: 18,
    paddingBottom: 32,
  },
  sheetHeader: {
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
    marginBottom: 6,
  },
  sheetTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  sheetSub: {
    fontSize: 13,
    color: COLORS.textSecondary,
    marginTop: 4,
  },
  sheetItem: {
    paddingVertical: 15,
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
    padding: 20,
    paddingBottom: 32,
    maxHeight: '88%',
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: COLORS.textPrimary,
    marginBottom: 8,
  },
  modalDesc: {
    fontSize: 13,
    color: COLORS.textSecondary,
    lineHeight: 19,
    marginBottom: 14,
  },
  segmentRow: {
    flexDirection: 'row',
    backgroundColor: COLORS.primarySoft,
    borderRadius: 12,
    padding: 3,
    marginBottom: 12,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 8,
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
    marginTop: 10,
    marginBottom: 6,
  },
  input: {
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 15,
    color: COLORS.textPrimary,
  },
  deltaPreviewBox: {
    marginTop: 10,
    backgroundColor: COLORS.accentSoft,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
  },
  deltaPreviewText: {
    fontSize: 13,
    color: COLORS.accent,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    paddingHorizontal: 11,
    paddingVertical: 7,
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
    gap: 8,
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
    marginTop: 14,
    marginBottom: 6,
  },
  switchLabel: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  modalActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 18,
  },
  modalBtn: {
    flex: 1,
    paddingVertical: 12,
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
