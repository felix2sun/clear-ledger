import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../constants/theme';
import { useNow } from '../hooks/useNow';
import { getDateKey } from '../utils/date';
import { formatCents } from '../utils/money';

export interface DayTotal {
  expense: number;
  income: number;
}

export interface MonthCalendarProps {
  year: number;
  month: number;
  /** key 为 YYYY-MM-DD，金额单位：分 */
  dayTotals: Map<string, DayTotal>;
  /** 点击某天：返回该日（带当前时分）时间戳 */
  onSelectDay: (timestamp: number) => void;
}

const WEEK_HEADERS = ['一', '二', '三', '四', '五', '六', '日'];

interface Cell {
  key: string;
  day: number;
  inMonth: boolean;
  date: Date;
}

function buildCells(year: number, month: number): Cell[] {
  const first = new Date(year, month - 1, 1);
  // 周一为一周起点
  const offset = (first.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month, 0).getDate();
  const total = Math.ceil((offset + daysInMonth) / 7) * 7;
  const cells: Cell[] = [];
  for (let i = 0; i < total; i += 1) {
    const date = new Date(year, month - 1, 1 - offset + i);
    cells.push({
      key: getDateKey(date.getTime()),
      day: date.getDate(),
      inMonth: date.getMonth() === month - 1,
      date,
    });
  }
  return cells;
}

export function MonthCalendar({ year, month, dayTotals, onSelectDay }: MonthCalendarProps) {
  const cells = useMemo(() => buildCells(year, month), [year, month]);
  // 「今」高亮：读取分钟级时钟，跨天后自动刷新
  const todayKey = getDateKey(useNow());

  const rows: Cell[][] = [];
  for (let i = 0; i < cells.length; i += 7) rows.push(cells.slice(i, i + 7));

  const handlePress = (cell: Cell) => {
    const now = new Date();
    const ts = new Date(
      cell.date.getFullYear(),
      cell.date.getMonth(),
      cell.date.getDate(),
      now.getHours(),
      now.getMinutes(),
      now.getSeconds()
    ).getTime();
    onSelectDay(ts);
  };

  return (
    <View style={styles.wrap}>
      <View style={styles.row}>
        {WEEK_HEADERS.map((w) => (
          <Text key={w} style={styles.weekText}>
            {w}
          </Text>
        ))}
      </View>
      {rows.map((row, ri) => (
        <View key={ri} style={styles.row}>
          {row.map((cell) => {
            const total = cell.inMonth ? dayTotals.get(cell.key) : undefined;
            const isToday = cell.key === todayKey;
            return (
              <Pressable
                key={cell.key}
                style={({ pressed }) => [
                  styles.cell,
                  isToday && styles.cellToday,
                  pressed && { backgroundColor: COLORS.primarySoft },
                ]}
                onPress={() => handlePress(cell)}
              >
                <Text
                  style={[
                    styles.dayText,
                    !cell.inMonth && styles.dayTextOut,
                    isToday && styles.dayTextToday,
                  ]}
                >
                  {isToday ? '今' : cell.day}
                </Text>
                {total && total.expense > 0 ? (
                  <Text style={[styles.amountText, { color: COLORS.expense }]} numberOfLines={1}>
                    {formatCents(total.expense)}
                  </Text>
                ) : null}
                {total && total.income > 0 ? (
                  <Text style={[styles.amountText, { color: COLORS.income }]} numberOfLines={1}>
                    +{formatCents(total.income)}
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    marginTop: 2,
  },
  row: {
    flexDirection: 'row',
  },
  weekText: {
    flex: 1,
    textAlign: 'center',
    fontSize: 11,
    color: COLORS.textMuted,
    paddingBottom: 3,
  },
  cell: {
    flex: 1,
    height: 42,
    alignItems: 'center',
    justifyContent: 'flex-start',
    paddingTop: 3,
    borderRadius: 8,
  },
  cellToday: {
    backgroundColor: COLORS.accentSoft,
  },
  dayText: {
    fontSize: 14,
    fontWeight: '600',
    lineHeight: 18,
    color: COLORS.textPrimary,
  },
  dayTextOut: {
    color: '#D1D5DB',
  },
  dayTextToday: {
    color: COLORS.accent,
    fontWeight: '800',
  },
  amountText: {
    fontSize: 9,
    lineHeight: 11,
    fontWeight: '500',
  },
});
