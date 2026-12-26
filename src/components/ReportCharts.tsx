import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Path, Rect } from 'react-native-svg';
import { COLORS } from '../constants/theme';
import { TrendBucket } from '../engine/reportEngine';
import { formatCents } from '../utils/money';

export interface DonutSlice {
  id: string;
  name: string;
  icon: string;
  amount: number;
  ratio: number;
  color: string;
}

export interface DonutChartProps {
  slices: DonutSlice[];
  totalAmount: number;
  centerLabel: string;
  selectedId: string | null;
  onSelectSlice: (id: string | null) => void;
}

function polarToCartesian(cx: number, cy: number, r: number, angleInRadians: number) {
  return {
    x: cx + r * Math.cos(angleInRadians),
    y: cy + r * Math.sin(angleInRadians),
  };
}

function describeDonutArc(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  startAngle: number,
  endAngle: number
): string {
  const outerStart = polarToCartesian(cx, cy, outerR, startAngle);
  const outerEnd = polarToCartesian(cx, cy, outerR, endAngle);
  const innerEnd = polarToCartesian(cx, cy, innerR, endAngle);
  const innerStart = polarToCartesian(cx, cy, innerR, startAngle);
  const largeArcFlag = endAngle - startAngle > Math.PI ? 1 : 0;

  return [
    `M ${outerStart.x.toFixed(2)} ${outerStart.y.toFixed(2)}`,
    `A ${outerR} ${outerR} 0 ${largeArcFlag} 1 ${outerEnd.x.toFixed(2)} ${outerEnd.y.toFixed(2)}`,
    `L ${innerEnd.x.toFixed(2)} ${innerEnd.y.toFixed(2)}`,
    `A ${innerR} ${innerR} 0 ${largeArcFlag} 0 ${innerStart.x.toFixed(2)} ${innerStart.y.toFixed(2)}`,
    'Z',
  ].join(' ');
}

export function DonutChart({
  slices,
  totalAmount,
  centerLabel,
  selectedId,
  onSelectSlice,
}: DonutChartProps) {
  const size = 204;
  const cx = size / 2;
  const cy = size / 2;
  const baseOuterR = 88;
  const innerR = 58;

  const activeSlice = selectedId ? slices.find((s) => s.id === selectedId) ?? null : null;

  if (slices.length === 0 || totalAmount <= 0) {
    return (
      <View style={styles.donutEmptyWrap}>
        <View style={styles.donutSvgBox}>
          <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
            <Circle
              cx={cx}
              cy={cy}
              r={(baseOuterR + innerR) / 2}
              stroke="#E5E7EB"
              strokeWidth={baseOuterR - innerR}
              fill="none"
            />
          </Svg>
          <View style={styles.donutCenterOverlay}>
            <Text style={styles.donutCenterSub}>暂无数据</Text>
            <Text style={styles.donutCenterVal}>¥0.00</Text>
          </View>
        </View>
      </View>
    );
  }

  let cursorAngle = -Math.PI / 2;
  const gapAngle = slices.length > 1 ? 0.022 : 0;

  return (
    <View style={styles.donutWrap}>
      <View style={styles.donutSvgBox}>
        <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
          {slices.length === 1 ? (
            <Circle
              cx={cx}
              cy={cy}
              r={(baseOuterR + innerR) / 2}
              stroke={slices[0]!.color}
              strokeWidth={baseOuterR - innerR}
              fill="none"
              onPress={() =>
                onSelectSlice(selectedId === slices[0]!.id ? null : slices[0]!.id)
              }
            />
          ) : (
            slices.map((slice) => {
              const sweep = Math.max(0.03, slice.ratio * Math.PI * 2);
              const start = cursorAngle + gapAngle / 2;
              const end = cursorAngle + sweep - gapAngle / 2;
              cursorAngle += slice.ratio * Math.PI * 2;

              if (end <= start) return null;

              const isSelected = selectedId === slice.id;
              const outerR = isSelected ? baseOuterR + 6 : baseOuterR;
              const opacity = selectedId && !isSelected ? 0.45 : 1;
              const d = describeDonutArc(cx, cy, outerR, innerR, start, end);

              return (
                <Path
                  key={slice.id}
                  d={d}
                  fill={slice.color}
                  fillOpacity={opacity}
                  onPress={() => onSelectSlice(isSelected ? null : slice.id)}
                />
              );
            })
          )}
        </Svg>

        <Pressable
          style={styles.donutCenterOverlay}
          onPress={() => onSelectSlice(null)}
        >
          {activeSlice ? (
            <>
              <Text style={styles.donutCenterIconTitle} numberOfLines={1}>
                {activeSlice.icon} {activeSlice.name}
              </Text>
              <Text style={styles.donutCenterVal} numberOfLines={1}>
                ¥{formatCents(activeSlice.amount)}
              </Text>
              <Text style={[styles.donutCenterPct, { color: activeSlice.color }]}>
                {(activeSlice.ratio * 100).toFixed(1)}%
              </Text>
            </>
          ) : (
            <>
              <Text style={styles.donutCenterSub}>{centerLabel}</Text>
              <Text style={styles.donutCenterVal} numberOfLines={1}>
                ¥{formatCents(totalAmount)}
              </Text>
              <Text style={styles.donutCenterHint}>点击色块查看占比</Text>
            </>
          )}
        </Pressable>
      </View>

      {/* 紧凑图例胶囊，方便在手机与网页端快速点选切片 */}
      <View style={styles.legendWrap}>
        {slices.slice(0, 6).map((s) => {
          const active = selectedId === s.id;
          return (
            <Pressable
              key={s.id}
              style={[
                styles.legendChip,
                active && { borderColor: s.color, backgroundColor: `${s.color}14` },
              ]}
              onPress={() => onSelectSlice(active ? null : s.id)}
            >
              <View style={[styles.legendDot, { backgroundColor: s.color }]} />
              <Text style={styles.legendName} numberOfLines={1}>
                {s.name}
              </Text>
              <Text style={styles.legendPct}>{(s.ratio * 100).toFixed(0)}%</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

// ==================== 月度/年度趋势柱状折线图 ====================

export type TrendMetricMode = 'expense' | 'income' | 'both';

export interface TrendBarChartProps {
  buckets: TrendBucket[];
  metricMode: TrendMetricMode;
  selectedIndex: number | null;
  onSelectIndex: (idx: number | null) => void;
}

function formatCompactAxisCents(cents: number): string {
  const yuan = cents / 100;
  if (yuan >= 10000) {
    return `¥${(yuan / 10000).toFixed(1)}w`;
  }
  if (yuan >= 1000) {
    return `¥${(yuan / 1000).toFixed(1)}k`;
  }
  return `¥${Math.round(yuan)}`;
}

export function TrendBarChart({
  buckets,
  metricMode,
  selectedIndex,
  onSelectIndex,
}: TrendBarChartProps) {
  const maxVal = buckets.reduce((m, b) => {
    if (metricMode === 'expense') return Math.max(m, b.expense);
    if (metricMode === 'income') return Math.max(m, b.income);
    return Math.max(m, b.expense, b.income);
  }, 0);

  const safeMax = maxVal > 0 ? maxVal : 10000;
  const chartW = 320;
  const chartH = 136;
  const padTop = 10;
  const padBottom = 6;
  const plotH = chartH - padTop - padBottom;

  const count = Math.max(1, buckets.length);
  const slotW = chartW / count;

  const activeBucket =
    selectedIndex !== null && buckets[selectedIndex] ? buckets[selectedIndex]! : null;

  // 构建折线路径（仅在单指标支出或收入模式下叠加平滑折线指引趋势）
  let linePath = '';
  if (metricMode !== 'both' && maxVal > 0) {
    const pts = buckets.map((b, i) => {
      const val = metricMode === 'expense' ? b.expense : b.income;
      const x = i * slotW + slotW / 2;
      const y = padTop + plotH - (val / safeMax) * plotH;
      return `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
    });
    linePath = pts.join(' ');
  }

  const shouldShowXLabel = (idx: number): boolean => {
    if (count <= 12) return true; // 年度 12 个月全部显示
    const day = idx + 1;
    return day === 1 || day % 5 === 0 || day === count;
  };

  return (
    <View style={styles.trendContainer}>
      {/* 顶部选中柱详情提示栏 */}
      <View style={styles.tooltipBar}>
        {activeBucket ? (
          <View style={styles.tooltipActiveRow}>
            <Text style={styles.tooltipDate}>{activeBucket.fullLabel}</Text>
            <View style={styles.tooltipNums}>
              {(metricMode === 'expense' || metricMode === 'both') && (
                <Text style={[styles.tooltipNumText, { color: COLORS.expense }]}>
                  支 ¥{formatCents(activeBucket.expense)}
                </Text>
              )}
              {(metricMode === 'income' || metricMode === 'both') && (
                <Text style={[styles.tooltipNumText, { color: COLORS.income }]}>
                  收 +¥{formatCents(activeBucket.income)}
                </Text>
              )}
            </View>
          </View>
        ) : (
          <View style={styles.tooltipIdleRow}>
            <Text style={styles.tooltipHint}>点击任意柱条查看当日/当月明细</Text>
            {maxVal > 0 && (
              <Text style={styles.axisMaxBadge}>峰值 {formatCompactAxisCents(maxVal)}</Text>
            )}
          </View>
        )}
      </View>

      {/* SVG 绘图区 + 全高透明触控列 */}
      <View style={styles.plotAreaWrap}>
        <Svg width="100%" height={chartH} viewBox={`0 0 ${chartW} ${chartH}`}>
          {/* 3 条水平参考虚线 */}
          {[0, 0.5, 1].map((ratio, idx) => {
            const y = padTop + plotH * ratio;
            return (
              <Line
                key={idx}
                x1={0}
                y1={y}
                x2={chartW}
                y2={y}
                stroke="#E5E7EB"
                strokeWidth={1}
                strokeDasharray="3,3"
              />
            );
          })}

          {/* 选中高亮背景带 */}
          {selectedIndex !== null && (
            <Rect
              x={selectedIndex * slotW}
              y={0}
              width={slotW}
              height={chartH}
              fill="#F1F5F9"
              rx={4}
            />
          )}

          {/* 柱状图 */}
          {buckets.map((b, i) => {
            const isSelected = selectedIndex === i;
            const dimOthers = selectedIndex !== null && !isSelected;
            const opacity = dimOthers ? 0.42 : 1;

            if (metricMode === 'both') {
              const pairBarW = Math.max(2, Math.min(8, slotW * 0.34));
              const centerX = i * slotW + slotW / 2;
              const expH = b.expense > 0 ? Math.max(3, (b.expense / safeMax) * plotH) : 0;
              const incH = b.income > 0 ? Math.max(3, (b.income / safeMax) * plotH) : 0;

              return (
                <React.Fragment key={b.index}>
                  {expH > 0 && (
                    <Rect
                      x={centerX - pairBarW - 0.5}
                      y={padTop + plotH - expH}
                      width={pairBarW}
                      height={expH}
                      rx={2}
                      fill={COLORS.expense}
                      fillOpacity={opacity}
                    />
                  )}
                  {incH > 0 && (
                    <Rect
                      x={centerX + 0.5}
                      y={padTop + plotH - incH}
                      width={pairBarW}
                      height={incH}
                      rx={2}
                      fill={COLORS.income}
                      fillOpacity={opacity}
                    />
                  )}
                </React.Fragment>
              );
            }

            const val = metricMode === 'expense' ? b.expense : b.income;
            if (val <= 0) return null;
            const barW = Math.max(3.5, Math.min(14, slotW * 0.56));
            const barH = Math.max(3, (val / safeMax) * plotH);
            const x = i * slotW + (slotW - barW) / 2;
            const y = padTop + plotH - barH;
            const barColor = metricMode === 'expense' ? COLORS.expense : COLORS.income;

            return (
              <Rect
                key={b.index}
                x={x}
                y={y}
                width={barW}
                height={barH}
                rx={Math.min(4, barW / 2)}
                fill={barColor}
                fillOpacity={opacity}
              />
            );
          })}

          {/* 趋势折线叠加 */}
          {linePath ? (
            <Path
              d={linePath}
              fill="none"
              stroke={metricMode === 'expense' ? '#0F766E' : '#D92D20'}
              strokeOpacity={0.35}
              strokeWidth={1.5}
            />
          ) : null}
        </Svg>

        {/* 全高透明点击命中层：即使某天柱子很矮也能轻松点中 */}
        <View style={styles.touchColumnsOverlay}>
          {buckets.map((b, i) => (
            <Pressable
              key={b.index}
              style={styles.touchCol}
              onPress={() => onSelectIndex(selectedIndex === i ? null : i)}
            />
          ))}
        </View>
      </View>

      {/* X 轴刻度标签 */}
      <View style={styles.xAxisRow}>
        {buckets.map((b, i) => (
          <View key={b.index} style={styles.xAxisCell}>
            {shouldShowXLabel(i) ? (
              <Text
                style={[
                  styles.xAxisText,
                  selectedIndex === i && styles.xAxisTextActive,
                ]}
                numberOfLines={1}
              >
                {b.shortLabel}
              </Text>
            ) : null}
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  donutEmptyWrap: {
    alignItems: 'center',
    paddingVertical: 12,
  },
  donutWrap: {
    alignItems: 'center',
    gap: 12,
  },
  donutSvgBox: {
    width: 204,
    height: 204,
    alignItems: 'center',
    justifyContent: 'center',
  },
  donutCenterOverlay: {
    position: 'absolute',
    width: 108,
    height: 108,
    borderRadius: 54,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  donutCenterIconTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textSecondary,
  },
  donutCenterSub: {
    fontSize: 12,
    color: COLORS.textMuted,
    fontWeight: '600',
  },
  donutCenterVal: {
    fontSize: 16,
    fontWeight: '800',
    color: COLORS.textPrimary,
    marginTop: 3,
  },
  donutCenterPct: {
    fontSize: 12,
    fontWeight: '700',
    marginTop: 2,
  },
  donutCenterHint: {
    fontSize: 10,
    color: COLORS.textMuted,
    marginTop: 3,
  },
  legendWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 7,
  },
  legendChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 9,
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  legendDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  legendName: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textPrimary,
    maxWidth: 72,
  },
  legendPct: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.textSecondary,
  },
  trendContainer: {
    gap: 6,
  },
  tooltipBar: {
    minHeight: 28,
    justifyContent: 'center',
    backgroundColor: COLORS.bgMuted,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  tooltipActiveRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  tooltipDate: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  tooltipNums: {
    flexDirection: 'row',
    gap: 10,
  },
  tooltipNumText: {
    fontSize: 12,
    fontWeight: '700',
  },
  tooltipIdleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  tooltipHint: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  axisMaxBadge: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  plotAreaWrap: {
    position: 'relative',
    height: 136,
  },
  touchColumnsOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
  },
  touchCol: {
    flex: 1,
  },
  xAxisRow: {
    flexDirection: 'row',
  },
  xAxisCell: {
    flex: 1,
    alignItems: 'center',
  },
  xAxisText: {
    fontSize: 10,
    color: COLORS.textMuted,
    fontWeight: '500',
  },
  xAxisTextActive: {
    color: COLORS.textPrimary,
    fontWeight: '800',
  },
});
