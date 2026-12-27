import React, { useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { MonthCalendar, DayTotal } from '../components/MonthCalendar';
import { YearCalendar } from '../components/YearCalendar';
import { DonutChart, DonutSlice, TrendBarChart, TrendMetricMode } from '../components/ReportCharts';
import { COLORS } from '../constants/theme';
import { getOtherCreatorName, getTransactionCreatorName, isOtherCreator } from '../engine/claimEngine';
import { canUserEditTransaction, getLedgerMembers, isSharedLedger } from '../engine/ledgerAccess';
import {
  resolveTransactionAccountName,
  resolveTransactionCategoryDisplay,
} from '../engine/ledgerEngine';
import {
  computeMerchantReport,
  computePeriodReport,
  computeTagSpecialReport,
  MerchantStatItem,
  PrimaryCategoryStatItem,
  ReportPeriod,
  TagStatItem,
} from '../engine/reportEngine';
import { computeMonthlyBudgetOverview } from '../engine/v3Engine';
import { useLedgerStore } from '../store/ledgerStore';
import { DEFAULT_LEDGER_ID, LedgerSnapshot, Transaction } from '../types/ledger';
import { formatDateTimeShort, getYearMonth, shiftMonth } from '../utils/date';
import { formatCents } from '../utils/money';
import { useNow } from '../hooks/useNow';

export interface ReportsScreenProps {
  snapshot: LedgerSnapshot;
  onEditTransaction?: (tx: Transaction) => void;
  onOpenBudgetSetup?: () => void;
}

export function ReportsScreen({
  snapshot,
  onEditTransaction,
  onOpenBudgetSetup,
}: ReportsScreenProps) {
  const [nowYm] = useState(() => getYearMonth(Date.now()));
  const [periodMode, setPeriodMode] = useState<'month' | 'year'>('month');
  const [year, setYear] = useState(nowYm.year);
  const [month, setMonth] = useState(nowYm.month);

  // 趋势图指标与选中桶
  const [trendMetric, setTrendMetric] = useState<TrendMetricMode>('expense');
  const [selectedTrendIdx, setSelectedTrendIdx] = useState<number | null>(null);

  // 底部面板：分类构成 vs 预算监控 vs 标签专项 vs 商户统计
  const [analysisTab, setAnalysisTab] = useState<'category' | 'budget' | 'tag' | 'merchant'>('category');
  const [categoryDirection, setCategoryDirection] = useState<'expense' | 'income'>('expense');
  const [selectedDonutCatId, setSelectedDonutCatId] = useState<string | null>(null);

  // 标签专项范围：全量跨月累计 vs 仅当前周期
  const [tagScope, setTagScope] = useState<'all_time' | 'current_period'>('all_time');
  // 商户统计范围：全量跨月累计 vs 仅当前周期（与标签专项一致）
  const [merchantScope, setMerchantScope] = useState<'all_time' | 'current_period'>('all_time');
  const [drillMerchantName, setDrillMerchantName] = useState<string | null>(null);
  const [merchantDrillSortBy, setMerchantDrillSortBy] = useState<'amount' | 'time'>('amount');

  // 共享账本：按记账人筛选（null = 全部成员）；报表按筛选后的流水子集统计
  const [filterCreatedBy, setFilterCreatedBy] = useState<string | null>(null);
  const sync = useLedgerStore().sync;
  /** 权限判断用的当前登录用户（未登录为 null） */
  const currentUserId = sync.session?.userId ?? null;
  /** 记账人展示用的「我」：退出登录后本地数据仍归上一位账号，避免把自己的流水显示成「👤 成员」 */
  const selfUserId = sync.session?.userId ?? sync.lastOwnerUserId ?? null;

  // 一级分类下钻弹窗状态
  const [drillCatId, setDrillCatId] = useState<string | null>(null);
  const [drillSubFilter, setDrillSubFilter] = useState<string | null | 'ALL'>('ALL');
  const [drillSortBy, setDrillSortBy] = useState<'amount' | 'time'>('amount');

  // 标签专项下钻弹窗状态
  const [drillTagId, setDrillTagId] = useState<string | null>(null);
  const [tagDrillSortBy, setTagDrillSortBy] = useState<'amount' | 'time'>('amount');

  const period: ReportPeriod = useMemo(
    () =>
      periodMode === 'month'
        ? { mode: 'month', year, month }
        : { mode: 'year', year },
    [periodMode, year, month]
  );

  const activeLedgerId = snapshot.activeLedgerId ?? DEFAULT_LEDGER_ID;

  // 共享账本的成员筛选：所有报表都基于筛选后的流水子集计算，账户余额不受影响
  const reportSnapshot = useMemo(
    () =>
      filterCreatedBy
        ? { ...snapshot, transactions: snapshot.transactions.filter((tx) => tx.createdBy === filterCreatedBy) }
        : snapshot,
    [snapshot, filterCreatedBy]
  );
  const creatorOptions = useMemo(() => {
    const options = new Map<string, string>();
    for (const m of getLedgerMembers(snapshot, activeLedgerId)) {
      options.set(m.userId, m.displayName || '成员');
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
  }, [snapshot, activeLedgerId, selfUserId]);
  const showCreatorFilter = creatorOptions.length > 0 || isSharedLedger(snapshot, activeLedgerId);
  /** 他人记的流水显示记账人徽章；本人与本机记录不显示 */
  const creatorBadgeOf = (tx: Transaction): string | null =>
    getOtherCreatorName(tx, snapshot.ledgerMembers, selfUserId);

  // 「当前时间」取自分钟级时钟（渲染期不能直接调用 Date.now()），跨分钟自动重算
  const now = useNow();
  const report = useMemo(
    () => computePeriodReport(reportSnapshot, period, now, activeLedgerId),
    [reportSnapshot, period, now, activeLedgerId]
  );

  const budgetOverview = useMemo(
    () => computeMonthlyBudgetOverview(reportSnapshot, year, month, activeLedgerId),
    [reportSnapshot, year, month, activeLedgerId]
  );

  const tagStats = useMemo(
    () =>
      computeTagSpecialReport(
        reportSnapshot,
        tagScope === 'all_time' ? null : period,
        activeLedgerId
      ),
    [reportSnapshot, tagScope, period, activeLedgerId]
  );

  const merchantStats: MerchantStatItem[] = useMemo(
    () =>
      computeMerchantReport(
        reportSnapshot,
        merchantScope === 'all_time' ? null : period,
        activeLedgerId
      ),
    [reportSnapshot, merchantScope, period, activeLedgerId]
  );

  const drillMerchant: MerchantStatItem | null = useMemo(
    () =>
      drillMerchantName
        ? merchantStats.find((m) => m.merchant === drillMerchantName) ?? null
        : null,
    [drillMerchantName, merchantStats]
  );

  const handleShiftPeriod = (offset: number) => {
    setSelectedTrendIdx(null);
    setSelectedDonutCatId(null);
    if (periodMode === 'month') {
      const next = shiftMonth(year, month, offset);
      setYear(next.year);
      setMonth(next.month);
    } else {
      setYear((y) => y + offset);
    }
  };

  const [showPicker, setShowPicker] = useState(false);
  const [pickerYear, setPickerYear] = useState(nowYm.year);

  const handleResetToNow = () => {
    const cur = getYearMonth(Date.now());
    setYear(cur.year);
    setMonth(cur.month);
    setSelectedTrendIdx(null);
  };

  const activeCategoryList: PrimaryCategoryStatItem[] =
    categoryDirection === 'expense' ? report.expenseCategories : report.incomeCategories;

  const activeCategoryTotal =
    categoryDirection === 'expense' ? report.totalExpense : report.totalIncome;

  const calendarDayTotals = useMemo(() => {
    const map = new Map<string, DayTotal>();
    if (periodMode !== 'month') return map;
    report.trendBuckets.forEach((b, i) => {
      const key = `${year}-${String(month).padStart(2, '0')}-${String(i + 1).padStart(2, '0')}`;
      map.set(key, { expense: b.expense, income: b.income });
    });
    return map;
  }, [report, periodMode, year, month]);

  const donutSlices: DonutSlice[] = useMemo(
    () =>
      activeCategoryList.map((c) => ({
        id: c.primaryCategoryId,
        name: c.name,
        icon: c.icon,
        amount: c.amount,
        ratio: c.ratio,
        color: c.color,
      })),
    [activeCategoryList]
  );

  const drillCategory = useMemo(
    () =>
      drillCatId
        ? activeCategoryList.find((c) => c.primaryCategoryId === drillCatId) ?? null
        : null,
    [activeCategoryList, drillCatId]
  );

  const drillTag: TagStatItem | null = useMemo(
    () => (drillTagId ? tagStats.find((t) => t.tagId === drillTagId) ?? null : null),
    [tagStats, drillTagId]
  );

  const openCategoryDrillDown = (cat: PrimaryCategoryStatItem) => {
    setDrillCatId(cat.primaryCategoryId);
    setDrillSubFilter('ALL');
    setDrillSortBy('amount');
  };

  return (
    <View style={styles.screen}>
      <Modal
        visible={showPicker}
        transparent
        animationType="fade"
        onRequestClose={() => setShowPicker(false)}
      >
        <Pressable style={styles.pkBackdrop} onPress={() => setShowPicker(false)}>
          <Pressable style={styles.pkSheet} onPress={() => {}}>
            {periodMode === 'month' ? (
              <>
                <View style={styles.pkYearRow}>
                  <Pressable style={styles.stepArrow} onPress={() => setPickerYear((y) => y - 1)}>
                    <Text style={styles.stepArrowText}>‹</Text>
                  </Pressable>
                  <Text style={styles.periodTitle}>{pickerYear}年</Text>
                  <Pressable style={styles.stepArrow} onPress={() => setPickerYear((y) => y + 1)}>
                    <Text style={styles.stepArrowText}>›</Text>
                  </Pressable>
                </View>
                <View style={styles.pkGrid}>
                  {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => {
                    const active = pickerYear === year && m === month;
                    return (
                      <Pressable
                        key={m}
                        style={[styles.pkCell, active && styles.pkCellActive]}
                        onPress={() => {
                          setYear(pickerYear);
                          setMonth(m);
                          setSelectedTrendIdx(null);
                          setShowPicker(false);
                        }}
                      >
                        <Text style={[styles.pkCellText, active && styles.pkCellTextActive]}>
                          {m}月
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </>
            ) : (
              <View style={styles.pkGrid}>
                {Array.from({ length: 12 }, (_, i) => nowYm.year - 8 + i).map((y) => {
                  const active = y === year;
                  return (
                    <Pressable
                      key={y}
                      style={[styles.pkCell, active && styles.pkCellActive]}
                      onPress={() => {
                        setYear(y);
                        setSelectedTrendIdx(null);
                        setShowPicker(false);
                      }}
                    >
                      <Text style={[styles.pkCellText, active && styles.pkCellTextActive]}>
                        {y}年
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            )}
            <Pressable
              style={styles.pkNowBtn}
              onPress={() => {
                handleResetToNow();
                setShowPicker(false);
              }}
            >
              <Text style={styles.pkNowText}>回到本{periodMode === 'month' ? '月' : '年'}</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* 1. 顶部周期切换与收支总览卡 */}
        <View style={styles.overviewCard}>
          <View style={styles.topControlRow}>
            <View style={styles.modeSegment}>
              <Pressable
                style={[styles.modeBtn, periodMode === 'month' && styles.modeBtnActive]}
                onPress={() => {
                  setPeriodMode('month');
                  setSelectedTrendIdx(null);
                }}
              >
                <Text
                  style={[
                    styles.modeBtnText,
                    periodMode === 'month' && styles.modeBtnTextActive,
                  ]}
                >
                  月度报表
                </Text>
              </Pressable>
              <Pressable
                style={[styles.modeBtn, periodMode === 'year' && styles.modeBtnActive]}
                onPress={() => {
                  setPeriodMode('year');
                  setSelectedTrendIdx(null);
                }}
              >
                <Text
                  style={[
                    styles.modeBtnText,
                    periodMode === 'year' && styles.modeBtnTextActive,
                  ]}
                >
                  年度报表
                </Text>
              </Pressable>
            </View>

            <View style={styles.periodStepper}>
              <Pressable style={styles.stepArrow} onPress={() => handleShiftPeriod(-1)}>
                <Text style={styles.stepArrowText}>‹</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  setPickerYear(year);
                  setShowPicker(true);
                }}
              >
                <Text style={styles.periodTitle}>
                  {periodMode === 'month' ? `${year}年${month}月` : `${year}年`} ▾
                </Text>
              </Pressable>
              <Pressable style={styles.stepArrow} onPress={() => handleShiftPeriod(1)}>
                <Text style={styles.stepArrowText}>›</Text>
              </Pressable>
            </View>
          </View>

          {showCreatorFilter && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.creatorChipsRow}
            >
              <Pressable
                style={[styles.creatorChip, !filterCreatedBy && styles.creatorChipActive]}
                onPress={() => setFilterCreatedBy(null)}
              >
                <Text style={[styles.creatorChipText, !filterCreatedBy && styles.creatorChipTextActive]}>
                  全部成员
                </Text>
              </Pressable>
              {selfUserId && (
                <Pressable
                  style={[styles.creatorChip, filterCreatedBy === selfUserId && styles.creatorChipActive]}
                  onPress={() => setFilterCreatedBy(selfUserId)}
                >
                  <Text
                    style={[
                      styles.creatorChipText,
                      filterCreatedBy === selfUserId && styles.creatorChipTextActive,
                    ]}
                  >
                    仅看我
                  </Text>
                </Pressable>
              )}
              {creatorOptions.map((creator) => (
                <Pressable
                  key={creator.userId}
                  style={[styles.creatorChip, filterCreatedBy === creator.userId && styles.creatorChipActive]}
                  onPress={() => setFilterCreatedBy(creator.userId)}
                >
                  <Text
                    style={[
                      styles.creatorChipText,
                      filterCreatedBy === creator.userId && styles.creatorChipTextActive,
                    ]}
                  >
                    👤 {creator.name}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          )}

          <View style={styles.kpiGrid}>
            <View style={styles.kpiBox}>
              <Text style={styles.kpiLabel}>
                总支出 ({report.expenseCount}笔)
              </Text>
              <Text style={[styles.kpiMainVal, { color: COLORS.expense }]}>
                ¥{formatCents(report.totalExpense)}
              </Text>
            </View>

            <View style={styles.kpiBox}>
              <Text style={styles.kpiLabel}>
                总收入 ({report.incomeCount}笔)
              </Text>
              <Text style={[styles.kpiMainVal, { color: COLORS.income }]}>
                {report.totalIncome > 0 ? '+' : ''}¥{formatCents(report.totalIncome)}
              </Text>
            </View>
          </View>

          <View style={styles.subKpiRow}>
            <View style={styles.subKpiItem}>
              <Text style={styles.subKpiLabel}>期间结余</Text>
              <Text
                style={[
                  styles.subKpiVal,
                  {
                    color:
                      report.netBalance > 0
                        ? COLORS.income
                        : report.netBalance < 0
                          ? COLORS.expense
                          : COLORS.textPrimary,
                  },
                ]}
              >
                {formatCents(report.netBalance, { showSymbol: true, showPlus: true })}
              </Text>
            </View>

            <View style={styles.subKpiDivider} />

            <View style={styles.subKpiItem}>
              <Text style={styles.subKpiLabel}>{report.averageUnitLabel}</Text>
              <Text style={styles.subKpiVal}>¥{formatCents(report.averageExpense)}</Text>
            </View>

            <View style={styles.subKpiDivider} />

            <View style={styles.subKpiItem}>
              <Text style={styles.subKpiLabel}>支出峰值</Text>
              <Text style={styles.subKpiVal} numberOfLines={1}>
                {report.peakBucketLabel ? report.peakBucketLabel : '—'}
              </Text>
            </View>
          </View>
        </View>

        {/* 月历 / 年历：每天（每月）收支金额 */}
        <View style={styles.card}>
          <View style={styles.cardHeaderRow}>
            <Text style={styles.cardTitle}>
              {periodMode === 'month' ? `${month}月日历` : `${year}年 12个月`}
            </Text>
          </View>
          {periodMode === 'month' ? (
            <MonthCalendar
              year={year}
              month={month}
              dayTotals={calendarDayTotals}
              onSelectDay={() => {}}
            />
          ) : (
            <YearCalendar
              monthTotals={report.trendBuckets.map((b) => ({ expense: b.expense, income: b.income }))}
              currentMonth={year === nowYm.year ? nowYm.month : null}
              onSelectMonth={(m) => {
                setPeriodMode('month');
                setMonth(m);
              }}
            />
          )}
        </View>

        {/* 2. 月/年收支趋势图卡 */}
        <View style={styles.card}>
          <View style={styles.cardHeaderRow}>
            <Text style={styles.cardTitle}>
              {periodMode === 'month' ? '每日趋势' : '月度趋势'}
            </Text>
            <View style={styles.miniTabs}>
              {(
                [
                  { k: 'expense', l: '支出' },
                  { k: 'income', l: '收入' },
                  { k: 'both', l: '对比' },
                ] as const
              ).map((m) => (
                <Pressable
                  key={m.k}
                  style={[styles.miniTabBtn, trendMetric === m.k && styles.miniTabBtnActive]}
                  onPress={() => setTrendMetric(m.k)}
                >
                  <Text
                    style={[
                      styles.miniTabText,
                      trendMetric === m.k && styles.miniTabTextActive,
                    ]}
                  >
                    {m.l}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>

          <TrendBarChart
            buckets={report.trendBuckets}
            metricMode={trendMetric}
            selectedIndex={selectedTrendIdx}
            onSelectIndex={setSelectedTrendIdx}
          />
        </View>

        {/* 3. 分析视角切换：一二级分类占比下钻 vs 预算监控 vs #标签专项统计 */}
        <View style={styles.analysisSwitchBar}>
          <Pressable
            style={[
              styles.analysisSwitchBtn,
              analysisTab === 'category' && styles.analysisSwitchBtnActive,
            ]}
            onPress={() => setAnalysisTab('category')}
          >
              <Text
                style={[
                  styles.analysisSwitchText,
                  analysisTab === 'category' && styles.analysisSwitchTextActive,
                ]}
              >
                分类
              </Text>
            </Pressable>
            <Pressable
              style={[
                styles.analysisSwitchBtn,
                analysisTab === 'budget' && styles.analysisSwitchBtnActive,
              ]}
              onPress={() => setAnalysisTab('budget')}
            >
              <Text
                style={[
                  styles.analysisSwitchText,
                  analysisTab === 'budget' && styles.analysisSwitchTextActive,
                ]}
              >
                预算
              </Text>
            </Pressable>
            <Pressable
              style={[
                styles.analysisSwitchBtn,
                analysisTab === 'tag' && styles.analysisSwitchBtnActive,
              ]}
              onPress={() => setAnalysisTab('tag')}
            >
              <Text
                style={[
                  styles.analysisSwitchText,
                  analysisTab === 'tag' && styles.analysisSwitchTextActive,
                ]}
              >
                #标签
              </Text>
            </Pressable>
            <Pressable
              style={[
                styles.analysisSwitchBtn,
                analysisTab === 'merchant' && styles.analysisSwitchBtnActive,
              ]}
              onPress={() => setAnalysisTab('merchant')}
            >
              <Text
                style={[
                  styles.analysisSwitchText,
                  analysisTab === 'merchant' && styles.analysisSwitchTextActive,
                ]}
              >
                商户
              </Text>
            </Pressable>
          </View>

        {analysisTab === 'category' ? (
          <View style={styles.card}>
            <View style={styles.cardHeaderRow}>
              <Text style={styles.cardTitle}>分类构成</Text>
              <View style={styles.miniTabs}>
                <Pressable
                  style={[
                    styles.miniTabBtn,
                    categoryDirection === 'expense' && {
                      backgroundColor: COLORS.expense,
                    },
                  ]}
                  onPress={() => {
                    setCategoryDirection('expense');
                    setSelectedDonutCatId(null);
                  }}
                >
                  <Text
                    style={[
                      styles.miniTabText,
                      categoryDirection === 'expense' && { color: COLORS.textInverse },
                    ]}
                  >
                    支出构成
                  </Text>
                </Pressable>
                <Pressable
                  style={[
                    styles.miniTabBtn,
                    categoryDirection === 'income' && {
                      backgroundColor: COLORS.income,
                    },
                  ]}
                  onPress={() => {
                    setCategoryDirection('income');
                    setSelectedDonutCatId(null);
                  }}
                >
                  <Text
                    style={[
                      styles.miniTabText,
                      categoryDirection === 'income' && { color: COLORS.textInverse },
                    ]}
                  >
                    收入构成
                  </Text>
                </Pressable>
              </View>
            </View>

            <DonutChart
              slices={donutSlices}
              totalAmount={activeCategoryTotal}
              centerLabel={categoryDirection === 'expense' ? '总支出' : '总收入'}
              selectedId={selectedDonutCatId}
              onSelectSlice={setSelectedDonutCatId}
            />

            {/* 一级分类排行榜（点击任意行进入二级子分类与明细下钻） */}
            {activeCategoryList.length > 0 && (
              <View style={styles.rankList}>
                <View style={styles.rankHeaderRow}>
                  <Text style={styles.rankSectionTitle}>分类排行榜</Text>
                  <Text style={styles.rankSectionHint}>点击分类可下钻二级构成与明细 ›</Text>
                </View>

                {activeCategoryList.map((cat, idx) => {
                  const isHighlighted = selectedDonutCatId === cat.primaryCategoryId;
                  const pct = (cat.ratio * 100).toFixed(1);
                  return (
                    <Pressable
                      key={cat.primaryCategoryId}
                      style={({ pressed }) => [
                        styles.rankRow,
                        isHighlighted && styles.rankRowHighlighted,
                        pressed && { backgroundColor: '#F8FAFC' },
                      ]}
                      onPress={() => openCategoryDrillDown(cat)}
                    >
                      <View
                        style={[
                          styles.rankIconBox,
                          { backgroundColor: `${cat.color}18` },
                        ]}
                      >
                        <Text style={{ fontSize: 18 }}>{cat.icon}</Text>
                      </View>

                      <View style={styles.rankMiddle}>
                        <View style={styles.rankTopLine}>
                          <View style={styles.rankNameWrap}>
                            <Text style={styles.rankName}>
                              {idx + 1}. {cat.name}
                            </Text>
                            <Text style={styles.rankPctText}>{pct}%</Text>
                            <Text style={styles.rankCountText}>{cat.count}笔</Text>
                          </View>
                          <Text style={styles.rankAmount}>
                            ¥{formatCents(cat.amount)}
                          </Text>
                        </View>

                        <View style={styles.progressTrack}>
                          <View
                            style={[
                              styles.progressFill,
                              {
                                width: `${Math.max(3, cat.ratio * 100)}%`,
                                backgroundColor: cat.color,
                              },
                            ]}
                          />
                        </View>
                      </View>

                      <Text style={styles.drillChevron}>›</Text>
                    </Pressable>
                  );
                })}
              </View>
            )}
          </View>
        ) : analysisTab === 'budget' ? (
          <View style={styles.card}>
            <View style={styles.cardHeaderRow}>
              <View>
                <Text style={styles.cardTitle}>
                  {year}年{month}月 · 预算执行监控
                </Text>
                <Text style={styles.cardSubHint}>达到 80% 橙色预警，超过 100% 红色超支提醒</Text>
              </View>
              {onOpenBudgetSetup && (
                <Pressable style={styles.editBudgetBtn} onPress={onOpenBudgetSetup}>
                  <Text style={styles.editBudgetBtnText}>⚙️ 设置预算</Text>
                </Pressable>
              )}
            </View>

            {/* 总预算卡片 */}
            {budgetOverview.total.hasBudget ? (
              <View style={styles.totalBudgetHero}>
                <View style={styles.rankTopLine}>
                  <Text style={styles.rankName}>
                    月度总预算 ¥{formatCents(budgetOverview.total.limit)}
                  </Text>
                  <Text
                    style={[
                      styles.rankAmount,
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
                    {(budgetOverview.total.ratio * 100).toFixed(1)}%
                  </Text>
                </View>

                <View style={[styles.progressTrack, { height: 9 }]}>
                  <View
                    style={[
                      styles.progressFill,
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

                <View style={styles.rankTopLine}>
                  <Text style={styles.rankPctText}>
                    已支出 ¥{formatCents(budgetOverview.total.spent)}
                  </Text>
                  <Text
                    style={[
                      styles.rankPctText,
                      {
                        fontWeight: '700',
                        color:
                          budgetOverview.total.remaining < 0
                            ? COLORS.income
                            : COLORS.textPrimary,
                      },
                    ]}
                  >
                    {budgetOverview.total.remaining >= 0
                      ? `剩余 ¥${formatCents(budgetOverview.total.remaining)}${
                          budgetOverview.total.dailyAvailable > 0
                            ? `（日均可用 ¥${formatCents(budgetOverview.total.dailyAvailable)}）`
                            : ''
                        }`
                      : `已超支 ¥${formatCents(Math.abs(budgetOverview.total.remaining))}`}
                  </Text>
                </View>
              </View>
            ) : (
              <View style={styles.emptyTagBox}>
                <Text style={{ fontSize: 28, marginBottom: 6 }}>🎯</Text>
                <Text style={styles.emptyTagTitle}>当前账本暂未设置月度总预算</Text>
                <Text style={styles.emptyTagDesc}>
                  点击右上角「设置预算」即可开启月度总额度与各一级分类超支预警。
                </Text>
              </View>
            )}

            {/* 一级分类预算执行进度榜 */}
            {budgetOverview.categoryItems.some((c) => c.hasBudget) && (
              <View style={styles.rankList}>
                <Text style={[styles.rankSectionTitle, { marginBottom: 8 }]}>
                  一级分类预算执行情况
                </Text>
                {budgetOverview.categoryItems
                  .filter((c) => c.hasBudget)
                  .map((item) => {
                    const statusColor =
                      item.status === 'over'
                        ? COLORS.income
                        : item.status === 'warning'
                          ? COLORS.reimburse
                          : COLORS.expense;
                    return (
                      <View key={item.primaryCategoryId} style={styles.rankRow}>
                        <View
                          style={[
                            styles.rankIconBox,
                            { backgroundColor: `${item.color}18` },
                          ]}
                        >
                          <Text style={{ fontSize: 18 }}>{item.icon}</Text>
                        </View>
                        <View style={styles.rankMiddle}>
                          <View style={styles.rankTopLine}>
                            <Text style={styles.rankName}>
                              {item.name}（限额 ¥{formatCents(item.limit)}）
                            </Text>
                            <Text style={[styles.rankPctText, { color: statusColor, fontWeight: '700' }]}>
                              {item.remaining >= 0
                                ? `剩 ¥${formatCents(item.remaining)}`
                                : `超支 ¥${formatCents(Math.abs(item.remaining))}`}
                            </Text>
                          </View>
                          <View style={styles.progressTrack}>
                            <View
                              style={[
                                styles.progressFill,
                                {
                                  width: `${Math.min(100, Math.max(3, item.ratio * 100))}%`,
                                  backgroundColor: statusColor,
                                },
                              ]}
                            />
                          </View>
                        </View>
                      </View>
                    );
                  })}
              </View>
            )}
          </View>
        ) : analysisTab === 'tag' ? (
          <View style={styles.card}>
            <View style={styles.cardHeaderRow}>
              <View>
                <Text style={styles.cardTitle}>标签专项账单</Text>
                <Text style={styles.cardSubHint}>跨分类统计某次旅行、出差或人情往来总花销</Text>
              </View>
              <View style={styles.miniTabs}>
                <Pressable
                  style={[styles.miniTabBtn, tagScope === 'all_time' && styles.miniTabBtnActive]}
                  onPress={() => setTagScope('all_time')}
                >
                  <Text
                    style={[
                      styles.miniTabText,
                      tagScope === 'all_time' && styles.miniTabTextActive,
                    ]}
                  >
                    全部累计
                  </Text>
                </Pressable>
                <Pressable
                  style={[
                    styles.miniTabBtn,
                    tagScope === 'current_period' && styles.miniTabBtnActive,
                  ]}
                  onPress={() => setTagScope('current_period')}
                >
                  <Text
                    style={[
                      styles.miniTabText,
                      tagScope === 'current_period' && styles.miniTabTextActive,
                    ]}
                  >
                    当前{periodMode === 'month' ? '月' : '年'}
                  </Text>
                </Pressable>
              </View>
            </View>

            {tagStats.every((t) => t.totalCount === 0) ? (
              <View style={styles.emptyTagBox}>
                <Text style={{ fontSize: 30, marginBottom: 6 }}>🏷️</Text>
                <Text style={styles.emptyTagTitle}>暂无带标签的账单数据</Text>
                <Text style={styles.emptyTagDesc}>
                  在「记一笔」时点选 `#旅行`、`#出差` 或自定义标签，即可在此查看跨分类专项开销汇总。
                </Text>
              </View>
            ) : (
              <View style={styles.tagCardsCol}>
                {tagStats.map((tg) => (
                  <Pressable
                    key={tg.tagId}
                    style={({ pressed }) => [
                      styles.tagStatCard,
                      pressed && { backgroundColor: '#F1F5F9' },
                    ]}
                    onPress={() => {
                      if (tg.totalCount > 0) {
                        setDrillTagId(tg.tagId);
                        setTagDrillSortBy('amount');
                      }
                    }}
                  >
                    <View style={styles.tagStatTop}>
                      <View style={styles.tagTitleGroup}>
                        <View
                          style={[
                            styles.tagBadgeLarge,
                            { backgroundColor: `${tg.color}18` },
                          ]}
                        >
                          <Text style={[styles.tagBadgeLargeText, { color: tg.color }]}>
                            #{tg.name}
                          </Text>
                        </View>
                        <Text style={styles.tagCountLabel}>{tg.totalCount} 笔账单</Text>
                      </View>

                      <View style={styles.tagRightCol}>
                        <Text style={styles.tagExpenseVal}>
                          净支出 ¥{formatCents(tg.expenseAmount)}
                        </Text>
                        {tg.totalCount > 0 && (
                          <Text style={styles.tagDetailLink}>专项明细 ›</Text>
                        )}
                      </View>
                    </View>

                    {(tg.reimbursableAmount > 0 || tg.incomeAmount > 0) && (
                      <View style={styles.tagExtraPills}>
                        {tg.reimbursableAmount > 0 && (
                          <View
                            style={[
                              styles.extraTagPill,
                              { backgroundColor: COLORS.reimburseSoft },
                            ]}
                          >
                            <Text style={[styles.extraTagPillText, { color: COLORS.reimburse }]}>
                              含可报销垫付 ¥{formatCents(tg.reimbursableAmount)}
                            </Text>
                          </View>
                        )}
                        {tg.incomeAmount > 0 && (
                          <View
                            style={[
                              styles.extraTagPill,
                              { backgroundColor: COLORS.incomeSoft },
                            ]}
                          >
                            <Text style={[styles.extraTagPillText, { color: COLORS.income }]}>
                              关联收入 +¥{formatCents(tg.incomeAmount)}
                            </Text>
                          </View>
                        )}
                      </View>
                    )}

                    {tg.categoryBreakdown.length > 0 && (
                      <View style={styles.tagCompositionWrap}>
                        <View style={styles.stackedBar}>
                          {tg.categoryBreakdown.map((slice) => (
                            <View
                              key={slice.primaryCategoryId}
                              style={{
                                flex: Math.max(0.04, slice.ratio),
                                backgroundColor: slice.color,
                                height: '100%',
                              }}
                            />
                          ))}
                        </View>
                        <Text style={styles.compositionLegendText} numberOfLines={1}>
                          {tg.categoryBreakdown
                            .slice(0, 3)
                            .map((s) => `${s.name} ${(s.ratio * 100).toFixed(0)}%`)
                            .join(' · ')}
                        </Text>
                      </View>
                    )}
                  </Pressable>
                ))}
              </View>
            )}
          </View>
        ) : (
          /* 商户统计（与标签专项保持一致的结构与口径） */
          <View style={styles.card}>
            <View style={styles.cardHeaderRow}>
              <Text style={styles.cardTitle}>商户统计</Text>
              <View style={styles.miniTabs}>
                <Pressable
                  style={[
                    styles.miniTabBtn,
                    merchantScope === 'all_time' && styles.miniTabBtnActive,
                  ]}
                  onPress={() => setMerchantScope('all_time')}
                >
                  <Text
                    style={[
                      styles.miniTabText,
                      merchantScope === 'all_time' && styles.miniTabTextActive,
                    ]}
                  >
                    全部累计
                  </Text>
                </Pressable>
                <Pressable
                  style={[
                    styles.miniTabBtn,
                    merchantScope === 'current_period' && styles.miniTabBtnActive,
                  ]}
                  onPress={() => setMerchantScope('current_period')}
                >
                  <Text
                    style={[
                      styles.miniTabText,
                      merchantScope === 'current_period' && styles.miniTabTextActive,
                    ]}
                  >
                    当前{periodMode === 'month' ? '月' : '年'}
                  </Text>
                </Pressable>
              </View>
            </View>

            {merchantStats.every((m) => m.totalCount === 0) ? (
              <View style={styles.emptyTagBox}>
                <Text style={{ fontSize: 30, marginBottom: 6 }}>🏪</Text>
                <Text style={styles.emptyTagTitle}>暂无带商户的账单数据</Text>
                <Text style={styles.emptyTagDesc}>
                  在「记一笔」时选择或输入商户，即可在此查看跨分类商户专项开销汇总。
                </Text>
              </View>
            ) : (
              <View style={styles.tagCardsCol}>
                {merchantStats.map((m) => (
                  <Pressable
                    key={m.merchant}
                    style={({ pressed }) => [
                      styles.tagStatCard,
                      pressed && { backgroundColor: '#F1F5F9' },
                    ]}
                    onPress={() => {
                      if (m.totalCount > 0) {
                        setDrillMerchantName(m.merchant);
                        setMerchantDrillSortBy('amount');
                      }
                    }}
                  >
                    <View style={styles.tagStatTop}>
                      <View style={styles.tagTitleGroup}>
                        <View
                          style={[
                            styles.tagBadgeLarge,
                            { backgroundColor: COLORS.accentSoft },
                          ]}
                        >
                          <Text style={[styles.tagBadgeLargeText, { color: COLORS.accent }]}>
                            🏪 {m.merchant}
                          </Text>
                        </View>
                        <Text style={styles.tagCountLabel}>{m.totalCount} 笔账单</Text>
                      </View>

                      <View style={styles.tagRightCol}>
                        <Text style={styles.tagExpenseVal}>
                          净支出 ¥{formatCents(m.expenseAmount)}
                        </Text>
                        {m.totalCount > 0 && (
                          <Text style={styles.tagDetailLink}>专项明细 ›</Text>
                        )}
                      </View>
                    </View>

                    {(m.reimbursableAmount > 0 || m.incomeAmount > 0) && (
                      <View style={styles.tagExtraPills}>
                        {m.reimbursableAmount > 0 && (
                          <View
                            style={[
                              styles.extraTagPill,
                              { backgroundColor: COLORS.reimburseSoft },
                            ]}
                          >
                            <Text style={[styles.extraTagPillText, { color: COLORS.reimburse }]}>
                              含可报销垫付 ¥{formatCents(m.reimbursableAmount)}
                            </Text>
                          </View>
                        )}
                        {m.incomeAmount > 0 && (
                          <View
                            style={[
                              styles.extraTagPill,
                              { backgroundColor: COLORS.incomeSoft },
                            ]}
                          >
                            <Text style={[styles.extraTagPillText, { color: COLORS.income }]}>
                              关联收入 +¥{formatCents(m.incomeAmount)}
                            </Text>
                          </View>
                        )}
                      </View>
                    )}

                    {m.categoryBreakdown.length > 0 && (
                      <View style={styles.tagCompositionWrap}>
                        <View style={styles.stackedBar}>
                          {m.categoryBreakdown.map((slice) => (
                            <View
                              key={slice.primaryCategoryId}
                              style={{
                                flex: Math.max(0.04, slice.ratio),
                                backgroundColor: slice.color,
                                height: '100%',
                              }}
                            />
                          ))}
                        </View>
                        <Text style={styles.compositionLegendText} numberOfLines={1}>
                          {m.categoryBreakdown
                            .slice(0, 3)
                            .map((s) => `${s.name} ${(s.ratio * 100).toFixed(0)}%`)
                            .join(' · ')}
                        </Text>
                      </View>
                    )}
                  </Pressable>
                ))}
              </View>
            )}
          </View>
        )}
      </ScrollView>

      {/* ==================== 一级分类 ➔ 二级分类 & 账单排行榜下钻弹层 ==================== */}
      <Modal
        visible={drillCategory !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setDrillCatId(null)}
      >
        <View style={styles.backdrop}>
          <Pressable style={styles.backdropTouch} onPress={() => setDrillCatId(null)} />
          <View style={styles.drillSheet}>
            {drillCategory && (() => {
              const subSlices: DonutSlice[] = drillCategory.children.map((ch, idx) => ({
                id: ch.secondaryCategoryId ?? '__direct_primary__',
                name: ch.name,
                icon: ch.icon,
                amount: ch.amount,
                ratio: ch.ratioInParent,
                color: ch.color,
              }));

              const selectedSubSliceId =
                drillSubFilter === 'ALL'
                  ? null
                  : drillSubFilter === null
                    ? '__direct_primary__'
                    : drillSubFilter;

              const filteredEntries = drillCategory.entries
                .filter((e) =>
                  drillSubFilter === 'ALL' ? true : e.secondaryCategoryId === drillSubFilter
                )
                .sort((a, b) =>
                  drillSortBy === 'amount'
                    ? b.effectiveAmount - a.effectiveAmount || b.occurredAt - a.occurredAt
                    : b.occurredAt - a.occurredAt
                );

              return (
                <>
                  <View style={styles.drillHeader}>
                    <View>
                      <Text style={styles.drillTitle}>
                        {drillCategory.icon} {drillCategory.name} · 二级分类下钻
                      </Text>
                      <Text style={styles.drillSub}>
                        共 {drillCategory.count} 笔 · 合计 ¥{formatCents(drillCategory.amount)}（占当期{' '}
                        {(drillCategory.ratio * 100).toFixed(1)}%）
                      </Text>
                    </View>
                    <Pressable onPress={() => setDrillCatId(null)}>
                      <Text style={styles.closeBtnText}>关闭</Text>
                    </Pressable>
                  </View>

                  <ScrollView
                    contentContainerStyle={styles.drillScrollContent}
                    showsVerticalScrollIndicator={false}
                  >
                    {/* 二级分类占比环图 */}
                    <View style={styles.drillCard}>
                      <DonutChart
                        slices={subSlices}
                        totalAmount={drillCategory.amount}
                        centerLabel={`${drillCategory.name}合计`}
                        selectedId={selectedSubSliceId}
                        onSelectSlice={(sliceId) => {
                          if (!sliceId) {
                            setDrillSubFilter('ALL');
                          } else if (sliceId === '__direct_primary__') {
                            setDrillSubFilter(null);
                          } else {
                            setDrillSubFilter(sliceId);
                          }
                        }}
                      />

                      {/* 二级子分类排行与点击过滤胶囊 */}
                      <View style={styles.subRankList}>
                        {drillCategory.children.map((sub) => {
                          const isFilterActive =
                            drillSubFilter !== 'ALL' &&
                            drillSubFilter === sub.secondaryCategoryId;
                          return (
                            <Pressable
                              key={sub.secondaryCategoryId ?? '__direct__'}
                              style={[
                                styles.subRankRow,
                                isFilterActive && styles.rankRowHighlighted,
                              ]}
                              onPress={() =>
                                setDrillSubFilter(
                                  isFilterActive ? 'ALL' : sub.secondaryCategoryId
                                )
                              }
                            >
                              <View style={styles.subRankLeft}>
                                <View
                                  style={[styles.subColorDot, { backgroundColor: sub.color }]}
                                />
                                <Text style={styles.subRankName}>
                                  {sub.name}
                                </Text>
                                <Text style={styles.rankPctText}>
                                  {(sub.ratioInParent * 100).toFixed(1)}%
                                </Text>
                                <Text style={styles.rankCountText}>{sub.count}笔</Text>
                              </View>
                              <Text style={styles.subRankAmount}>
                                ¥{formatCents(sub.amount)}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    </View>

                    {/* 账单明细排行 */}
                    <View style={styles.drillCard}>
                      <View style={styles.cardHeaderRow}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                          <Text style={styles.cardTitle}>
                            账单明细 ({filteredEntries.length})
                          </Text>
                          {drillSubFilter !== 'ALL' && (
                            <Pressable onPress={() => setDrillSubFilter('ALL')}>
                              <Text style={styles.clearSubFilterText}>显示全部子类</Text>
                            </Pressable>
                          )}
                        </View>

                        <View style={styles.miniTabs}>
                          <Pressable
                            style={[
                              styles.miniTabBtn,
                              drillSortBy === 'amount' && styles.miniTabBtnActive,
                            ]}
                            onPress={() => setDrillSortBy('amount')}
                          >
                            <Text
                              style={[
                                styles.miniTabText,
                                drillSortBy === 'amount' && styles.miniTabTextActive,
                              ]}
                            >
                              按金额
                            </Text>
                          </Pressable>
                          <Pressable
                            style={[
                              styles.miniTabBtn,
                              drillSortBy === 'time' && styles.miniTabBtnActive,
                            ]}
                            onPress={() => setDrillSortBy('time')}
                          >
                            <Text
                              style={[
                                styles.miniTabText,
                                drillSortBy === 'time' && styles.miniTabTextActive,
                              ]}
                            >
                              按时间
                            </Text>
                          </Pressable>
                        </View>
                      </View>

                      {filteredEntries.map((entry, idx) => {
                        const accountName = resolveTransactionAccountName(
                          snapshot,
                          entry.transaction.accountId,
                          entry.transaction.accountLabel
                        );
                        const creator = creatorBadgeOf(entry.transaction);
                        const canEdit =
                          onEditTransaction &&
                          canUserEditTransaction(snapshot, entry.transaction, currentUserId) &&
                          entry.transaction.type !== 'reimbursement_settle';
                        return (
                          <Pressable
                            key={`${entry.transaction.id}_${idx}`}
                            style={styles.entryRow}
                            disabled={!canEdit}
                            onPress={() => {
                              if (canEdit) {
                                setDrillCatId(null);
                                onEditTransaction(entry.transaction);
                              }
                            }}
                          >
                            <Text style={styles.entryIcon}>{entry.displayIcon}</Text>
                            <View style={styles.entryMiddle}>
                              <Text style={styles.entryTitle} numberOfLines={1}>
                                {entry.displayLabel}
                                {entry.transaction.note ? ` · ${entry.transaction.note}` : ''}
                              </Text>
                              <Text style={styles.entryMeta} numberOfLines={1}>
                                {formatDateTimeShort(entry.occurredAt)} · {accountName}
                                {creator ? ` · 👤 ${creator}` : ''}
                              </Text>
                            </View>
                            <Text
                              style={[
                                styles.entryAmount,
                                {
                                  color:
                                    entry.statType === 'income'
                                      ? COLORS.income
                                      : COLORS.expense,
                                },
                              ]}
                            >
                              {entry.statType === 'income' ? '+' : '-'}¥
                              {formatCents(entry.effectiveAmount)}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </ScrollView>
                </>
              );
            })()}
          </View>
        </View>
      </Modal>

      {/* ==================== #标签专项透视下钻弹层 ==================== */}
      <Modal
        visible={drillTag !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setDrillTagId(null)}
      >
        <View style={styles.backdrop}>
          <Pressable style={styles.backdropTouch} onPress={() => setDrillTagId(null)} />
          <View style={styles.drillSheet}>
            {drillTag && (() => {
              const tagSlices: DonutSlice[] = drillTag.categoryBreakdown.map((s) => ({
                id: s.primaryCategoryId,
                name: s.name,
                icon: s.icon,
                amount: s.amount,
                ratio: s.ratio,
                color: s.color,
              }));

              const sortedTagEntries = [...drillTag.entries].sort((a, b) =>
                tagDrillSortBy === 'amount'
                  ? b.netAmount - a.netAmount
                  : b.transaction.occurredAt - a.transaction.occurredAt
              );

              return (
                <>
                  <View style={styles.drillHeader}>
                    <View>
                      <Text style={styles.drillTitle}>
                        🏷️ #{drillTag.name} · 专项透视
                      </Text>
                      <Text style={styles.drillSub}>
                        {tagScope === 'all_time' ? '全部时间累计' : '当前周期'} · 共{' '}
                        {drillTag.totalCount} 笔 · 个人净支出 ¥
                        {formatCents(drillTag.expenseAmount)}
                      </Text>
                    </View>
                    <Pressable onPress={() => setDrillTagId(null)}>
                      <Text style={styles.closeBtnText}>关闭</Text>
                    </Pressable>
                  </View>

                  <ScrollView
                    contentContainerStyle={styles.drillScrollContent}
                    showsVerticalScrollIndicator={false}
                  >
                    {tagSlices.length > 0 && (
                      <View style={styles.drillCard}>
                        <Text style={styles.cardTitle}>该标签下的跨分类支出构成</Text>
                        <DonutChart
                          slices={tagSlices}
                          totalAmount={drillTag.expenseAmount}
                          centerLabel={`#${drillTag.name}`}
                          selectedId={null}
                          onSelectSlice={() => {}}
                        />
                      </View>
                    )}

                    <View style={styles.drillCard}>
                      <View style={styles.cardHeaderRow}>
                        <Text style={styles.cardTitle}>
                          关联账单明细 ({sortedTagEntries.length})
                        </Text>
                        <View style={styles.miniTabs}>
                          <Pressable
                            style={[
                              styles.miniTabBtn,
                              tagDrillSortBy === 'amount' && styles.miniTabBtnActive,
                            ]}
                            onPress={() => setTagDrillSortBy('amount')}
                          >
                            <Text
                              style={[
                                styles.miniTabText,
                                tagDrillSortBy === 'amount' && styles.miniTabTextActive,
                              ]}
                            >
                              按金额
                            </Text>
                          </Pressable>
                          <Pressable
                            style={[
                              styles.miniTabBtn,
                              tagDrillSortBy === 'time' && styles.miniTabBtnActive,
                            ]}
                            onPress={() => setTagDrillSortBy('time')}
                          >
                            <Text
                              style={[
                                styles.miniTabText,
                                tagDrillSortBy === 'time' && styles.miniTabTextActive,
                              ]}
                            >
                              按时间
                            </Text>
                          </Pressable>
                        </View>
                      </View>

                      {sortedTagEntries.map((item) => {
                        const cat = resolveTransactionCategoryDisplay(
                          snapshot,
                          item.transaction.categoryId,
                          item.transaction.categoryLabel
                        );
                        const accountName = resolveTransactionAccountName(
                          snapshot,
                          item.transaction.accountId,
                          item.transaction.accountLabel
                        );
                        const creator = creatorBadgeOf(item.transaction);
                        return (
                          <View key={item.transaction.id} style={styles.entryRow}>
                            <Text style={styles.entryIcon}>{cat.icon}</Text>
                            <View style={styles.entryMiddle}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <Text style={styles.entryTitle} numberOfLines={1}>
                                  {cat.label}
                                  {item.transaction.note ? ` · ${item.transaction.note}` : ''}
                                </Text>
                                {item.isReimbursableAdvance && (
                                  <View
                                    style={[
                                      styles.extraTagPill,
                                      { backgroundColor: COLORS.reimburseSoft },
                                    ]}
                                  >
                                    <Text
                                      style={[
                                        styles.extraTagPillText,
                                        { color: COLORS.reimburse },
                                      ]}
                                    >
                                      可报销垫付
                                    </Text>
                                  </View>
                                )}
                              </View>
                              <Text style={styles.entryMeta} numberOfLines={1}>
                                {formatDateTimeShort(item.transaction.occurredAt)} · {accountName}
                                {creator ? ` · 👤 ${creator}` : ''}
                              </Text>
                            </View>
                            <Text
                              style={[
                                styles.entryAmount,
                                {
                                  color: item.isReimbursableAdvance
                                    ? COLORS.reimburse
                                    : item.transaction.type === 'income'
                                      ? COLORS.income
                                      : COLORS.expense,
                                },
                              ]}
                            >
                              {item.transaction.type === 'income' ? '+' : '-'}¥
                              {formatCents(item.netAmount)}
                            </Text>
                          </View>
                        );
                      })}
                    </View>
                  </ScrollView>
                </>
              );
            })()}
          </View>
        </View>
      </Modal>

      {/* ==================== 商户专项透视下钻弹层 ==================== */}
      <Modal
        visible={drillMerchant !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setDrillMerchantName(null)}
      >
        <View style={styles.backdrop}>
          <Pressable style={styles.backdropTouch} onPress={() => setDrillMerchantName(null)} />
          <View style={styles.drillSheet}>
            {drillMerchant && (() => {
              const merchantSlices: DonutSlice[] = drillMerchant.categoryBreakdown.map((s) => ({
                id: s.primaryCategoryId,
                name: s.name,
                icon: s.icon,
                amount: s.amount,
                ratio: s.ratio,
                color: s.color,
              }));

              const sortedMerchantEntries = [...drillMerchant.entries].sort((a, b) =>
                merchantDrillSortBy === 'amount'
                  ? b.netAmount - a.netAmount
                  : b.transaction.occurredAt - a.transaction.occurredAt
              );

              return (
                <>
                  <View style={styles.drillHeader}>
                    <View>
                      <Text style={styles.drillTitle}>
                        🏪 {drillMerchant.merchant} · 专项透视
                      </Text>
                      <Text style={styles.drillSub}>
                        {merchantScope === 'all_time' ? '全部时间累计' : '当前周期'} · 共{' '}
                        {drillMerchant.totalCount} 笔 · 个人净支出 ¥
                        {formatCents(drillMerchant.expenseAmount)}
                      </Text>
                    </View>
                    <Pressable onPress={() => setDrillMerchantName(null)}>
                      <Text style={styles.closeBtnText}>关闭</Text>
                    </Pressable>
                  </View>

                  <ScrollView
                    contentContainerStyle={styles.drillScrollContent}
                    showsVerticalScrollIndicator={false}
                  >
                    {merchantSlices.length > 0 && (
                      <View style={styles.drillCard}>
                        <Text style={styles.cardTitle}>该商户下的跨分类支出构成</Text>
                        <DonutChart
                          slices={merchantSlices}
                          totalAmount={drillMerchant.expenseAmount}
                          centerLabel={drillMerchant.merchant}
                          selectedId={null}
                          onSelectSlice={() => {}}
                        />
                      </View>
                    )}

                    <View style={styles.drillCard}>
                      <View style={styles.cardHeaderRow}>
                        <Text style={styles.cardTitle}>
                          关联账单明细 ({sortedMerchantEntries.length})
                        </Text>
                        <View style={styles.miniTabs}>
                          <Pressable
                            style={[
                              styles.miniTabBtn,
                              merchantDrillSortBy === 'amount' && styles.miniTabBtnActive,
                            ]}
                            onPress={() => setMerchantDrillSortBy('amount')}
                          >
                            <Text
                              style={[
                                styles.miniTabText,
                                merchantDrillSortBy === 'amount' && styles.miniTabTextActive,
                              ]}
                            >
                              按金额
                            </Text>
                          </Pressable>
                          <Pressable
                            style={[
                              styles.miniTabBtn,
                              merchantDrillSortBy === 'time' && styles.miniTabBtnActive,
                            ]}
                            onPress={() => setMerchantDrillSortBy('time')}
                          >
                            <Text
                              style={[
                                styles.miniTabText,
                                merchantDrillSortBy === 'time' && styles.miniTabTextActive,
                              ]}
                            >
                              按时间
                            </Text>
                          </Pressable>
                        </View>
                      </View>

                      {sortedMerchantEntries.map((item) => {
                        const accountName = resolveTransactionAccountName(
                          snapshot,
                          item.transaction.accountId,
                          item.transaction.accountLabel
                        );
                        const catInfo = resolveTransactionCategoryDisplay(
                          snapshot,
                          item.transaction.categoryId,
                          item.transaction.categoryLabel
                        );
                        const creator = creatorBadgeOf(item.transaction);
                        return (
                          <Pressable
                            key={item.transaction.id}
                            style={styles.entryRow}
                            onPress={() => {
                              setDrillMerchantName(null);
                              onEditTransaction?.(item.transaction);
                            }}
                          >
                            <Text style={styles.entryIcon}>{catInfo.icon}</Text>
                            <View style={styles.entryMiddle}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <Text style={styles.entryTitle} numberOfLines={1}>
                                  {catInfo.label}
                                  {item.transaction.note ? ` · ${item.transaction.note}` : ''}
                                </Text>
                                {item.isReimbursableAdvance && (
                                  <View
                                    style={[
                                      styles.extraTagPill,
                                      { backgroundColor: COLORS.reimburseSoft },
                                    ]}
                                  >
                                    <Text
                                      style={[
                                        styles.extraTagPillText,
                                        { color: COLORS.reimburse },
                                      ]}
                                    >
                                      可报销垫付
                                    </Text>
                                  </View>
                                )}
                              </View>
                              <Text style={styles.entryMeta} numberOfLines={1}>
                                {formatDateTimeShort(item.transaction.occurredAt)} · {accountName}
                                {creator ? ` · 👤 ${creator}` : ''}
                              </Text>
                            </View>
                            <Text
                              style={[
                                styles.entryAmount,
                                {
                                  color: item.isReimbursableAdvance
                                    ? COLORS.reimburse
                                    : item.transaction.type === 'income'
                                      ? COLORS.income
                                      : COLORS.expense,
                                },
                              ]}
                            >
                              {item.transaction.type === 'income' ? '+' : '-'}¥
                              {formatCents(item.netAmount)}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </ScrollView>
                </>
              );
            })()}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  pkBackdrop: {
    flex: 1,
    backgroundColor: COLORS.bgOverlay,
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
  pkSheet: { backgroundColor: COLORS.bgCard, borderRadius: 12, padding: 12, gap: 10 },
  pkYearRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  pkGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  pkCell: {
    width: '23.5%',
    paddingVertical: 9,
    borderRadius: 8,
    alignItems: 'center',
    backgroundColor: COLORS.bgMuted,
  },
  pkCellActive: { backgroundColor: COLORS.primary },
  pkCellText: { fontSize: 14, fontWeight: '600', color: COLORS.textPrimary },
  pkCellTextActive: { color: COLORS.textInverse },
  pkNowBtn: { alignItems: 'center', paddingVertical: 8 },
  pkNowText: { fontSize: 13, fontWeight: '600', color: COLORS.accent },
  screen: {
    flex: 1,
    backgroundColor: COLORS.bgCanvas,
  },
  scrollContent: {
    padding: 10,
    paddingBottom: 68,
    gap: 8,
  },
  overviewCard: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 12,
    padding: 10,
    gap: 9,
  },
  topControlRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  modeSegment: {
    flexDirection: 'row',
    backgroundColor: COLORS.primarySoft,
    borderRadius: 11,
    padding: 3,
  },
  modeBtn: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 9,
  },
  modeBtnActive: {
    backgroundColor: COLORS.bgCard,
  },
  modeBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  modeBtnTextActive: {
    color: COLORS.textPrimary,
    fontWeight: '700',
  },
  periodStepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  stepArrow: {
    width: 28,
    height: 28,
    borderRadius: 8,
    backgroundColor: COLORS.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepArrowText: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  periodTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.textPrimary,
    minWidth: 84,
    textAlign: 'center',
  },
  creatorChipsRow: {
    gap: 6,
    paddingVertical: 2,
  },
  creatorChip: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  creatorChipActive: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  creatorChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  creatorChipTextActive: {
    color: COLORS.textInverse,
  },
  kpiGrid: {
    flexDirection: 'row',
    gap: 6,
  },
  kpiBox: {
    flex: 1,
    backgroundColor: COLORS.bgMuted,
    borderRadius: 12,
    padding: 8,
  },
  kpiLabel: {
    fontSize: 12,
    color: COLORS.textSecondary,
    fontWeight: '500',
  },
  kpiMainVal: {
    fontSize: 20,
    fontWeight: '800',
    marginTop: 3,
  },
  subKpiRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
  },
  subKpiItem: {
    flex: 1,
    alignItems: 'center',
  },
  subKpiDivider: {
    width: 1,
    height: 24,
    backgroundColor: COLORS.divider,
  },
  subKpiLabel: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  subKpiVal: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.textPrimary,
    marginTop: 3,
  },
  card: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 12,
    padding: 10,
    gap: 8,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  cardSubHint: {
    fontSize: 11,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  miniTabs: {
    flexDirection: 'row',
    backgroundColor: COLORS.primarySoft,
    borderRadius: 9,
    padding: 2,
    gap: 2,
  },
  miniTabBtn: {
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 7,
  },
  miniTabBtnActive: {
    backgroundColor: COLORS.bgCard,
  },
  miniTabText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  miniTabTextActive: {
    color: COLORS.textPrimary,
    fontWeight: '700',
  },
  analysisSwitchBar: {
    flexDirection: 'row',
    backgroundColor: '#E5E7EB',
    borderRadius: 12,
    padding: 3,
  },
  analysisSwitchBtn: {
    flex: 1,
    paddingVertical: 5,
    borderRadius: 10,
    alignItems: 'center',
  },
  analysisSwitchBtnActive: {
    backgroundColor: COLORS.bgCard,
  },
  analysisSwitchText: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  analysisSwitchTextActive: {
    color: COLORS.textPrimary,
    fontWeight: '700',
  },
  rankList: {
    marginTop: 3,
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
    paddingTop: 8,
    gap: 2,
  },
  rankHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 5,
  },
  rankSectionTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  rankSectionHint: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  rankRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 6,
    paddingHorizontal: 5,
    borderRadius: 12,
  },
  rankRowHighlighted: {
    backgroundColor: '#F1F5F9',
  },
  rankIconBox: {
    width: 38,
    height: 38,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 6,
  },
  rankMiddle: {
    flex: 1,
    gap: 4,
  },
  rankTopLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  rankNameWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  rankName: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  rankPctText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  rankCountText: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  rankAmount: {
    fontSize: 14,
    fontWeight: '800',
    color: COLORS.textPrimary,
  },
  progressTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: COLORS.primarySoft,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 3,
  },
  drillChevron: {
    fontSize: 18,
    color: COLORS.textMuted,
    marginLeft: 5,
  },
  emptyTagBox: {
    alignItems: 'center',
    paddingVertical: 16,
    paddingHorizontal: 8,
  },
  editBudgetBtn: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 10,
  },
  editBudgetBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textInverse,
  },
  totalBudgetHero: {
    backgroundColor: COLORS.bgMuted,
    borderRadius: 12,
    padding: 8,
    gap: 5,
  },
  emptyTagTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  emptyTagDesc: {
    fontSize: 12,
    lineHeight: 18,
    color: COLORS.textMuted,
    textAlign: 'center',
    marginTop: 4,
  },
  tagCardsCol: {
    gap: 6,
  },
  tagStatCard: {
    backgroundColor: COLORS.bgMuted,
    borderRadius: 12,
    padding: 8,
    gap: 6,
  },
  tagStatTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  tagTitleGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  tagBadgeLarge: {
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 8,
  },
  tagBadgeLargeText: {
    fontSize: 13,
    fontWeight: '700',
  },
  tagCountLabel: {
    fontSize: 12,
    color: COLORS.textMuted,
  },
  tagRightCol: {
    alignItems: 'flex-end',
  },
  tagExpenseVal: {
    fontSize: 14,
    fontWeight: '800',
    color: COLORS.textPrimary,
  },
  tagDetailLink: {
    fontSize: 11,
    color: COLORS.accent,
    fontWeight: '600',
    marginTop: 2,
  },
  tagExtraPills: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 4,
  },
  extraTagPill: {
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 6,
  },
  extraTagPillText: {
    fontSize: 11,
    fontWeight: '600',
  },
  tagCompositionWrap: {
    gap: 3,
  },
  stackedBar: {
    height: 7,
    borderRadius: 4,
    overflow: 'hidden',
    flexDirection: 'row',
    backgroundColor: '#E5E7EB',
  },
  compositionLegendText: {
    fontSize: 11,
    color: COLORS.textSecondary,
  },
  backdrop: {
    flex: 1,
    backgroundColor: COLORS.bgOverlay,
    justifyContent: 'flex-end',
  },
  backdropTouch: {
    flex: 1,
  },
  drillSheet: {
    backgroundColor: COLORS.bgCanvas,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: '90%',
    overflow: 'hidden',
  },
  drillHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: COLORS.bgCard,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  drillTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  drillSub: {
    fontSize: 12,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  closeBtnText: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  drillScrollContent: {
    padding: 9,
    paddingBottom: 21,
    gap: 8,
  },
  drillCard: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 12,
    padding: 9,
    gap: 6,
  },
  subRankList: {
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
    paddingTop: 5,
    gap: 3,
  },
  subRankRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 5,
    paddingHorizontal: 5,
    borderRadius: 10,
  },
  subRankLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  subColorDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },
  subRankName: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  subRankAmount: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  clearSubFilterText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.accent,
  },
  entryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 6,
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
    gap: 6,
  },
  entryIcon: {
    fontSize: 18,
  },
  entryMiddle: {
    flex: 1,
  },
  entryTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textPrimary,
    flexShrink: 1,
  },
  entryMeta: {
    fontSize: 11,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  entryAmount: {
    fontSize: 14,
    fontWeight: '700',
  },
});
