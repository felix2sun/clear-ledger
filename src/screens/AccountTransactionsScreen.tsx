import React, { useEffect, useMemo, useState } from 'react';
import {
  BackHandler,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { ToastBanner } from '../components/ConfirmDialog';
import { COLORS } from '../constants/theme';
import { useStableCallback } from '../hooks/useStableCallback';
import {
  getCategoryDisplayPath,
  getTransactionLedgerId,
} from '../engine/ledgerEngine';
import { getAccountTypeMeta } from '../engine/v3Engine';
import { LedgerSnapshot, Transaction } from '../types/ledger';
import { getBillingCycleForDate } from '../utils/date';
import { formatCents } from '../utils/money';

export interface AccountTransactionsScreenProps {
  snapshot: LedgerSnapshot;
  accountId: string;
  onBack: () => void;
  onEditTransaction: (tx: Transaction) => void;
}

interface AccountTxItem {
  tx: Transaction;
  /** 对当前账户余额的实际变动（分，流入为正，流出为负） */
  delta: number;
  icon: string;
  title: string;
  subtitle: string;
  timeText: string;
  ledgerName: string | null;
}

interface MonthGroup {
  monthKey: string; // YYYY-MM
  label: string; // YYYY年M月 或 YYYY年M月账单
  rangeLabel?: string; // 记账周期范围，如 11.11 - 12.10
  inflow: number;
  outflow: number;
  items: AccountTxItem[];
}

function formatShortTime(ts: number): string {
  const d = new Date(ts);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${m}-${day} ${hh}:${mm}`;
}

export function AccountTransactionsScreen({
  snapshot,
  accountId,
  onBack,
  onEditTransaction,
}: AccountTransactionsScreenProps) {
  const [toast, setToast] = useState<string | null>(null);
  const [expandedMap, setExpandedMap] = useState<Record<string, boolean>>({});

  // 支持安卓系统返回键 / 手势返回，以及 iOS 左侧边缘右滑返回。
  // 返回回调经稳定回调转发：BackHandler 与 PanResponder 只绑定一次，始终调用最新的 onBack
  const handleBack = useStableCallback(onBack);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      handleBack();
      return true;
    });
    return () => sub.remove();
  }, [handleBack]);

  const edgeBackResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (e, g) =>
          e.nativeEvent.pageX < 36 && g.dx > 16 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
        onPanResponderRelease: (_e, g) => {
          if (g.dx > 60) {
            handleBack();
          }
        },
      }),
    [handleBack]
  );

  const account = useMemo(
    () => snapshot.accounts.find((a) => a.id === accountId) ?? null,
    [snapshot.accounts, accountId]
  );

  const accountTypeName = useMemo(() => {
    if (!account) return '';
    return getAccountTypeMeta(snapshot.accountTypes, account.subType).name;
  }, [account, snapshot.accountTypes]);

  const multiLedgers = (snapshot.ledgers?.filter((l) => !l.isArchived).length ?? 0) > 1;

  const useBillingCycle = Boolean(account?.kind === 'liability' && account?.billingDay);
  const billingDay = account?.billingDay ?? null;

  const { monthGroups, totalInflow, totalOutflow, totalCount } = useMemo(() => {
    const related = snapshot.transactions
      .filter((tx) => tx.accountId === accountId || tx.toAccountId === accountId)
      .sort((a, b) => b.occurredAt - a.occurredAt || b.createdAt - a.createdAt);

    const groupMap = new Map<string, MonthGroup>();
    let totalIn = 0;
    let totalOut = 0;

    for (const tx of related) {
      let monthKey: string;
      let groupLabel: string;
      let rangeLabel: string | undefined;

      if (useBillingCycle && billingDay) {
        const cycle = getBillingCycleForDate(tx.occurredAt, billingDay);
        monthKey = cycle.key;
        groupLabel = cycle.title;
        rangeLabel = cycle.rangeLabel;
      } else {
        const d = new Date(tx.occurredAt);
        const y = d.getFullYear();
        const m = d.getMonth() + 1;
        monthKey = `${y}-${String(m).padStart(2, '0')}`;
        groupLabel = `${y}年${m}月`;
      }

      let delta = 0;
      let icon = '📝';
      let title = '';
      let subtitle = '';

      if (tx.type === 'transfer') {
        const isIncoming = tx.toAccountId === accountId;
        const otherAccId = isIncoming ? tx.accountId : tx.toAccountId;
        const otherAcc = snapshot.accounts.find((a) => a.id === otherAccId);
        const transferCat = tx.categoryId
          ? getCategoryDisplayPath(snapshot.categories, tx.categoryId)
          : null;
        icon = transferCat ? transferCat.icon : '⇄';
        if (isIncoming) {
          delta = tx.amount;
          title = transferCat ? `${transferCat.label} · 转入` : '转账转入';
          subtitle = `来自 ${otherAcc?.name ?? '其他账户'}`;
        } else {
          delta = -(tx.amount + (tx.feeAmount || 0));
          title = transferCat ? `${transferCat.label} · 转出` : '转账转出';
          subtitle = `转至 ${otherAcc?.name ?? '其他账户'}${
            tx.feeAmount > 0 ? ` · 含手续费 ¥${formatCents(tx.feeAmount)}` : ''
          }`;
        }
      } else if (tx.type === 'balance_adjustment') {
        delta = tx.amount;
        icon = '⚖️';
        title = '余额调整（平账）';
        subtitle = '平账校准';
      } else if (tx.type === 'reimbursement_settle') {
        delta = tx.amount;
        icon = '🧾';
        title = '报销核销入账';
        subtitle = '报销到账';
      } else if (tx.type === 'refund') {
        const cat = getCategoryDisplayPath(snapshot.categories, tx.categoryId);
        delta = tx.amount;
        icon = '↩️';
        title = `退款 · ${cat.label}`;
        subtitle = '原单退回';
      } else if (tx.type === 'income') {
        const cat = getCategoryDisplayPath(snapshot.categories, tx.categoryId);
        delta = tx.amount;
        icon = cat.icon;
        title = cat.label;
        subtitle = '收入';
      } else {
        // expense
        const cat = getCategoryDisplayPath(snapshot.categories, tx.categoryId);
        delta = -tx.amount;
        icon = cat.icon;
        title = cat.label;
        subtitle =
          tx.reimbursableStatus === 'pending'
            ? '待报销'
            : tx.reimbursableStatus === 'settled'
              ? '已报销'
              : '支出';
      }

      if (delta > 0) totalIn += delta;
      if (delta < 0) totalOut += Math.abs(delta);

      const ledgerBook = multiLedgers
        ? (snapshot.ledgers ?? []).find((l) => l.id === getTransactionLedgerId(tx))
        : null;

      let group = groupMap.get(monthKey);
      if (!group) {
        group = {
          monthKey,
          label: groupLabel,
          rangeLabel,
          inflow: 0,
          outflow: 0,
          items: [],
        };
        groupMap.set(monthKey, group);
      }

      if (delta > 0) group.inflow += delta;
      if (delta < 0) group.outflow += Math.abs(delta);

      group.items.push({
        tx,
        delta,
        icon,
        title,
        subtitle,
        timeText: formatShortTime(tx.occurredAt),
        ledgerName: ledgerBook ? `${ledgerBook.icon}${ledgerBook.name}` : null,
      });
    }

    const groups = Array.from(groupMap.values()).sort((a, b) =>
      a.monthKey < b.monthKey ? 1 : -1
    );

    return {
      monthGroups: groups,
      totalInflow: totalIn,
      totalOutflow: totalOut,
      totalCount: related.length,
    };
  }, [
    snapshot.transactions,
    snapshot.accounts,
    snapshot.categories,
    snapshot.ledgers,
    accountId,
    multiLedgers,
    useBillingCycle,
    billingDay,
  ]);

  const isMonthExpanded = (monthKey: string, idx: number): boolean => {
    if (monthKey in expandedMap) return Boolean(expandedMap[monthKey]);
    // 默认展开最近一个月，其余月份折叠
    return idx === 0;
  };

  const toggleMonth = (monthKey: string, idx: number) => {
    const currentlyOpen = isMonthExpanded(monthKey, idx);
    setExpandedMap((prev) => ({ ...prev, [monthKey]: !currentlyOpen }));
  };

  const allExpanded =
    monthGroups.length > 0 &&
    monthGroups.every((g, idx) => isMonthExpanded(g.monthKey, idx));

  const toggleAllMonths = () => {
    const nextState = !allExpanded;
    const nextMap: Record<string, boolean> = {};
    for (const g of monthGroups) {
      nextMap[g.monthKey] = nextState;
    }
    setExpandedMap(nextMap);
  };

  const handlePressTx = (tx: Transaction) => {
    if (tx.type === 'reimbursement_settle' || tx.reimbursableStatus === 'settled') {
      setToast('已核销的报销记录请在明细页查看或撤销');
      setTimeout(() => setToast(null), 2200);
      return;
    }
    onEditTransaction(tx);
  };

  const isLiability = account?.kind === 'liability';
  const bal = account?.currentBalance ?? 0;

  return (
    <View style={styles.screen} {...edgeBackResponder.panHandlers}>
      <ToastBanner message={toast} type="info" />

      {/* 顶部返回栏 + 账户信息 */}
      <View style={styles.topBar}>
        <Pressable
          style={({ pressed }) => [styles.backBtn, pressed && { opacity: 0.7 }]}
          onPress={onBack}
        >
          <Text style={styles.backBtnText}>‹ 资产</Text>
        </Pressable>

        <View style={styles.titleBlock}>
          <Text style={styles.titleText} numberOfLines={1}>
            {account ? `${account.icon} ${account.name}` : '账户流水'}
          </Text>
          <Text style={styles.subTypeText} numberOfLines={1}>
            {[
              accountTypeName,
              isLiability && account?.billingDay ? `账单日 ${account.billingDay}日` : null,
              isLiability && account?.repaymentDay ? `还款日 ${account.repaymentDay}日` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>
        </View>

        <View style={styles.balBlock}>
          <Text style={styles.balLabel}>
            {isLiability && bal < 0 ? '当前欠款' : '当前余额'}
          </Text>
          <Text
            style={[
              styles.balVal,
              isLiability && bal < 0 && { color: COLORS.income },
            ]}
          >
            {formatCents(isLiability && bal < 0 ? Math.abs(bal) : bal, { showSymbol: true })}
          </Text>
        </View>
      </View>

      {/* 汇总条 + 全部展开/折叠 */}
      <View style={styles.summaryStrip}>
        <View style={styles.summaryNums}>
          <Text style={styles.summaryMeta}>共 {totalCount} 笔</Text>
          <Text style={[styles.summaryMeta, { color: COLORS.income }]}>
            流入 +{formatCents(totalInflow)}
          </Text>
          <Text style={[styles.summaryMeta, { color: COLORS.expense }]}>
            流出 -{formatCents(totalOutflow)}
          </Text>
        </View>
        {monthGroups.length > 1 && (
          <Pressable style={styles.toggleAllBtn} onPress={toggleAllMonths}>
            <Text style={styles.toggleAllText}>
              {allExpanded ? '全部折叠' : '全部展开'}
            </Text>
          </Pressable>
        )}
      </View>

      {/* 信用/负债账户按账单周期提示 */}
      {isLiability && (
        <View style={styles.cycleBanner}>
          <Text style={styles.cycleBannerText}>
            {useBillingCycle
              ? `📅 按记账周期分组（每月 ${billingDay} 日出账，周期为上月次日至本月账单日）`
              : '💡 未设置账单日，当前按自然月分组；可在资产页编辑该账户设置账单日与还款日'}
          </Text>
        </View>
      )}

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {monthGroups.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyIcon}>📄</Text>
            <Text style={styles.emptyTitle}>该账户暂无流水记录</Text>
            <Text style={styles.emptySub}>记账时选择该账户后，所有流入流出将按月汇总展示在此</Text>
          </View>
        ) : (
          monthGroups.map((group, idx) => {
            const expanded = isMonthExpanded(group.monthKey, idx);
            return (
              <View key={group.monthKey} style={styles.monthCard}>
                <Pressable
                  style={({ pressed }) => [
                    styles.monthHeader,
                    pressed && { backgroundColor: COLORS.bgMuted },
                  ]}
                  onPress={() => toggleMonth(group.monthKey, idx)}
                >
                  <View style={styles.monthHeaderLeft}>
                    <Text style={styles.chevron}>{expanded ? '▾' : '▸'}</Text>
                    <Text style={styles.monthLabel}>{group.label}</Text>
                    {group.rangeLabel ? (
                      <Text style={styles.cycleRangeTag}>{group.rangeLabel}</Text>
                    ) : null}
                    <Text style={styles.monthCount}>{group.items.length}笔</Text>
                  </View>
                  <View style={styles.monthTotals}>
                    {group.inflow > 0 && (
                      <Text style={[styles.monthTotalText, { color: COLORS.income }]}>
                        +{formatCents(group.inflow)}
                      </Text>
                    )}
                    {group.outflow > 0 && (
                      <Text style={[styles.monthTotalText, { color: COLORS.expense }]}>
                        -{formatCents(group.outflow)}
                      </Text>
                    )}
                  </View>
                </Pressable>

                {expanded &&
                  group.items.map((item) => {
                    const amountColor =
                      item.tx.type === 'balance_adjustment'
                        ? COLORS.transfer
                        : item.delta > 0
                          ? COLORS.income
                          : item.delta < 0
                            ? COLORS.expense
                            : COLORS.textSecondary;
                    const amountText =
                      item.delta > 0
                        ? `+${formatCents(item.delta, { showSymbol: true })}`
                        : item.delta < 0
                          ? `-${formatCents(Math.abs(item.delta), { showSymbol: true })}`
                          : formatCents(0, { showSymbol: true });

                    return (
                      <Pressable
                        key={item.tx.id}
                        style={({ pressed }) => [
                          styles.txRow,
                          pressed && { backgroundColor: COLORS.bgMuted },
                        ]}
                        onPress={() => handlePressTx(item.tx)}
                      >
                        <View
                          style={[
                            styles.txIconBox,
                            { backgroundColor: `${amountColor}14` },
                          ]}
                        >
                          <Text style={{ fontSize: 16 }}>{item.icon}</Text>
                        </View>
                        <View style={styles.txMiddle}>
                          <View style={styles.txTitleRow}>
                            <Text style={styles.txTitle} numberOfLines={1}>
                              {item.title}
                            </Text>
                            {item.ledgerName && (
                              <View style={styles.ledgerBadge}>
                                <Text style={styles.ledgerBadgeText}>{item.ledgerName}</Text>
                              </View>
                            )}
                          </View>
                          <Text style={styles.txSub} numberOfLines={1}>
                            {item.timeText} · {item.subtitle}
                            {item.tx.merchant ? ` · ${item.tx.merchant}` : ''}
                          </Text>
                          {item.tx.note ? (
                            <Text style={styles.txNote}>{item.tx.note}</Text>
                          ) : null}
                        </View>
                        <Text style={[styles.txAmount, { color: amountColor }]}>
                          {amountText}
                        </Text>
                      </Pressable>
                    );
                  })}
              </View>
            );
          })
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: COLORS.bgCanvas,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.bgCard,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
    gap: 8,
  },
  backBtn: {
    backgroundColor: COLORS.primarySoft,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  backBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  titleBlock: {
    flex: 1,
  },
  titleText: {
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.textPrimary,
  },
  subTypeText: {
    fontSize: 11,
    color: COLORS.textMuted,
    marginTop: 1,
  },
  balBlock: {
    alignItems: 'flex-end',
  },
  balLabel: {
    fontSize: 10,
    color: COLORS.textMuted,
  },
  balVal: {
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.textPrimary,
  },
  summaryStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: COLORS.bgCard,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  summaryNums: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flexWrap: 'wrap',
    flex: 1,
  },
  summaryMeta: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  toggleAllBtn: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: COLORS.primarySoft,
  },
  toggleAllText: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.textSecondary,
  },
  cycleBanner: {
    backgroundColor: COLORS.accentSoft,
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  cycleBannerText: {
    fontSize: 11,
    color: COLORS.accent,
    fontWeight: '500',
  },
  cycleRangeTag: {
    fontSize: 11,
    color: COLORS.textSecondary,
    backgroundColor: COLORS.primarySoft,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 5,
    fontWeight: '600',
  },
  scrollContent: {
    padding: 8,
    paddingBottom: 60,
    gap: 6,
  },
  emptyCard: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 12,
    padding: 28,
    alignItems: 'center',
    marginTop: 12,
  },
  emptyIcon: {
    fontSize: 32,
    marginBottom: 8,
  },
  emptyTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  emptySub: {
    fontSize: 12,
    color: COLORS.textMuted,
    marginTop: 4,
    textAlign: 'center',
  },
  monthCard: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 12,
    overflow: 'hidden',
  },
  monthHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 9,
    backgroundColor: '#FAFBFD',
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  monthHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  chevron: {
    fontSize: 13,
    color: COLORS.textSecondary,
    width: 14,
    textAlign: 'center',
  },
  monthLabel: {
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.textPrimary,
  },
  monthCount: {
    fontSize: 11,
    color: COLORS.textMuted,
    fontWeight: '600',
  },
  monthTotals: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  monthTotalText: {
    fontSize: 12,
    fontWeight: '700',
  },
  txRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  txIconBox: {
    width: 32,
    height: 32,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 9,
  },
  txMiddle: {
    flex: 1,
    marginRight: 8,
  },
  txTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  txTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textPrimary,
    flexShrink: 1,
  },
  ledgerBadge: {
    backgroundColor: COLORS.primarySoft,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 5,
  },
  ledgerBadgeText: {
    fontSize: 10,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  txSub: {
    fontSize: 11,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  txNote: {
    fontSize: 11,
    color: COLORS.textSecondary,
    marginTop: 2,
    lineHeight: 15,
  },
  txAmount: {
    fontSize: 14,
    fontWeight: '700',
  },
});
