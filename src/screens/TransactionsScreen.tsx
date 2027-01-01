import React, { useCallback, useMemo, useState } from 'react';
import {
  Modal,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { AutoFocusTextInput, useModalKeyboardPadding } from '../components/AutoFocusTextInput';
import { AccountCategoryPicker } from '../components/AccountCategoryPicker';
import { ConfirmDialog, ToastBanner } from '../components/ConfirmDialog';
import { DayTotal, MonthCalendar } from '../components/MonthCalendar';
import { QuickModal } from '../components/QuickModal';
import { COLORS } from '../constants/theme';
import { getOtherCreatorName, getTransactionCreatorName, isOtherCreator } from '../engine/claimEngine';
import {
  canUserEditTransaction,
  getLedgerMembers,
  isSharedLedger,
} from '../engine/ledgerAccess';
import { useStableCallback } from '../hooks/useStableCallback';
import {
  computeMonthlySummary,
  getCategoryDisplayPath,
  getRefundedAmountForExpense,
  getTransactionLedgerId,
  groupTransactionsByDay,
  queryFilteredTransactions,
  resolveTransactionAccountName,
  resolveTransactionCategoryDisplay,
} from '../engine/ledgerEngine';
import { computeMonthlyBudgetOverview } from '../engine/v3Engine';
import { ledgerActions, useLedgerStore } from '../store/ledgerStore';
import {
  ALL_LEDGERS_VIEW_ID,
  DEFAULT_LEDGER_ID,
  LedgerSnapshot,
  Transaction,
  TransactionType,
} from '../types/ledger';
import {
  formatDateInput,
  formatDateTimeShort,
  formatDayHeader,
  getYearMonth,
  parseDateInputToTimestamp,
  shiftMonth,
} from '../utils/date';
import { centsToPlainInput, formatCents, yuanToCents } from '../utils/money';

export interface TransactionsScreenProps {
  snapshot: LedgerSnapshot;
  externalFilterAccountId: string | null;
  onClearExternalFilterAccount: () => void;
  onOpenNewRecord: (occurredAt?: number) => void;
  onEditTransaction: (tx: Transaction) => void;
  onOpenBudgetSetup: () => void;
}

export function TransactionsScreen({
  snapshot,
  externalFilterAccountId,
  onClearExternalFilterAccount,
  onOpenNewRecord,
  onEditTransaction,
  onOpenBudgetSetup,
}: TransactionsScreenProps) {
  const [nowYm] = useState(() => getYearMonth(Date.now()));
  const [year, setYear] = useState(nowYm.year);
  const [month, setMonth] = useState(nowYm.month);

  // 日历左右滑动切换月份（向左滑 = 下月，向右滑 = 上月）。
  // PanResponder 只创建一次；月份经稳定回调读取最新值，避免闭包过期
  const handleSwipeMonth = useStableCallback((dx: number) => {
    if (Math.abs(dx) < 40) return;
    const next = shiftMonth(year, month, dx < 0 ? 1 : -1);
    setYear(next.year);
    setMonth(next.month);
  });
  const swipeResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_e, g) =>
          Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
        onPanResponderRelease: (_e, g) => handleSwipeMonth(g.dx),
      }),
    [handleSwipeMonth]
  );

  const [showYmPicker, setShowYmPicker] = useState(false);
  const [pickerYear, setPickerYear] = useState(nowYm.year);
  const [filterAccountId, setFilterAccountId] = useState<string | null>(externalFilterAccountId);
  const [filterCategoryId, setFilterCategoryId] = useState<string | null>(null);
  const [filterTagId, setFilterTagId] = useState<string | null>(null);
  const [filterType, setFilterType] = useState<TransactionType | 'all'>('all');
  const [keyword, setKeyword] = useState('');
  /** 共享账本：按记账人筛选（null = 全部成员） */
  const [filterCreatedBy, setFilterCreatedBy] = useState<string | null>(null);
  const [activeFilterDrawer, setActiveFilterDrawer] = useState<
    'account' | 'category' | 'tag' | 'type' | 'creator' | null
  >(null);
  const sync = useLedgerStore().sync;
  /** 权限判断用的当前登录用户（未登录为 null：本地数据照常可编辑） */
  const currentUserId = sync.session?.userId ?? null;
  /** 记账人展示用的「我」：退出登录后本地数据仍归上一位账号，避免把自己的流水显示成「👤 成员」 */
  const selfUserId = sync.session?.userId ?? sync.lastOwnerUserId ?? null;

  // 资产页点进某账户时套用外部筛选：在渲染期对比上一次的值直接应用（不经过 effect）
  const [appliedExternalFilter, setAppliedExternalFilter] = useState(externalFilterAccountId);
  if (appliedExternalFilter !== externalFilterAccountId) {
    setAppliedExternalFilter(externalFilterAccountId);
    if (externalFilterAccountId) setFilterAccountId(externalFilterAccountId);
  }

  const activeLedgerId = snapshot.activeLedgerId ?? DEFAULT_LEDGER_ID;
  const isAllLedgersView = activeLedgerId === ALL_LEDGERS_VIEW_ID;

  // 共享账本的记账人选项：成员缓存 + 本月流水中出现过的其他记账人（成员缓存尚未同步时兜底）
  const creatorOptions = useMemo(() => {
    const options = new Map<string, string>();
    const ledgerIds = isAllLedgersView
      ? (snapshot.ledgers ?? []).map((l) => l.id)
      : [activeLedgerId];
    for (const ledgerId of ledgerIds) {
      for (const m of getLedgerMembers(snapshot, ledgerId)) {
        options.set(m.userId, m.displayName || '成员');
      }
    }
    for (const tx of snapshot.transactions) {
      // 未登录的本机记录（createdBy = local）与本人不算「他人」，不进筛选
      if (tx.createdBy && isOtherCreator(tx.createdBy, selfUserId) && !options.has(tx.createdBy)) {
        options.set(tx.createdBy, getTransactionCreatorName(tx, snapshot.ledgerMembers) || '成员');
      }
    }
    return Array.from(options.entries())
      .filter(([userId]) => userId !== selfUserId)
      .map(([userId, name]) => ({ userId, name }));
  }, [snapshot, activeLedgerId, isAllLedgersView, selfUserId]);
  const showCreatorFilter =
    creatorOptions.length > 0 ||
    (isAllLedgersView
      ? (snapshot.ledgers ?? []).some((l) => isSharedLedger(snapshot, l.id))
      : isSharedLedger(snapshot, activeLedgerId));

  /** 他人记的流水：只读展示（显示记账人徽章；编辑 / 删除 / 退款按权限隐藏）。本人与本机记录不显示 */
  const creatorBadgeOf = (tx: Transaction): string | null =>
    getOtherCreatorName(tx, snapshot.ledgerMembers, selfUserId);
  const canModify = (tx: Transaction) => canUserEditTransaction(snapshot, tx, currentUserId);

  const monthlySummary = useMemo(
    () => computeMonthlySummary(snapshot, year, month, activeLedgerId),
    [snapshot, year, month, activeLedgerId]
  );

  const budgetOverview = useMemo(
    () => computeMonthlyBudgetOverview(snapshot, year, month, activeLedgerId),
    [snapshot, year, month, activeLedgerId]
  );

  const filteredTransactions = useMemo(
    () =>
      queryFilteredTransactions(snapshot, {
        ledgerId: activeLedgerId,
        year,
        month,
        accountId: filterAccountId,
        categoryId: filterCategoryId,
        tagId: filterTagId,
        type: filterType,
        keyword,
        createdBy: filterCreatedBy,
      }),
    [
      snapshot,
      activeLedgerId,
      year,
      month,
      filterAccountId,
      filterCategoryId,
      filterTagId,
      filterType,
      keyword,
      filterCreatedBy,
    ]
  );

  // 日历每日汇总（不受筛选条件影响）
  const calendarTotals = useMemo(() => {
    const all = queryFilteredTransactions(snapshot, {
      ledgerId: activeLedgerId,
      year,
      month,
      accountId: null,
      categoryId: null,
      tagId: null,
      type: 'all',
      keyword: '',
    });
    const map = new Map<string, DayTotal>();
    for (const g of groupTransactionsByDay(snapshot, all)) {
      map.set(g.dateKey, { expense: g.dayExpense, income: g.dayIncome });
    }
    return map;
  }, [snapshot, activeLedgerId, year, month]);

  const dayGroups = useMemo(
    () => groupTransactionsByDay(snapshot, filteredTransactions),
    [snapshot, filteredTransactions]
  );

  // 账单详情与操作弹窗
  const [detailTx, setDetailTx] = useState<Transaction | null>(null);
  // 关闭动画期间保留上一次内容，避免抽屉先变空再收起（渲染期记录最后一次非空的 detailTx）
  const [lastDetailTx, setLastDetailTx] = useState<Transaction | null>(null);
  if (detailTx && detailTx !== lastDetailTx) setLastDetailTx(detailTx);
  const shownDetailTx = detailTx ?? lastDetailTx;
  const [confirmDeleteTx, setConfirmDeleteTx] = useState<Transaction | null>(null);

  // 发起退款弹窗状态
  const [refundTargetTx, setRefundTargetTx] = useState<Transaction | null>(null);
  const [refundAmountInput, setRefundAmountInput] = useState('');
  const [refundAccountId, setRefundAccountId] = useState('');
  const [refundDateInput, setRefundDateInput] = useState('');
  const [refundNote, setRefundNote] = useState('');
  const refundKb = useModalKeyboardPadding(refundTargetTx !== null);

  const [toast, setToast] = useState<{ text: string; type: 'info' | 'error' | 'success' } | null>(
    null
  );

  const showToast = (text: string, type: 'info' | 'error' | 'success' = 'info') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 2600);
  };

  const hasAnyFilter =
    Boolean(filterAccountId) ||
    Boolean(filterCategoryId) ||
    Boolean(filterTagId) ||
    filterType !== 'all' ||
    Boolean(filterCreatedBy) ||
    keyword.trim().length > 0;

  const clearAllFilters = () => {
    setFilterAccountId(null);
    setFilterCategoryId(null);
    setFilterTagId(null);
    setFilterType('all');
    setFilterCreatedBy(null);
    setKeyword('');
    setActiveFilterDrawer(null);
    onClearExternalFilterAccount();
  };

  // useCallback：详情弹窗的 JSX 写在渲染期 IIFE 里，编译器推断不出该函数只在事件中调用
  const openRefundModal = useCallback((tx: Transaction) => {
    const refunded = getRefundedAmountForExpense(snapshot, tx.id);
    const remaining = Math.max(0, tx.amount - refunded);
    setDetailTx(null);
    setRefundTargetTx(tx);
    setRefundAmountInput(centsToPlainInput(remaining));
    setRefundAccountId(tx.accountId);
    setRefundDateInput(formatDateInput(Date.now()));
    setRefundNote('');
  }, [snapshot]);

  const handleConfirmRefund = () => {
    if (!refundTargetTx) return;
    const cents = yuanToCents(refundAmountInput);
    if (Number.isNaN(cents) || cents <= 0) {
      showToast('请输入大于 0 的退款金额', 'error');
      return;
    }
    try {
      const occurredAt = parseDateInputToTimestamp(refundDateInput, Date.now());
      ledgerActions.createRefund({
        parentExpenseId: refundTargetTx.id,
        amount: cents,
        refundAccountId,
        occurredAt,
        note: refundNote.trim() || undefined,
      });
      setRefundTargetTx(null);
      showToast('退款已入账，并自动冲抵原支出月份消费统计', 'success');
    } catch (err: any) {
      showToast(err?.message || '退款失败', 'error');
    }
  };

  const getTransactionVisual = (tx: Transaction) => {
    // 账户 / 分类优先读本地；共享账本中对方使用本机不存在的账户或自定义分类时，回退到流水上的名称快照（只读展示）
    const accountName = resolveTransactionAccountName(snapshot, tx.accountId, tx.accountLabel);
    const toAccountName = resolveTransactionAccountName(snapshot, tx.toAccountId, tx.toAccountLabel);

    if (tx.type === 'transfer') {
      const transferCat = resolveTransactionCategoryDisplay(
        snapshot,
        tx.categoryId,
        tx.categoryLabel
      );
      const hasTransferCat = Boolean(tx.categoryId);
      const baseSub = hasTransferCat ? transferCat.label : '内部转账';
      return {
        icon: hasTransferCat ? transferCat.icon : '⇄',
        color: COLORS.transfer,
        title: `${accountName} ➔ ${toAccountName}`,
        amountText: formatCents(tx.amount, { showSymbol: true }),
        amountColor: COLORS.transfer,
        accountSubtitle:
          tx.feeAmount > 0
            ? `${baseSub} · 手续费 ¥${formatCents(tx.feeAmount)}`
            : baseSub,
      };
    }

    if (tx.type === 'balance_adjustment') {
      return {
        icon: '⚖️',
        color: COLORS.transfer,
        title: '余额调整（平账）',
        amountText: formatCents(tx.amount, { showSymbol: true, showPlus: true }),
        amountColor: COLORS.transfer,
        accountSubtitle: accountName,
      };
    }

    if (tx.type === 'reimbursement_settle') {
      return {
        icon: '🧾',
        color: COLORS.income,
        title: '报销核销入账',
        amountText: formatCents(tx.amount, { showSymbol: true, showPlus: true }),
        amountColor: COLORS.income,
        accountSubtitle: `入账至 ${accountName}`,
      };
    }

    const catInfo = resolveTransactionCategoryDisplay(snapshot, tx.categoryId, tx.categoryLabel);

    if (tx.type === 'refund') {
      return {
        icon: '↩️',
        color: COLORS.income,
        title: `退款 · ${catInfo.label}`,
        amountText: formatCents(tx.amount, { showSymbol: true, showPlus: true }),
        amountColor: COLORS.income,
        accountSubtitle: `退回 ${accountName}`,
      };
    }

    if (tx.type === 'income') {
      return {
        icon: catInfo.icon,
        color: COLORS.income,
        title: catInfo.label,
        amountText: formatCents(tx.amount, { showSymbol: true, showPlus: true }),
        amountColor: COLORS.income,
        accountSubtitle: accountName,
      };
    }

    // expense
    return {
      icon: catInfo.icon,
      color: COLORS.expense,
      title: catInfo.label,
      amountText: `-${formatCents(tx.amount, { showSymbol: true })}`,
      amountColor: COLORS.expense,
      accountSubtitle: accountName,
    };
  };

  const selectedAccFilterName = filterAccountId
    ? snapshot.accounts.find((a) => a.id === filterAccountId)?.name ?? '账户'
    : '全部账户';
  const selectedCatFilterName = filterCategoryId
    ? getCategoryDisplayPath(snapshot.categories, filterCategoryId).label
    : '全部分类';
  const selectedTagFilterName = filterTagId
    ? `#${snapshot.tags.find((t) => t.id === filterTagId)?.name ?? '标签'}`
    : '全部标签';
  const selectedCreatorFilterName = filterCreatedBy
    ? `👤 ${filterCreatedBy === selfUserId ? '仅看我' : creatorOptions.find((c) => c.userId === filterCreatedBy)?.name ?? '成员'}`
    : '全部成员';

  const typeLabelMap: Record<TransactionType | 'all', string> = {
    all: '全部类型',
    expense: '仅支出',
    income: '仅收入',
    transfer: '仅转账',
    refund: '仅退款',
    reimbursement_settle: '报销收款',
    balance_adjustment: '平账记录',
  };

  return (
    <View style={styles.screen}>
      <ToastBanner message={toast?.text ?? null} type={toast?.type} />

      <Modal
        visible={showYmPicker}
        transparent
        animationType="fade"
        onRequestClose={() => setShowYmPicker(false)}
      >
        <Pressable style={styles.ymBackdrop} onPress={() => setShowYmPicker(false)}>
          <Pressable style={styles.ymSheet} onPress={() => {}}>
            <View style={styles.ymYearRow}>
              <Pressable style={styles.monthArrowBtn} onPress={() => setPickerYear((y) => y - 1)}>
                <Text style={styles.monthArrowText}>‹</Text>
              </Pressable>
              <Text style={styles.monthTitle}>{pickerYear}年</Text>
              <Pressable style={styles.monthArrowBtn} onPress={() => setPickerYear((y) => y + 1)}>
                <Text style={styles.monthArrowText}>›</Text>
              </Pressable>
            </View>
            <View style={styles.ymGrid}>
              {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => {
                const active = pickerYear === year && m === month;
                const isNow = pickerYear === nowYm.year && m === nowYm.month;
                return (
                  <Pressable
                    key={m}
                    style={[styles.ymCell, active && styles.ymCellActive]}
                    onPress={() => {
                      setYear(pickerYear);
                      setMonth(m);
                      setShowYmPicker(false);
                    }}
                  >
                    <Text style={[styles.ymCellText, active && styles.ymCellTextActive]}>
                      {m}月{isNow && !active ? '·今' : ''}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Pressable
              style={styles.ymTodayBtn}
              onPress={() => {
                setYear(nowYm.year);
                setMonth(nowYm.month);
                setShowYmPicker(false);
              }}
            >
              <Text style={styles.ymTodayText}>回到本月</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        stickyHeaderIndices={[0]}
        showsVerticalScrollIndicator={false}
      >
        {/* 顶部月度收支卡片（中式红收绿支） */}
        <View style={styles.stickyWrap}>
        <View style={styles.summaryCard}>
          <View style={styles.monthBar}>
            <Pressable
              style={styles.monthArrowBtn}
              onPress={() => {
                const prev = shiftMonth(year, month, -1);
                setYear(prev.year);
                setMonth(prev.month);
              }}
            >
              <Text style={styles.monthArrowText}>‹ 上月</Text>
            </Pressable>

            <Pressable
              onPress={() => {
                setPickerYear(year);
                setShowYmPicker(true);
              }}
            >
              <Text style={styles.monthTitle}>
                {year}年{month}月 ▾
              </Text>
            </Pressable>

            <Pressable
              style={styles.monthArrowBtn}
              onPress={() => {
                const next = shiftMonth(year, month, 1);
                setYear(next.year);
                setMonth(next.month);
              }}
            >
              <Text style={styles.monthArrowText}>下月 ›</Text>
            </Pressable>
          </View>

          <View style={styles.metricsRow}>
            <View style={styles.metricCol}>
              <Text style={styles.metricLabel}>本月支出</Text>
              <Text style={[styles.metricMainValue, { color: COLORS.expense }]}>
                {formatCents(monthlySummary.totalExpense, { showSymbol: true })}
              </Text>
            </View>

            <View style={styles.metricCol}>
              <Text style={styles.metricLabel}>本月收入</Text>
              <Text style={[styles.metricMainValue, { color: COLORS.income }]}>
                {monthlySummary.totalIncome > 0 ? '+' : ''}
                {formatCents(monthlySummary.totalIncome, { showSymbol: true })}
              </Text>
            </View>

            <View style={styles.metricCol}>
              <Text style={styles.metricLabel}>月度结余</Text>
              <Text
                style={[
                  styles.metricMainValue,
                  {
                    color:
                      monthlySummary.netBalance > 0
                        ? COLORS.income
                        : monthlySummary.netBalance < 0
                          ? COLORS.expense
                          : COLORS.textSecondary,
                  },
                ]}
              >
                {formatCents(monthlySummary.netBalance, { showSymbol: true, showPlus: true })}
              </Text>
            </View>
          </View>

          {/* 月度总预算实时进度与超支预警条 */}
          {budgetOverview.total.hasBudget ? (
            <Pressable style={styles.budgetBarBox} onPress={onOpenBudgetSetup}>
              <View style={styles.budgetTopLine}>
                <Text style={styles.budgetLabelText}>
                  🎯 月预算 ¥{formatCents(budgetOverview.total.limit)}
                </Text>
                <Text
                  style={[
                    styles.budgetRemainText,
                    {
                      color:
                        budgetOverview.total.status === 'over'
                          ? COLORS.income
                          : budgetOverview.total.status === 'warning'
                            ? COLORS.reimburse
                            : COLORS.expense,
                    },
                  ]}
                >
                  {budgetOverview.total.remaining >= 0
                    ? `剩余 ¥${formatCents(budgetOverview.total.remaining)}${
                        budgetOverview.total.dailyAvailable > 0
                          ? ` · 日均可用 ¥${formatCents(budgetOverview.total.dailyAvailable)}`
                          : ''
                      }`
                    : `⚠️ 已超支 ¥${formatCents(Math.abs(budgetOverview.total.remaining))}`}
                </Text>
              </View>
              <View style={styles.budgetTrack}>
                <View
                  style={[
                    styles.budgetFill,
                    {
                      width: `${Math.min(100, Math.max(3, budgetOverview.total.ratio * 100))}%`,
                      backgroundColor:
                        budgetOverview.total.status === 'over'
                          ? COLORS.income
                          : budgetOverview.total.status === 'warning'
                            ? COLORS.reimburse
                            : COLORS.expense,
                    },
                  ]}
                />
              </View>
            </Pressable>
          ) : (
            <Pressable style={styles.setBudgetEntry} onPress={onOpenBudgetSetup}>
              <Text style={styles.setBudgetEntryText}>
                🎯 + 设置月度与分类预算，实时监控剩余额度与超支提醒 ›
              </Text>
            </Pressable>
          )}
        </View>
        </View>

        {/* 当月日历：点击日期直接记当天的账 */}
        <View style={styles.calendarCard} {...swipeResponder.panHandlers}>
          <MonthCalendar
            year={year}
            month={month}
            dayTotals={calendarTotals}
            onSelectDay={(ts) => onOpenNewRecord(ts)}
          />
        </View>

        {/* 搜索与多维筛选栏 */}
        <View style={styles.filterSection}>
          <TextInput
            style={styles.searchInput}
            value={keyword}
            onChangeText={setKeyword}
            placeholder="🔍 搜索备注、商户、分类或 #标签..."
            placeholderTextColor={COLORS.textMuted}
          />

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.filterPillsRow}
          >
            <Pressable
              style={[styles.filterPill, filterAccountId && styles.filterPillActive]}
              onPress={() =>
                setActiveFilterDrawer(activeFilterDrawer === 'account' ? null : 'account')
              }
            >
              <Text
                style={[styles.filterPillText, filterAccountId && styles.filterPillTextActive]}
              >
                {selectedAccFilterName} ▾
              </Text>
            </Pressable>

            <Pressable
              style={[styles.filterPill, filterCategoryId && styles.filterPillActive]}
              onPress={() =>
                setActiveFilterDrawer(activeFilterDrawer === 'category' ? null : 'category')
              }
            >
              <Text
                style={[styles.filterPillText, filterCategoryId && styles.filterPillTextActive]}
              >
                {selectedCatFilterName} ▾
              </Text>
            </Pressable>

            <Pressable
              style={[styles.filterPill, filterTagId && styles.filterPillActive]}
              onPress={() => setActiveFilterDrawer(activeFilterDrawer === 'tag' ? null : 'tag')}
            >
              <Text style={[styles.filterPillText, filterTagId && styles.filterPillTextActive]}>
                {selectedTagFilterName} ▾
              </Text>
            </Pressable>

            <Pressable
              style={[styles.filterPill, filterType !== 'all' && styles.filterPillActive]}
              onPress={() => setActiveFilterDrawer(activeFilterDrawer === 'type' ? null : 'type')}
            >
              <Text
                style={[styles.filterPillText, filterType !== 'all' && styles.filterPillTextActive]}
              >
                {typeLabelMap[filterType]} ▾
              </Text>
            </Pressable>

            {showCreatorFilter && (
              <Pressable
                style={[styles.filterPill, filterCreatedBy && styles.filterPillActive]}
                onPress={() =>
                  setActiveFilterDrawer(activeFilterDrawer === 'creator' ? null : 'creator')
                }
              >
                <Text style={[styles.filterPillText, filterCreatedBy && styles.filterPillTextActive]}>
                  {selectedCreatorFilterName} ▾
                </Text>
              </Pressable>
            )}

            {hasAnyFilter && (
              <Pressable style={styles.clearFilterPill} onPress={clearAllFilters}>
                <Text style={styles.clearFilterText}>✕ 重置筛选</Text>
              </Pressable>
            )}
          </ScrollView>

          {/* 展开的筛选选项面板 */}
          {activeFilterDrawer === 'account' && (
            <View style={styles.drawerBox}>
              <Pressable
                style={[styles.drawerChip, !filterAccountId && styles.drawerChipActive]}
                onPress={() => {
                  setFilterAccountId(null);
                  onClearExternalFilterAccount();
                  setActiveFilterDrawer(null);
                }}
              >
                <Text
                  style={[styles.drawerChipText, !filterAccountId && styles.drawerChipTextActive]}
                >
                  全部账户
                </Text>
              </Pressable>
              {snapshot.accounts.map((acc) => (
                <Pressable
                  key={acc.id}
                  style={[styles.drawerChip, filterAccountId === acc.id && styles.drawerChipActive]}
                  onPress={() => {
                    setFilterAccountId(acc.id);
                    setActiveFilterDrawer(null);
                  }}
                >
                  <Text
                    style={[
                      styles.drawerChipText,
                      filterAccountId === acc.id && styles.drawerChipTextActive,
                    ]}
                  >
                    {acc.icon} {acc.name}
                  </Text>
                </Pressable>
              ))}
            </View>
          )}

          {activeFilterDrawer === 'category' && (
            <View style={styles.drawerBox}>
              <Pressable
                style={[styles.drawerChip, !filterCategoryId && styles.drawerChipActive]}
                onPress={() => {
                  setFilterCategoryId(null);
                  setActiveFilterDrawer(null);
                }}
              >
                <Text
                  style={[styles.drawerChipText, !filterCategoryId && styles.drawerChipTextActive]}
                >
                  全部分类
                </Text>
              </Pressable>
              {snapshot.categories
                .filter((c) => !c.isArchived && c.parentId === null)
                .map((cat) => (
                  <Pressable
                    key={cat.id}
                    style={[
                      styles.drawerChip,
                      filterCategoryId === cat.id && styles.drawerChipActive,
                    ]}
                    onPress={() => {
                      setFilterCategoryId(cat.id);
                      setActiveFilterDrawer(null);
                    }}
                  >
                    <Text
                      style={[
                        styles.drawerChipText,
                        filterCategoryId === cat.id && styles.drawerChipTextActive,
                      ]}
                    >
                      {cat.icon} {cat.name}
                    </Text>
                  </Pressable>
                ))}
            </View>
          )}

          {activeFilterDrawer === 'tag' && (
            <View style={styles.drawerBox}>
              <Pressable
                style={[styles.drawerChip, !filterTagId && styles.drawerChipActive]}
                onPress={() => {
                  setFilterTagId(null);
                  setActiveFilterDrawer(null);
                }}
              >
                <Text style={[styles.drawerChipText, !filterTagId && styles.drawerChipTextActive]}>
                  全部标签
                </Text>
              </Pressable>
              {snapshot.tags
                .filter((t) => !t.isArchived)
                .map((tag) => (
                  <Pressable
                    key={tag.id}
                    style={[styles.drawerChip, filterTagId === tag.id && styles.drawerChipActive]}
                    onPress={() => {
                      setFilterTagId(tag.id);
                      setActiveFilterDrawer(null);
                    }}
                  >
                    <Text
                      style={[
                        styles.drawerChipText,
                        filterTagId === tag.id && styles.drawerChipTextActive,
                      ]}
                    >
                      #{tag.name}
                    </Text>
                  </Pressable>
                ))}
            </View>
          )}

          {activeFilterDrawer === 'type' && (
            <View style={styles.drawerBox}>
              {(
                [
                  'all',
                  'expense',
                  'income',
                  'transfer',
                  'refund',
                  'reimbursement_settle',
                  'balance_adjustment',
                ] as const
              ).map((tp) => (
                <Pressable
                  key={tp}
                  style={[styles.drawerChip, filterType === tp && styles.drawerChipActive]}
                  onPress={() => {
                    setFilterType(tp);
                    setActiveFilterDrawer(null);
                  }}
                >
                  <Text
                    style={[
                      styles.drawerChipText,
                      filterType === tp && styles.drawerChipTextActive,
                    ]}
                  >
                    {typeLabelMap[tp]}
                  </Text>
                </Pressable>
              ))}
            </View>
          )}

          {activeFilterDrawer === 'creator' && (
            <View style={styles.drawerBox}>
              <Pressable
                style={[styles.drawerChip, !filterCreatedBy && styles.drawerChipActive]}
                onPress={() => {
                  setFilterCreatedBy(null);
                  setActiveFilterDrawer(null);
                }}
              >
                <Text style={[styles.drawerChipText, !filterCreatedBy && styles.drawerChipTextActive]}>
                  全部成员
                </Text>
              </Pressable>
              {selfUserId && (
                <Pressable
                  style={[styles.drawerChip, filterCreatedBy === selfUserId && styles.drawerChipActive]}
                  onPress={() => {
                    setFilterCreatedBy(selfUserId);
                    setActiveFilterDrawer(null);
                  }}
                >
                  <Text
                    style={[
                      styles.drawerChipText,
                      filterCreatedBy === selfUserId && styles.drawerChipTextActive,
                    ]}
                  >
                    仅看我
                  </Text>
                </Pressable>
              )}
              {creatorOptions.map((creator) => (
                <Pressable
                  key={creator.userId}
                  style={[styles.drawerChip, filterCreatedBy === creator.userId && styles.drawerChipActive]}
                  onPress={() => {
                    setFilterCreatedBy(creator.userId);
                    setActiveFilterDrawer(null);
                  }}
                >
                  <Text
                    style={[
                      styles.drawerChipText,
                      filterCreatedBy === creator.userId && styles.drawerChipTextActive,
                    ]}
                  >
                    👤 {creator.name}
                  </Text>
                </Pressable>
              ))}
            </View>
          )}
        </View>

        {/* 按日分组流水列表 */}
        {dayGroups.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyEmoji}>📒</Text>
            <Text style={styles.emptyTitle}>
              {hasAnyFilter ? '没有符合筛选条件的账单' : `${month}月还没有记账记录`}
            </Text>
            <Text style={styles.emptySub}>
              {hasAnyFilter ? '可尝试清空筛选条件查看全部流水' : '点击下方「+ 记一笔」开启清晰账本'}
            </Text>
            {!hasAnyFilter && (
              <Pressable style={styles.emptyCtaBtn} onPress={() => onOpenNewRecord()}>
                <Text style={styles.emptyCtaText}>+ 立即记一笔</Text>
              </Pressable>
            )}
          </View>
        ) : (
          dayGroups.map((group) => (
            <View key={group.dateKey} style={styles.dayCard}>
              <View style={styles.dayHeader}>
                <Text style={styles.dayHeaderDate}>{formatDayHeader(group.dateKey)}</Text>
                <View style={styles.dayTotalsRow}>
                  {group.dayIncome > 0 && (
                    <Text style={[styles.dayTotalText, { color: COLORS.income }]}>
                      收 +{formatCents(group.dayIncome)}
                    </Text>
                  )}
                  {group.dayExpense > 0 && (
                    <Text style={[styles.dayTotalText, { color: COLORS.expense }]}>
                      支 -{formatCents(group.dayExpense)}
                    </Text>
                  )}
                </View>
              </View>

              {group.transactions.map((tx) => {
                const vis = getTransactionVisual(tx);
                const refunded =
                  tx.type === 'expense' ? getRefundedAmountForExpense(snapshot, tx.id) : 0;
                const netPaid = Math.max(0, tx.amount - refunded);
                const txTags = tx.tagIds
                  .map((id) => snapshot.tags.find((t) => t.id === id))
                  .filter(Boolean);
                const txBook = isAllLedgersView
                  ? (snapshot.ledgers ?? []).find(
                      (l) => l.id === getTransactionLedgerId(tx)
                    )
                  : null;

                return (
                  <Pressable
                    key={tx.id}
                    style={({ pressed }) => [
                      styles.txRow,
                      pressed && { backgroundColor: '#F8FAFC' },
                    ]}
                    onPress={() => setDetailTx(tx)}
                  >
                    <View style={[styles.txIconBox, { backgroundColor: `${vis.color}14` }]}>
                      <Text style={{ fontSize: 17 }}>{vis.icon}</Text>
                    </View>

                    <View style={styles.txMiddle}>
                      <View style={styles.txTitleRow}>
                        <Text style={styles.txTitle} numberOfLines={1}>
                          {vis.title}
                        </Text>

                        {tx.reimbursableStatus === 'pending' && (
                          <View style={[styles.statusBadge, { backgroundColor: COLORS.reimburseSoft }]}>
                            <Text style={[styles.statusBadgeText, { color: COLORS.reimburse }]}>
                              待报销
                            </Text>
                          </View>
                        )}
                        {tx.reimbursableStatus === 'settled' && (
                          <View style={[styles.statusBadge, { backgroundColor: COLORS.expenseSoft }]}>
                            <Text style={[styles.statusBadgeText, { color: COLORS.expense }]}>
                              已报销
                            </Text>
                          </View>
                        )}
                      </View>

                      <Text style={styles.txSub} numberOfLines={1}>
                        {String(new Date(tx.occurredAt).getHours()).padStart(2, '0')}:
                        {String(new Date(tx.occurredAt).getMinutes()).padStart(2, '0')} ·{' '}
                        {vis.accountSubtitle}
                        {tx.merchant ? ` · ${tx.merchant}` : ''}
                      </Text>

                      {tx.note ? (
                        <Text style={styles.txNote}>{tx.note}</Text>
                      ) : null}

                      {(refunded > 0 || txTags.length > 0 || Boolean(txBook) || creatorBadgeOf(tx)) && (
                        <View style={styles.badgesWrap}>
                          {creatorBadgeOf(tx) && (
                            <View style={[styles.statusBadge, { backgroundColor: COLORS.accentSoft }]}>
                              <Text style={[styles.statusBadgeText, { color: COLORS.accent }]}>
                                👤 {creatorBadgeOf(tx)}
                              </Text>
                            </View>
                          )}
                          {txBook && (
                            <View style={styles.ledgerBadge}>
                              <Text style={styles.ledgerBadgeText}>
                                {txBook.icon} {txBook.name}
                              </Text>
                            </View>
                          )}
                          {refunded > 0 && (
                            <View style={styles.refundInfoBadge}>
                              <Text style={styles.refundInfoText}>
                                已退 ¥{formatCents(refunded)} · 实付 ¥{formatCents(netPaid)}
                              </Text>
                            </View>
                          )}
                          {txTags.map((tg) =>
                            tg ? (
                              <View
                                key={tg.id}
                                style={[styles.tagBadge, { backgroundColor: `${tg.color}15` }]}
                              >
                                <Text style={[styles.tagBadgeText, { color: tg.color }]}>
                                  #{tg.name}
                                </Text>
                              </View>
                            ) : null
                          )}
                        </View>
                      )}
                    </View>

                    <View style={styles.txRight}>
                      <Text style={[styles.txAmount, { color: vis.amountColor }]}>
                        {vis.amountText}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          ))
        )}
      </ScrollView>

      {/* 账单详情与操作抽屉 */}
      <QuickModal
        visible={detailTx !== null}
        onRequestClose={() => setDetailTx(null)}
        openDuration={150}
        closeDuration={110}
      >
          <View style={styles.detailSheet}>
            {shownDetailTx && ((detailTx) => {
              const vis = getTransactionVisual(detailTx);
              const refunded =
                detailTx.type === 'expense'
                  ? getRefundedAmountForExpense(snapshot, detailTx.id)
                  : 0;
              const canRefund =
                detailTx.type === 'expense' &&
                detailTx.reimbursableStatus !== 'settled' &&
                detailTx.amount - refunded > 0;
              const editable = canModify(detailTx);
              const canEdit =
                editable &&
                detailTx.type !== 'reimbursement_settle' &&
                detailTx.reimbursableStatus !== 'settled';
              const canRefundAllowed = editable && canRefund;

              return (
                <>
                  <View style={styles.detailHeader}>
                    <Text style={styles.detailTitle}>
                      {vis.icon} {vis.title}
                    </Text>
                    <Text style={[styles.detailAmount, { color: vis.amountColor }]}>
                      {vis.amountText}
                    </Text>
                  </View>

                  <View style={styles.detailInfoList}>
                    {creatorBadgeOf(detailTx) && (
                      <View style={styles.detailInfoRow}>
                        <Text style={styles.detailInfoLabel}>记账人</Text>
                        <Text style={styles.detailInfoVal}>👤 {creatorBadgeOf(detailTx)}</Text>
                      </View>
                    )}
                    <View style={styles.detailInfoRow}>
                      <Text style={styles.detailInfoLabel}>账户</Text>
                      <Text style={styles.detailInfoVal}>{vis.accountSubtitle}</Text>
                    </View>
                    {detailTx.merchant ? (
                      <View style={styles.detailInfoRow}>
                        <Text style={styles.detailInfoLabel}>商户</Text>
                        <Text style={styles.detailInfoVal}>{detailTx.merchant}</Text>
                      </View>
                    ) : null}
                    <View style={styles.detailInfoRow}>
                      <Text style={styles.detailInfoLabel}>发生时间</Text>
                      <Text style={styles.detailInfoVal}>
                        {formatDateTimeShort(detailTx.occurredAt)}
                      </Text>
                    </View>
                    {refunded > 0 && (
                      <View style={styles.detailInfoRow}>
                        <Text style={styles.detailInfoLabel}>退款情况</Text>
                        <Text style={[styles.detailInfoVal, { color: COLORS.income }]}>
                          已退 ¥{formatCents(refunded)}（实付 ¥
                          {formatCents(Math.max(0, detailTx.amount - refunded))}）
                        </Text>
                      </View>
                    )}
                    {detailTx.note ? (
                      <View style={styles.detailInfoRow}>
                        <Text style={styles.detailInfoLabel}>备注</Text>
                        <Text style={styles.detailInfoVal}>{detailTx.note}</Text>
                      </View>
                    ) : null}
                  </View>

                  <View style={styles.detailActionsCol}>
                    {canRefundAllowed && (
                      <Pressable
                        style={[styles.detailActionBtn, { backgroundColor: COLORS.incomeSoft }]}
                        onPress={() => openRefundModal(detailTx)}
                      >
                        <Text style={[styles.detailActionText, { color: COLORS.income }]}>
                          ↩️ 发起退款（冲抵原支出分类）
                        </Text>
                      </Pressable>
                    )}

                    {canEdit && (
                      <Pressable
                        style={[styles.detailActionBtn, { backgroundColor: COLORS.primarySoft }]}
                        onPress={() => {
                          const target = detailTx;
                          setDetailTx(null);
                          onEditTransaction(target);
                        }}
                      >
                        <Text style={styles.detailActionText}>✏️ 编辑这笔账单</Text>
                      </Pressable>
                    )}

                    {editable && (
                      <Pressable
                        style={[styles.detailActionBtn, { backgroundColor: '#FEF2F2' }]}
                        onPress={() => {
                          const target = detailTx;
                          setDetailTx(null);
                          setConfirmDeleteTx(target);
                        }}
                      >
                        <Text style={[styles.detailActionText, { color: COLORS.danger }]}>
                          🗑️ 删除账单并回滚余额
                        </Text>
                      </Pressable>
                    )}
                    {!editable && creatorBadgeOf(detailTx) && (
                      <Text style={styles.readOnlyHint}>
                        👤 该账单由 {creatorBadgeOf(detailTx)} 记录，你只能查看
                      </Text>
                    )}
                  </View>
                </>
              );
            })(shownDetailTx)}
          </View>
      </QuickModal>

      {/* 发起退款弹窗：限制最大高度，固定顶部标题与底部按钮栏，中间表单区域可滚动 */}
      <Modal
        visible={refundTargetTx !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setRefundTargetTx(null)}
      >
        <Pressable
          onLayout={refundKb.onLayout}
          style={[
            styles.sheetBackdrop,
            refundKb.paddingBottom > 0 && { paddingBottom: refundKb.paddingBottom },
          ]}
          onPress={() => setRefundTargetTx(null)}
        >
          <Pressable style={styles.refundModal} onPress={(e) => e.stopPropagation()}>
            {refundTargetTx && (() => {
              const refunded = getRefundedAmountForExpense(snapshot, refundTargetTx.id);
              const remaining = Math.max(0, refundTargetTx.amount - refunded);
              return (
                <>
                  <View style={styles.refundModalHeader}>
                    <Text style={styles.refundModalTitle}>发起订单退款</Text>
                  </View>

                  <ScrollView
                    contentContainerStyle={styles.refundModalBody}
                    showsVerticalScrollIndicator={true}
                    persistentScrollbar={true}
                    keyboardShouldPersistTaps="handled"
                  >
                    <Text style={styles.refundModalDesc}>
                      原支出 ¥{formatCents(refundTargetTx.amount)}，当前剩余可退 ¥
                      {formatCents(remaining)}。跨月退款将按到账日更新账户余额，并自动回溯冲减原消费月份统计。
                    </Text>

                    <Text style={styles.fieldLabel}>退款金额 (元)</Text>
                    <AutoFocusTextInput
                      focusWhen={refundTargetTx !== null}
                      style={styles.fieldInput}
                      value={refundAmountInput}
                      onChangeText={setRefundAmountInput}
                      keyboardType="decimal-pad"
                      placeholder="0.00"
                      placeholderTextColor={COLORS.textMuted}
                    />

                    <Text style={styles.fieldLabel}>退回至账户</Text>
                    <AccountCategoryPicker
                      snapshot={snapshot}
                      selectedAccountId={refundAccountId}
                      onSelect={setRefundAccountId}
                    />

                    <Text style={styles.fieldLabel}>实际退款到账日期</Text>
                    <TextInput
                      style={styles.fieldInput}
                      value={refundDateInput}
                      onChangeText={setRefundDateInput}
                      placeholder="YYYY-MM-DD"
                      placeholderTextColor={COLORS.textMuted}
                    />

                    <Text style={styles.fieldLabel}>退款备注（可选）</Text>
                    <TextInput
                      style={styles.fieldInput}
                      value={refundNote}
                      onChangeText={setRefundNote}
                      placeholder="例如：退货退款"
                      placeholderTextColor={COLORS.textMuted}
                    />
                  </ScrollView>

                  <View style={styles.refundModalBtns}>
                    <Pressable
                      style={[styles.modalBtn, { backgroundColor: COLORS.primarySoft }]}
                      onPress={() => setRefundTargetTx(null)}
                    >
                      <Text style={{ fontSize: 15, fontWeight: '600', color: COLORS.textSecondary }}>
                        取消
                      </Text>
                    </Pressable>
                    <Pressable
                      style={[styles.modalBtn, { backgroundColor: COLORS.primary }]}
                      onPress={handleConfirmRefund}
                    >
                      <Text style={{ fontSize: 15, fontWeight: '600', color: COLORS.textInverse }}>
                        确认退款入账
                      </Text>
                    </Pressable>
                  </View>
                </>
              );
            })()}
          </Pressable>
        </Pressable>
      </Modal>

      <ConfirmDialog
        visible={confirmDeleteTx !== null}
        title="删除账单"
        message={
          confirmDeleteTx?.type === 'reimbursement_settle'
            ? '删除该笔报销收款记录后，账户余额将回退，且关联的垫付支出单会自动恢复为“待报销”状态。确认删除吗？'
            : '删除后关联账户余额将自动回滚重算（若该支出单含退款记录也将一并清理）。确认删除吗？'
        }
        confirmLabel="确认删除"
        destructive
        onCancel={() => setConfirmDeleteTx(null)}
        onConfirm={() => {
          if (!confirmDeleteTx) return;
          try {
            ledgerActions.deleteTransaction(confirmDeleteTx.id);
            showToast('账单已删除，账户余额已同步回滚', 'success');
          } catch (err: any) {
            showToast(err?.message || '删除失败', 'error');
          }
          setConfirmDeleteTx(null);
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
    padding: 8,
    paddingTop: 0,
    paddingBottom: 80,
    gap: 6,
  },
  ymBackdrop: {
    flex: 1,
    backgroundColor: COLORS.bgOverlay,
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
  ymSheet: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 12,
    padding: 12,
    gap: 10,
  },
  ymYearRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  ymGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  ymCell: {
    width: '23.5%',
    paddingVertical: 9,
    borderRadius: 8,
    alignItems: 'center',
    backgroundColor: COLORS.bgMuted,
  },
  ymCellActive: {
    backgroundColor: COLORS.primary,
  },
  ymCellText: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  ymCellTextActive: {
    color: COLORS.textInverse,
  },
  ymTodayBtn: {
    alignItems: 'center',
    paddingVertical: 8,
  },
  ymTodayText: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.accent,
  },
  stickyWrap: {
    backgroundColor: COLORS.bgCanvas,
    paddingTop: 8,
    paddingBottom: 6,
    marginBottom: -6,
    zIndex: 2,
  },
  summaryCard: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 12,
    padding: 10,
  },
  calendarCard: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 12,
    paddingHorizontal: 6,
    paddingVertical: 8,
  },
  monthBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  monthArrowBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: COLORS.primarySoft,
  },
  monthArrowText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  monthTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: COLORS.textPrimary,
  },
  metricsRow: {
    flexDirection: 'row',
    gap: 6,
  },
  metricCol: {
    flex: 1,
    backgroundColor: COLORS.bgMuted,
    borderRadius: 8,
    paddingVertical: 7,
    paddingHorizontal: 9,
  },
  metricLabel: {
    fontSize: 12,
    color: COLORS.textSecondary,
    fontWeight: '500',
  },
  metricMainValue: {
    fontSize: 16,
    fontWeight: '800',
    marginTop: 2,
  },
  balanceFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
  },
  balanceFooterLabel: {
    fontSize: 13,
    color: COLORS.textSecondary,
    fontWeight: '500',
  },
  balanceFooterValue: {
    fontSize: 15,
    fontWeight: '700',
  },
  budgetBarBox: {
    marginTop: 8,
    backgroundColor: COLORS.bgMuted,
    borderRadius: 8,
    padding: 8,
    gap: 4,
  },
  budgetTopLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  budgetLabelText: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textSecondary,
  },
  budgetRemainText: {
    fontSize: 12,
    fontWeight: '700',
  },
  budgetTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: '#E5E7EB',
    overflow: 'hidden',
  },
  budgetFill: {
    height: '100%',
    borderRadius: 3,
  },
  setBudgetEntry: {
    marginTop: 8,
    paddingTop: 7,
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
  },
  setBudgetEntryText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.accent,
    textAlign: 'center',
  },
  ledgerBadge: {
    backgroundColor: COLORS.primarySoft,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  ledgerBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.textSecondary,
  },
  filterSection: {
    gap: 6,
  },
  searchInput: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    fontSize: 13,
    color: COLORS.textPrimary,
  },
  filterPillsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  filterPill: {
    backgroundColor: COLORS.bgCard,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  filterPillActive: {
    backgroundColor: COLORS.primary,
  },
  filterPillText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  filterPillTextActive: {
    color: COLORS.textInverse,
  },
  clearFilterPill: {
    backgroundColor: '#FEE2E2',
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 10,
  },
  readOnlyHint: {
    fontSize: 12,
    lineHeight: 18,
    color: COLORS.textMuted,
    textAlign: 'center',
  },
  clearFilterText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.danger,
  },
  drawerBox: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 14,
    padding: 10,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  drawerChip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 9,
    backgroundColor: COLORS.primarySoft,
  },
  drawerChipActive: {
    backgroundColor: COLORS.primary,
  },
  drawerChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  drawerChipTextActive: {
    color: COLORS.textInverse,
  },
  emptyCard: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 18,
    padding: 32,
    alignItems: 'center',
    marginTop: 8,
  },
  emptyEmoji: {
    fontSize: 36,
    marginBottom: 10,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  emptySub: {
    fontSize: 13,
    color: COLORS.textMuted,
    marginTop: 6,
    textAlign: 'center',
  },
  emptyCtaBtn: {
    marginTop: 16,
    backgroundColor: COLORS.primary,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 12,
  },
  emptyCtaText: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textInverse,
  },
  dayCard: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 12,
    overflow: 'hidden',
  },
  dayHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
    backgroundColor: '#FAFBFD',
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  dayHeaderDate: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textSecondary,
  },
  dayTotalsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  dayTotalText: {
    fontSize: 12,
    fontWeight: '600',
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
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  txMiddle: {
    flex: 1,
    marginRight: 8,
  },
  txTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  txTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.textPrimary,
    flexShrink: 1,
  },
  statusBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  statusBadgeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  txSub: {
    fontSize: 12,
    color: COLORS.textMuted,
    marginTop: 1,
  },
  txNote: {
    fontSize: 12,
    color: COLORS.textSecondary,
    marginTop: 2,
    lineHeight: 16,
  },
  badgesWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
    marginTop: 5,
  },
  refundInfoBadge: {
    backgroundColor: COLORS.incomeSoft,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  refundInfoText: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.income,
  },
  tagBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  tagBadgeText: {
    fontSize: 11,
    fontWeight: '600',
  },
  txRight: {
    alignItems: 'flex-end',
  },
  txAmount: {
    fontSize: 15,
    fontWeight: '700',
  },
  sheetBackdrop: {
    flex: 1,
    backgroundColor: COLORS.bgOverlay,
    justifyContent: 'flex-end',
  },
  detailSheet: {
    backgroundColor: COLORS.bgCard,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 20,
    paddingBottom: 32,
  },
  detailHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  detailTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: COLORS.textPrimary,
    flex: 1,
    marginRight: 8,
  },
  detailAmount: {
    fontSize: 20,
    fontWeight: '800',
  },
  detailInfoList: {
    paddingVertical: 12,
    gap: 10,
  },
  detailInfoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 12,
  },
  detailInfoLabel: {
    fontSize: 13,
    color: COLORS.textMuted,
  },
  detailInfoVal: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textPrimary,
    flex: 1,
    textAlign: 'right',
  },
  detailActionsCol: {
    gap: 10,
    marginTop: 8,
  },
  detailActionBtn: {
    paddingVertical: 13,
    borderRadius: 12,
    alignItems: 'center',
  },
  detailActionText: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  refundModal: {
    backgroundColor: COLORS.bgCard,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: '88%',
    // 键盘弹起（遮罩补齐 paddingBottom）时随可用高度收缩，配合内部 ScrollView 滚动，避免顶部被顶出屏幕
    flexShrink: 1,
    overflow: 'hidden',
  },
  refundModalHeader: {
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  refundModalTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  refundModalBody: {
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 4,
  },
  refundModalDesc: {
    fontSize: 12,
    lineHeight: 18,
    color: COLORS.textSecondary,
    marginBottom: 4,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textSecondary,
    marginTop: 10,
    marginBottom: 6,
  },
  fieldInput: {
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 15,
    color: COLORS.textPrimary,
  },
  refundModalBtns: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 20,
    paddingTop: 14,
    paddingBottom: 32,
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
  },
  modalBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 12,
    alignItems: 'center',
  },
});
