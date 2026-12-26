import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../constants/theme';
import { formatCents } from '../utils/money';

export interface MonthTotal {
  expense: number;
  income: number;
}

export interface YearCalendarProps {
  /** 长度 12，下标 0 = 1 月，金额单位：分 */
  monthTotals: MonthTotal[];
  currentMonth?: number | null;
  onSelectMonth?: (month: number) => void;
}

export function YearCalendar({ monthTotals, currentMonth = null, onSelectMonth }: YearCalendarProps) {
  return (
    <View style={styles.grid}>
      {monthTotals.map((t, i) => {
        const m = i + 1;
        const isCurrent = currentMonth === m;
        return (
          <Pressable
            key={m}
            style={[styles.tile, isCurrent && styles.tileCurrent]}
            onPress={() => onSelectMonth?.(m)}
          >
            <Text style={[styles.monthText, isCurrent && styles.monthTextCurrent]}>{m}月</Text>
            <Text style={[styles.amount, { color: COLORS.expense }]} numberOfLines={1}>
              {t.expense > 0 ? `支 ${formatCents(t.expense)}` : '支 -'}
            </Text>
            <Text style={[styles.amount, { color: COLORS.income }]} numberOfLines={1}>
              {t.income > 0 ? `收 ${formatCents(t.income)}` : '收 -'}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 4,
  },
  tile: {
    width: '32.4%',
    backgroundColor: COLORS.bgMuted,
    borderRadius: 8,
    paddingVertical: 5,
    paddingHorizontal: 6,
    alignItems: 'center',
  },
  tileCurrent: {
    backgroundColor: COLORS.accentSoft,
  },
  monthText: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  monthTextCurrent: {
    color: COLORS.accent,
  },
  amount: {
    fontSize: 10,
    lineHeight: 14,
    fontWeight: '500',
  },
});
