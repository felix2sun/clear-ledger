import { Account, Category, DEFAULT_LEDGER_ID, LedgerBook, Tag } from '../types/ledger';

export function buildDefaultLedgers(now: number = Date.now()): LedgerBook[] {
  return [
    {
      id: DEFAULT_LEDGER_ID,
      name: '日常账本',
      icon: '📒',
      color: '#18181B',
      isDefault: true,
      isArchived: false,
      sortOrder: 1,
      createdAt: now,
      updatedAt: now,
    },
  ];
}

export function buildDefaultSeedData(now: number = Date.now()): {
  ledgers: LedgerBook[];
  accounts: Account[];
  categories: Category[];
  tags: Tag[];
} {
  const accounts: Account[] = [
    {
      id: 'acc_wechat',
      name: '微信零钱',
      kind: 'asset',
      subType: 'ewallet',
      initialBalance: 0,
      currentBalance: 0,
      currency: 'CNY',
      icon: '💬',
      color: '#16A34A',
      includeInNetWorth: true,
      isArchived: false,
      sortOrder: 1,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'acc_alipay',
      name: '支付宝',
      kind: 'asset',
      subType: 'ewallet',
      initialBalance: 0,
      currentBalance: 0,
      currency: 'CNY',
      icon: '💙',
      color: '#0284C7',
      includeInNetWorth: true,
      isArchived: false,
      sortOrder: 2,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'acc_debit',
      name: '储蓄卡',
      kind: 'asset',
      subType: 'debit_card',
      initialBalance: 0,
      currentBalance: 0,
      currency: 'CNY',
      icon: '💳',
      color: '#2563EB',
      includeInNetWorth: true,
      isArchived: false,
      sortOrder: 3,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'acc_cash',
      name: '现金钱包',
      kind: 'asset',
      subType: 'cash',
      initialBalance: 0,
      currentBalance: 0,
      currency: 'CNY',
      icon: '💵',
      color: '#15803D',
      includeInNetWorth: true,
      isArchived: false,
      sortOrder: 4,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'acc_credit_card',
      name: '信用卡',
      kind: 'liability',
      subType: 'credit_card',
      initialBalance: 0,
      currentBalance: 0,
      currency: 'CNY',
      icon: '🏦',
      color: '#DC2626',
      includeInNetWorth: true,
      isArchived: false,
      sortOrder: 5,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'acc_huabei',
      name: '花呗 / 白条',
      kind: 'liability',
      subType: 'credit_pay',
      initialBalance: 0,
      currentBalance: 0,
      currency: 'CNY',
      icon: '🛍️',
      color: '#EA580C',
      includeInNetWorth: true,
      isArchived: false,
      sortOrder: 6,
      createdAt: now,
      updatedAt: now,
    },
  ];

  interface CategorySeedGroup {
    id: string;
    type: 'expense' | 'income';
    name: string;
    icon: string;
    color: string;
    isSystem?: boolean;
    children: Array<{
      id: string;
      name: string;
      icon: string;
      isSystem?: boolean;
      systemKey?: Category['systemKey'];
    }>;
  }

  const groups: CategorySeedGroup[] = [
    {
      id: 'cat_food',
      type: 'expense',
      name: '餐饮',
      icon: '🍜',
      color: '#EA580C',
      children: [
        { id: 'cat_food_meals', name: '三餐堂食', icon: '🍱' },
        { id: 'cat_food_takeout', name: '外卖', icon: '🛵' },
        { id: 'cat_food_drink', name: '咖啡奶茶', icon: '☕' },
        { id: 'cat_food_grocery', name: '买菜水果', icon: '🍎' },
        { id: 'cat_food_party', name: '请客聚餐', icon: '🍲' },
      ],
    },
    {
      id: 'cat_transport',
      type: 'expense',
      name: '交通',
      icon: '🚇',
      color: '#0284C7',
      children: [
        { id: 'cat_trans_subway', name: '公交地铁', icon: '🚇' },
        { id: 'cat_trans_taxi', name: '打车', icon: '🚕' },
        { id: 'cat_trans_fuel', name: '加油充电', icon: '⛽' },
        { id: 'cat_trans_park', name: '停车过路', icon: '🅿️' },
        { id: 'cat_trans_trip', name: '火车机票', icon: '✈️' },
      ],
    },
    {
      id: 'cat_shopping',
      type: 'expense',
      name: '购物',
      icon: '🛒',
      color: '#7C3AED',
      children: [
        { id: 'cat_shop_daily', name: '日用百货', icon: '🧻' },
        { id: 'cat_shop_clothes', name: '服饰鞋包', icon: '👕' },
        { id: 'cat_shop_digital', name: '数码电器', icon: '💻' },
        { id: 'cat_shop_beauty', name: '护肤美妆', icon: '💄' },
      ],
    },
    {
      id: 'cat_housing',
      type: 'expense',
      name: '居住',
      icon: '🏠',
      color: '#0F766E',
      children: [
        { id: 'cat_house_rent', name: '房租房贷', icon: '🏠' },
        { id: 'cat_house_utility', name: '水电燃气', icon: '💡' },
        { id: 'cat_house_net', name: '话费宽带', icon: '📶' },
        { id: 'cat_house_prop', name: '物业家政', icon: '🧹' },
      ],
    },
    {
      id: 'cat_fun',
      type: 'expense',
      name: '娱乐',
      icon: '🎬',
      color: '#DB2777',
      children: [
        { id: 'cat_fun_movie', name: '电影演出', icon: '🎬' },
        { id: 'cat_fun_sport', name: '运动健身', icon: '🏋️' },
        { id: 'cat_fun_sub', name: '会员订阅', icon: '🎮' },
        { id: 'cat_fun_travel', name: '旅行度假', icon: '🏖️' },
      ],
    },
    {
      id: 'cat_medical',
      type: 'expense',
      name: '医疗',
      icon: '💊',
      color: '#DC2626',
      children: [
        { id: 'cat_med_clinic', name: '门诊挂号', icon: '🏥' },
        { id: 'cat_med_drug', name: '买药体检', icon: '💊' },
      ],
    },
    {
      id: 'cat_social',
      type: 'expense',
      name: '人情',
      icon: '🧧',
      color: '#D97706',
      children: [
        { id: 'cat_soc_gift', name: '红包礼金', icon: '🧧' },
        { id: 'cat_soc_family', name: '孝敬长辈', icon: '🎁' },
      ],
    },
    {
      id: 'cat_study',
      type: 'expense',
      name: '学习',
      icon: '📚',
      color: '#2563EB',
      children: [
        { id: 'cat_study_book', name: '书籍资料', icon: '📚' },
        { id: 'cat_study_course', name: '课程考证', icon: '🎓' },
      ],
    },
    {
      id: 'cat_finance_exp',
      type: 'expense',
      name: '金融其他',
      icon: '🧾',
      color: '#475467',
      isSystem: true,
      children: [
        {
          id: 'cat_sys_transfer_fee',
          name: '转账手续费',
          icon: '🧾',
          isSystem: true,
          systemKey: 'transfer_fee',
        },
        {
          id: 'cat_sys_reimburse_loss',
          name: '报销差额',
          icon: '📉',
          isSystem: true,
          systemKey: 'reimburse_loss',
        },
      ],
    },
    // 收入分类
    {
      id: 'cat_salary',
      type: 'income',
      name: '薪资',
      icon: '💰',
      color: '#D92D20',
      children: [
        { id: 'cat_sal_base', name: '基本工资', icon: '💼' },
        { id: 'cat_sal_bonus', name: '奖金年终', icon: '🏆' },
        { id: 'cat_sal_side', name: '兼职副业', icon: '🛠️' },
      ],
    },
    {
      id: 'cat_invest',
      type: 'income',
      name: '理财',
      icon: '📈',
      color: '#E11D48',
      children: [
        { id: 'cat_inv_profit', name: '理财收益', icon: '📈' },
        { id: 'cat_inv_interest', name: '利息分红', icon: '🏦' },
      ],
    },
    {
      id: 'cat_gift_in',
      type: 'income',
      name: '人情礼金',
      icon: '🧧',
      color: '#EA580C',
      children: [
        { id: 'cat_gift_redpack', name: '红包礼金', icon: '🧧' },
      ],
    },
    {
      id: 'cat_other_in',
      type: 'income',
      name: '其他收入',
      icon: '🎁',
      color: '#D97706',
      isSystem: true,
      children: [
        { id: 'cat_in_secondhand', name: '闲置回血', icon: '📦' },
        { id: 'cat_in_subsidy', name: '补贴退税', icon: '🔖' },
        {
          id: 'cat_sys_reimburse_gain',
          name: '报销补贴盈余',
          icon: '📈',
          isSystem: true,
          systemKey: 'reimburse_gain',
        },
      ],
    },
  ];

  const categories: Category[] = [];
  let parentOrder = 1;
  for (const g of groups) {
    categories.push({
      id: g.id,
      parentId: null,
      type: g.type,
      name: g.name,
      icon: g.icon,
      color: g.color,
      isSystem: Boolean(g.isSystem),
      systemKey: null,
      isArchived: false,
      sortOrder: parentOrder,
      createdAt: now,
      updatedAt: now,
    });
    parentOrder += 1;

    let childOrder = 1;
    for (const c of g.children) {
      categories.push({
        id: c.id,
        parentId: g.id,
        type: g.type,
        name: c.name,
        icon: c.icon,
        color: g.color,
        isSystem: Boolean(c.isSystem),
        systemKey: c.systemKey ?? null,
        isArchived: false,
        sortOrder: childOrder,
        createdAt: now,
        updatedAt: now,
      });
      childOrder += 1;
    }
  }

  const tags: Tag[] = [
    { id: 'tag_trip', name: '出差', color: '#2563EB', isArchived: false, createdAt: now, updatedAt: now },
    { id: 'tag_travel', name: '旅行', color: '#0F766E', isArchived: false, createdAt: now, updatedAt: now },
    { id: 'tag_social', name: '人情', color: '#D97706', isArchived: false, createdAt: now, updatedAt: now },
    { id: 'tag_family', name: '家庭', color: '#7C3AED', isArchived: false, createdAt: now, updatedAt: now },
  ];

  return { ledgers: buildDefaultLedgers(now), accounts, categories, tags };
}
