/**
 * 将用户输入的元字符串（如 "12.50"、"-30.5"）精确转换为整数“分”，不使用浮点乘法避免精度误差。
 */
export function yuanToCents(input: string | number): number {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return 0;
    return Math.round(input * 100);
  }
  const trimmed = input.trim().replace(/,/g, '').replace(/^¥/, '');
  if (!trimmed || trimmed === '-' || trimmed === '+') return 0;

  const negative = trimmed.startsWith('-');
  const unsigned = trimmed.replace(/^[+-]/, '');
  if (!/^\d*(\.\d{0,4})?$/.test(unsigned)) {
    return NaN;
  }

  const [intPartRaw = '0', decPartRaw = ''] = unsigned.split('.');
  const intPart = intPartRaw === '' ? 0 : parseInt(intPartRaw, 10);
  const decPadded = (decPartRaw + '00').slice(0, 2);
  const thirdDigit = decPartRaw.length >= 3 ? parseInt(decPartRaw[2], 10) : 0;
  let cents = intPart * 100 + parseInt(decPadded, 10);
  if (thirdDigit >= 5) {
    cents += 1;
  }
  return negative ? -cents : cents;
}

export interface FormatMoneyOptions {
  showSymbol?: boolean;
  showPlus?: boolean;
}

/**
 * 将整数“分”格式化为带千分位与两位小数的字符串，如 123456 -> "1,234.56" 或 "¥1,234.56"
 */
export function formatCents(cents: number, options: FormatMoneyOptions = {}): string {
  const { showSymbol = false, showPlus = false } = options;
  const isNegative = cents < 0;
  const abs = Math.abs(Math.trunc(cents));
  const yuanInt = Math.floor(abs / 100);
  const fen = abs % 100;

  const formattedInt = yuanInt.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const formattedDec = fen.toString().padStart(2, '0');
  const symbol = showSymbol ? '¥' : '';

  if (isNegative) {
    return `-${symbol}${formattedInt}.${formattedDec}`;
  }
  if (showPlus && abs > 0) {
    return `+${symbol}${formattedInt}.${formattedDec}`;
  }
  return `${symbol}${formattedInt}.${formattedDec}`;
}

/**
 * 将整数“分”转换为输入框使用的无千分位小数串，如 1250 -> "12.50", 1200 -> "12"
 */
export function centsToPlainInput(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(cents));
  const yuan = Math.floor(abs / 100);
  const fen = abs % 100;
  if (fen === 0) {
    return `${sign}${yuan}`;
  }
  if (fen % 10 === 0) {
    return `${sign}${yuan}.${Math.floor(fen / 10)}`;
  }
  return `${sign}${yuan}.${fen.toString().padStart(2, '0')}`;
}

export interface ExpressionEvalResult {
  valueCents: number;
  hasOperator: boolean;
  isValid: boolean;
  formattedPreview: string;
}

/**
 * 内置记账数字键盘加减表达式求值（全程以整数“分”运算，杜绝 0.1 + 0.2 误差）。
 * 支持如 "25.5+12.8-3"、"100+"（末尾悬挂运算符自动忽略尾部算符预览当前结果）。
 */
export function evaluateAmountExpression(expression: string): ExpressionEvalResult {
  const cleaned = expression.replace(/\s+/g, '');
  if (!cleaned) {
    return { valueCents: 0, hasOperator: false, isValid: false, formattedPreview: '0.00' };
  }

  // 分词：允许开头正负号，其后拆分为 [运算符, 数字片段]
  const tokens = cleaned.match(/[+-]?\d*(?:\.\d*)?/g)?.filter((t) => t.length > 0) ?? [];
  const hasOperator = cleaned.slice(1).includes('+') || cleaned.slice(1).includes('-');

  if (tokens.length === 0) {
    return { valueCents: 0, hasOperator, isValid: false, formattedPreview: '0.00' };
  }

  let totalCents = 0;
  for (const token of tokens) {
    if (token === '+' || token === '-' || token === '+.' || token === '-.') {
      continue;
    }
    const parsed = yuanToCents(token);
    if (Number.isNaN(parsed)) {
      return { valueCents: 0, hasOperator, isValid: false, formattedPreview: '0.00' };
    }
    totalCents += parsed;
  }

  return {
    valueCents: totalCents,
    hasOperator,
    isValid: totalCents > 0,
    formattedPreview: formatCents(totalCents),
  };
}
