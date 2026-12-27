import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../constants/theme';
import { useNow } from '../hooks/useNow';
import { shiftMonth } from '../utils/date';
import { QuickModal } from './QuickModal';

export interface DateTimePickerModalProps {
  visible: boolean;
  value: number;
  accentColor?: string;
  onConfirm: (timestamp: number) => void;
  onClose: () => void;
  /** 已处于 Modal 内部时传 true：直接覆盖在父弹层上，不再创建嵌套原生 Modal，打开零延迟 */
  inline?: boolean;
}

const WEEK_HEADERS = ['日', '一', '二', '三', '四', '五', '六'];
const HOURS = Array.from({ length: 24 }, (_, i) => i);
const MINUTES = Array.from({ length: 60 }, (_, i) => i);

export function DateTimePickerModal({
  visible,
  value,
  accentColor = COLORS.primary,
  onConfirm,
  onClose,
  inline = false,
}: DateTimePickerModalProps) {
  const nowTs = useNow(visible);
  const [viewYear, setViewYear] = useState(2026);
  const [viewMonth, setViewMonth] = useState(12);
  const [selectedYear, setSelectedYear] = useState(2026);
  const [selectedMonth, setSelectedMonth] = useState(12);
  const [selectedDay, setSelectedDay] = useState(1);
  const [selectedHour, setSelectedHour] = useState(12);
  const [selectedMinute, setSelectedMinute] = useState(0);

  const applyTimestamp = (ts: number) => {
    const d = new Date(ts);
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    setViewYear(y);
    setViewMonth(m);
    setSelectedYear(y);
    setSelectedMonth(m);
    setSelectedDay(d.getDate());
    setSelectedHour(d.getHours());
    setSelectedMinute(d.getMinutes());
  };

  // 打开或 value 变化时在渲染期直接套用目标时间（不经过 effect，首帧即为正确日期）
  const [applied, setApplied] = useState<{ visible: boolean; value: number } | null>(null);
  if (!applied || applied.visible !== visible || applied.value !== value) {
    setApplied({ visible, value });
    if (visible) applyTimestamp(value || nowTs);
  }

  const calendarCells = useMemo(() => {
    const firstDayWeekday = new Date(viewYear, viewMonth - 1, 1).getDay();
    const daysInMonth = new Date(viewYear, viewMonth, 0).getDate();
    const cells: (number | null)[] = [];
    for (let i = 0; i < firstDayWeekday; i += 1) {
      cells.push(null);
    }
    for (let d = 1; d <= daysInMonth; d += 1) {
      cells.push(d);
    }
    while (cells.length % 7 !== 0) {
      cells.push(null);
    }
    return cells;
  }, [viewYear, viewMonth]);

  const now = new Date();
  const todayY = now.getFullYear();
  const todayM = now.getMonth() + 1;
  const todayD = now.getDate();

  const applyQuickOffsetDays = (offsetDays: number, resetTimeToNow: boolean = false) => {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    setViewYear(d.getFullYear());
    setViewMonth(d.getMonth() + 1);
    setSelectedYear(d.getFullYear());
    setSelectedMonth(d.getMonth() + 1);
    setSelectedDay(d.getDate());
    if (resetTimeToNow) {
      setSelectedHour(d.getHours());
      setSelectedMinute(d.getMinutes());
    }
  };

  const formattedPreview = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}-${String(
    selectedDay
  ).padStart(2, '0')} ${String(selectedHour).padStart(2, '0')}:${String(selectedMinute).padStart(
    2,
    '0'
  )}`;

  const handleConfirm = () => {
    const result = new Date(
      selectedYear,
      selectedMonth - 1,
      selectedDay,
      selectedHour,
      selectedMinute,
      0,
      0
    ).getTime();
    onConfirm(result);
  };

  return (
    <QuickModal
      visible={visible}
      inline={inline}
      onRequestClose={onClose}
      contentStyle={styles.cardWrap}
    >
        <View style={styles.card}>
          {/* 顶部标题与预览 */}
          <View style={styles.headerRow}>
            <Text style={styles.title}>选择日期与时间</Text>
            <Text style={[styles.previewBadge, { color: accentColor }]}>{formattedPreview}</Text>
          </View>

          {/* 快捷时间按钮 */}
          <View style={styles.shortcutsRow}>
            <Pressable
              style={styles.shortcutBtn}
              onPress={() => applyQuickOffsetDays(0, true)}
            >
              <Text style={styles.shortcutText}>此刻</Text>
            </Pressable>
            <Pressable
              style={styles.shortcutBtn}
              onPress={() => applyQuickOffsetDays(0, false)}
            >
              <Text style={styles.shortcutText}>今天</Text>
            </Pressable>
            <Pressable
              style={styles.shortcutBtn}
              onPress={() => applyQuickOffsetDays(-1, false)}
            >
              <Text style={styles.shortcutText}>昨天</Text>
            </Pressable>
            <Pressable
              style={styles.shortcutBtn}
              onPress={() => applyQuickOffsetDays(-2, false)}
            >
              <Text style={styles.shortcutText}>前天</Text>
            </Pressable>
          </View>

          {/* 日历月份切换 */}
          <View style={styles.monthBar}>
            <Pressable
              style={styles.monthNavBtn}
              onPress={() => {
                const prev = shiftMonth(viewYear, viewMonth, -1);
                setViewYear(prev.year);
                setViewMonth(prev.month);
              }}
            >
              <Text style={styles.monthNavText}>‹ 上月</Text>
            </Pressable>
            <Text style={styles.monthTitle}>
              {viewYear}年{viewMonth}月
            </Text>
            <Pressable
              style={styles.monthNavBtn}
              onPress={() => {
                const next = shiftMonth(viewYear, viewMonth, 1);
                setViewYear(next.year);
                setViewMonth(next.month);
              }}
            >
              <Text style={styles.monthNavText}>下月 ›</Text>
            </Pressable>
          </View>

          {/* 星期表头 */}
          <View style={styles.weekHeaderRow}>
            {WEEK_HEADERS.map((w) => (
              <Text key={w} style={styles.weekHeaderCell}>
                {w}
              </Text>
            ))}
          </View>

          {/* 日期网格 */}
          <View style={styles.daysGrid}>
            {calendarCells.map((day, idx) => {
              if (day === null) {
                return <View key={`empty-${idx}`} style={styles.dayCell} />;
              }
              const isSelected =
                selectedYear === viewYear &&
                selectedMonth === viewMonth &&
                selectedDay === day;
              const isToday =
                todayY === viewYear && todayM === viewMonth && todayD === day;

              return (
                <Pressable
                  key={`day-${day}`}
                  style={styles.dayCell}
                  onPressIn={() => {
                    setSelectedYear(viewYear);
                    setSelectedMonth(viewMonth);
                    setSelectedDay(day);
                  }}
                >
                  <View
                    style={[
                      styles.dayBubble,
                      isToday && !isSelected && styles.dayBubbleToday,
                      isSelected && { backgroundColor: accentColor },
                    ]}
                  >
                    <Text
                      style={[
                        styles.dayText,
                        isToday && !isSelected && { color: accentColor, fontWeight: '700' },
                        isSelected && styles.dayTextSelected,
                      ]}
                    >
                      {day}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </View>

          {/* 小时 & 分钟双列选择器 */}
          <View style={styles.timeSection}>
            <View style={styles.timeSectionHeader}>
              <Text style={styles.timeSectionLabel}>具体时间（时 : 分）</Text>
              <Text style={styles.timeCurrentReadout}>
                {String(selectedHour).padStart(2, '0')} : {String(selectedMinute).padStart(2, '0')}
              </Text>
            </View>

            <View style={styles.timeColumns}>
              {/* 小时列 00-23 */}
              <View style={styles.timeColWrap}>
                <Text style={styles.timeColTitle}>小时 (00-23)</Text>
                <ScrollView
                  style={styles.timeScroll}
                  contentContainerStyle={styles.timeChipGrid}
                  showsVerticalScrollIndicator={false}
                >
                  {HOURS.map((h) => {
                    const active = h === selectedHour;
                    return (
                      <Pressable
                        key={h}
                        style={[
                          styles.timeChip,
                          active && { backgroundColor: accentColor, borderColor: accentColor },
                        ]}
                        onPress={() => setSelectedHour(h)}
                      >
                        <Text style={[styles.timeChipText, active && styles.timeChipTextActive]}>
                          {String(h).padStart(2, '0')}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              </View>

              {/* 分钟列 00-59 */}
              <View style={styles.timeColWrap}>
                <Text style={styles.timeColTitle}>分钟 (00-59)</Text>
                <ScrollView
                  style={styles.timeScroll}
                  contentContainerStyle={styles.timeChipGrid}
                  showsVerticalScrollIndicator={false}
                >
                  {MINUTES.map((m) => {
                    const active = m === selectedMinute;
                    return (
                      <Pressable
                        key={m}
                        style={[
                          styles.timeChip,
                          active && { backgroundColor: accentColor, borderColor: accentColor },
                        ]}
                        onPress={() => setSelectedMinute(m)}
                      >
                        <Text style={[styles.timeChipText, active && styles.timeChipTextActive]}>
                          {String(m).padStart(2, '0')}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              </View>
            </View>
          </View>

          {/* 底部确认/取消 */}
          <View style={styles.actionsRow}>
            <Pressable style={[styles.btn, styles.cancelBtn]} onPress={onClose}>
              <Text style={styles.cancelBtnText}>取消</Text>
            </Pressable>
            <Pressable
              style={[styles.btn, { backgroundColor: accentColor }]}
              onPress={handleConfirm}
            >
              <Text style={styles.confirmBtnText}>确定</Text>
            </Pressable>
          </View>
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
  backdropTouch: {
    flex: 1,
  },
  card: {
    backgroundColor: COLORS.bgCard,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 26,
    flexShrink: 1,
  },
  cardWrap: {
    maxHeight: '90%',
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  title: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  previewBadge: {
    fontSize: 13,
    fontWeight: '700',
  },
  shortcutsRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 10,
  },
  shortcutBtn: {
    flex: 1,
    paddingVertical: 6,
    borderRadius: 9,
    backgroundColor: COLORS.primarySoft,
    alignItems: 'center',
  },
  shortcutText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  monthBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  monthNavBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: COLORS.bgMuted,
  },
  monthNavText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  monthTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  weekHeaderRow: {
    flexDirection: 'row',
    marginBottom: 2,
  },
  weekHeaderCell: {
    width: '14.285%',
    textAlign: 'center',
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textMuted,
    paddingVertical: 4,
  },
  daysGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  dayCell: {
    width: '14.285%',
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayBubble: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayBubbleToday: {
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.bgMuted,
  },
  dayText: {
    fontSize: 13,
    fontWeight: '500',
    color: COLORS.textPrimary,
  },
  dayTextSelected: {
    color: COLORS.textInverse,
    fontWeight: '700',
  },
  timeSection: {
    marginTop: 10,
    backgroundColor: COLORS.bgMuted,
    borderRadius: 14,
    padding: 10,
  },
  timeSectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  timeSectionLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  timeCurrentReadout: {
    fontSize: 14,
    fontWeight: '800',
    color: COLORS.textPrimary,
  },
  timeColumns: {
    flexDirection: 'row',
    gap: 10,
  },
  timeColWrap: {
    flex: 1,
  },
  timeColTitle: {
    fontSize: 11,
    color: COLORS.textMuted,
    fontWeight: '600',
    marginBottom: 6,
  },
  timeScroll: {
    height: 112,
  },
  timeChipGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
    paddingBottom: 6,
  },
  timeChip: {
    width: '22%',
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: COLORS.bgCard,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
  },
  timeChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  timeChipTextActive: {
    color: COLORS.textInverse,
    fontWeight: '700',
  },
  actionsRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 14,
  },
  btn: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: 12,
    alignItems: 'center',
  },
  cancelBtn: {
    backgroundColor: COLORS.primarySoft,
  },
  cancelBtnText: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  confirmBtnText: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textInverse,
  },
});
