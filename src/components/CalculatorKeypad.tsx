import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { COLORS } from '../constants/theme';
import { evaluateAmountExpression } from '../utils/money';

export interface CalculatorKeypadProps {
  expression: string;
  onChangeExpression: (next: string) => void;
  onSubmit: (keepOpen: boolean) => void;
  showSaveAnother?: boolean;
  accentColor?: string;
  submitLabel?: string;
  /** 传入后左下角显示「收起」按钮，点击收起键盘 */
  onCollapse?: () => void;
}

export function appendKeyToExpression(current: string, key: string): string {
  if (key === 'BACKSPACE') {
    return current.slice(0, -1);
  }
  if (key === 'CLEAR') {
    return '';
  }

  if (key === '+' || key === '-') {
    if (!current) return '';
    const last = current[current.length - 1];
    if (last === '+' || last === '-') {
      return current.slice(0, -1) + key;
    }
    if (last === '.') {
      return current.slice(0, -1) + key;
    }
    return current + key;
  }

  // 获取当前正在输入的最后一个数字段
  const parts = current.split(/[+-]/);
  const lastSegment = parts[parts.length - 1] ?? '';

  if (key === '.') {
    if (lastSegment.includes('.')) return current;
    if (lastSegment === '') return current + '0.';
    return current + '.';
  }

  // 数字键 0-9
  if (lastSegment.includes('.')) {
    const [, dec = ''] = lastSegment.split('.');
    if (dec.length >= 2) {
      // 限制最多两位小数
      return current;
    }
  } else {
    // 防止超过 8 位整数（千万级以内）
    if (lastSegment.length >= 8) return current;
    if (lastSegment === '0') {
      if (key === '0') return current;
      return current.slice(0, -1) + key;
    }
  }

  return current + key;
}

export function CalculatorKeypad({
  expression,
  onChangeExpression,
  onSubmit,
  showSaveAnother = true,
  accentColor = COLORS.primary,
  submitLabel = '完成',
  onCollapse,
}: CalculatorKeypadProps) {
  const insets = useSafeAreaInsets();
  const evalInfo = evaluateAmountExpression(expression);
  const endsWithOp = /[+-]$/.test(expression);
  const bottomPadding =
    Platform.OS === 'web' ? 10 : Math.max(insets.bottom, 16) + 10;

  const handlePress = (key: string) => {
    onChangeExpression(appendKeyToExpression(expression, key));
  };

  const handleSettleEquals = () => {
    if (evalInfo.valueCents <= 0) {
      onChangeExpression('');
      return;
    }
    const yuan = (evalInfo.valueCents / 100).toFixed(2).replace(/\.?0+$/, '');
    onChangeExpression(yuan);
  };

  const showEqualsOnPrimary = evalInfo.hasOperator && !endsWithOp;

  return (
    <View style={[styles.container, { paddingBottom: bottomPadding }]}>
      <View style={styles.grid}>
        {/* 左 3 列：数字与小数点 */}
        <View style={styles.numCols}>
          {[
            ['7', '8', '9'],
            ['4', '5', '6'],
            ['1', '2', '3'],
          ].map((row, rIdx) => (
            <View key={rIdx} style={styles.row}>
              {row.map((k) => (
                <Pressable
                  key={k}
                  style={({ pressed }) => [styles.key, pressed && styles.keyPressed]}
                  onPress={() => handlePress(k)}
                >
                  <Text style={styles.keyText}>{k}</Text>
                </Pressable>
              ))}
            </View>
          ))}
          <View style={styles.row}>
            <Pressable
              style={({ pressed }) => [styles.key, pressed && styles.keyPressed]}
              onPress={() => handlePress('.')}
            >
              <Text style={styles.keyText}>.</Text>
            </Pressable>
            <Pressable
              style={({ pressed }) => [styles.key, pressed && styles.keyPressed]}
              onPress={() => handlePress('0')}
            >
              <Text style={styles.keyText}>0</Text>
            </Pressable>
            {onCollapse ? (
              <Pressable
                style={({ pressed }) => [styles.key, styles.secondaryActionKey, pressed && styles.keyPressed]}
                onPress={onCollapse}
              >
                <Text style={styles.secondaryActionText}>收起</Text>
              </Pressable>
            ) : showSaveAnother ? (
              <Pressable
                style={({ pressed }) => [styles.key, styles.secondaryActionKey, pressed && styles.keyPressed]}
                onPress={() => onSubmit(true)}
              >
                <Text style={styles.secondaryActionText}>再记一笔</Text>
              </Pressable>
            ) : (
              <Pressable
                style={({ pressed }) => [styles.key, styles.secondaryActionKey, pressed && styles.keyPressed]}
                onPress={() => handlePress('CLEAR')}
              >
                <Text style={styles.secondaryActionText}>清空</Text>
              </Pressable>
            )}
          </View>
        </View>

        {/* 右 1 列：退格、加、减、完成/= */}
        <View style={styles.opCol}>
          <Pressable
            style={({ pressed }) => [styles.key, styles.opKey, pressed && styles.keyPressed]}
            onPress={() => handlePress('BACKSPACE')}
            onLongPress={() => handlePress('CLEAR')}
          >
            <Text style={styles.opKeyText}>⌫</Text>
          </Pressable>
          <Pressable
            style={({ pressed }) => [styles.key, styles.opKey, pressed && styles.keyPressed]}
            onPress={() => handlePress('+')}
          >
            <Text style={styles.opKeyText}>+</Text>
          </Pressable>
          <Pressable
            style={({ pressed }) => [styles.key, styles.opKey, pressed && styles.keyPressed]}
            onPress={() => handlePress('-')}
          >
            <Text style={styles.opKeyText}>−</Text>
          </Pressable>
          <Pressable
            style={({ pressed }) => [
              styles.key,
              { backgroundColor: accentColor },
              pressed && { opacity: 0.85 },
            ]}
            onPress={() => {
              if (showEqualsOnPrimary) {
                handleSettleEquals();
              } else {
                onSubmit(false);
              }
            }}
          >
            <Text style={styles.submitKeyText}>{showEqualsOnPrimary ? '=' : submitLabel}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: '#F1F3F6',
    paddingHorizontal: 10,
    paddingTop: 8,
    paddingBottom: 10,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  grid: {
    flexDirection: 'row',
    gap: 8,
  },
  numCols: {
    flex: 3,
    gap: 8,
  },
  opCol: {
    flex: 1,
    gap: 8,
  },
  row: {
    flexDirection: 'row',
    gap: 8,
  },
  key: {
    flex: 1,
    height: 48,
    backgroundColor: COLORS.bgCard,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  keyPressed: {
    backgroundColor: '#E5E7EB',
  },
  keyText: {
    fontSize: 20,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  opKey: {
    backgroundColor: '#E6E9EF',
  },
  opKeyText: {
    fontSize: 20,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  secondaryActionKey: {
    backgroundColor: '#E6E9EF',
  },
  secondaryActionText: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.textSecondary,
  },
  submitKeyText: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.textInverse,
  },
});
