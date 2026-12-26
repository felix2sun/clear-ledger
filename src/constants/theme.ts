/**
 * 现代极简卡片风 + 中式账本收支配色（红收绿支）
 */
export const COLORS = {
  // 页面背景与卡片层级
  bgCanvas: '#F4F5F7',
  bgCard: '#FFFFFF',
  bgMuted: '#F8FAFC',
  bgOverlay: 'rgba(15, 23, 42, 0.48)',

  // 文字层级
  textPrimary: '#111827',
  textSecondary: '#4B5563',
  textMuted: '#9CA3AF',
  textInverse: '#FFFFFF',

  // 品牌主色（沉稳墨黑 + 琥珀暖金点缀）
  primary: '#18181B',
  primarySoft: '#F4F4F5',
  accent: '#2563EB',
  accentSoft: '#EFF6FF',

  // 中式财务配色：收入红(+)、支出深青绿(-)、转账中性蓝灰、报销暖橙
  income: '#D92D20',
  incomeSoft: '#FEF3F2',
  expense: '#0F766E',
  expenseSoft: '#F0FDFA',
  transfer: '#475467',
  transferSoft: '#F2F4F7',
  reimburse: '#D97706',
  reimburseSoft: '#FFFBEB',

  // 边框与分割线
  border: '#E5E7EB',
  divider: '#F1F5F9',
  danger: '#DC2626',
};

export const ACCOUNT_SUBTYPE_META = {
  cash: { label: '现金', icon: '💵', defaultKind: 'asset' as const, color: '#16A34A' },
  ewallet: { label: '网络支付', icon: '📱', defaultKind: 'asset' as const, color: '#0284C7' },
  debit_card: { label: '储蓄卡', icon: '💳', defaultKind: 'asset' as const, color: '#2563EB' },
  credit_card: { label: '信用卡', icon: '🏦', defaultKind: 'liability' as const, color: '#DC2626' },
  credit_pay: { label: '消费信贷', icon: '🛍️', defaultKind: 'liability' as const, color: '#EA580C' },
  other: { label: '其他资产', icon: '🗂️', defaultKind: 'asset' as const, color: '#64748B' },
  other_liability: { label: '其他负债', icon: '🧾', defaultKind: 'liability' as const, color: '#9F1239' },
};

export const PRESET_ACCOUNT_TYPE_ICONS = [
  '💵', '📱', '💬', '💙', '💳', '🏦', '🛍️', '🪙', '🧧', '📈',
  '🏠', '🚗', '💼', '🎓', '🤝', '🧾', '🗂️', '💎', '🏧', '🐷',
];

export const PRESET_CATEGORY_ICONS = [
  '🍜', '🍱', '☕', '🍎', '🍲',
  '🚇', '🚕', '⛽', '🅿️', '✈️',
  '🛒', '👕', '💻', '💄', '🏠',
  '💡', '🎬', '🏋️', '🎮', '💊',
  '🧧', '📚', '💰', '📈', '🎁',
  '🧾', '🔧', '🐾', '👶', '🌿',
];

export const PRESET_TAG_COLORS = [
  '#2563EB',
  '#0F766E',
  '#D97706',
  '#7C3AED',
  '#DB2777',
  '#475467',
];

export const PRESET_LEDGER_ICONS = ['📒', '🏠', '🛠️', '✈️', '👶', '💼', '🎓', '❤️'];

