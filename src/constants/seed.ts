import { Account, Category, DEFAULT_LEDGER_ID, LedgerBook, LOCAL_OWNER_ID, Tag } from '../types/ledger';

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
      ownerId: LOCAL_OWNER_ID,
    },
  ];
}

interface CategorySeedGroup {
  id: string;
  type: 'expense' | 'income';
  name: string;
  icon: string;
  color: string;
  isSystem?: boolean;
  children: {
    id: string;
    name: string;
    icon: string;
    isSystem?: boolean;
    systemKey?: Category['systemKey'];
  }[];
}

function flattenCategoryGroups(groups: CategorySeedGroup[], now: number): Category[] {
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
      ownerId: LOCAL_OWNER_ID,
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
        ownerId: LOCAL_OWNER_ID,
      });
      childOrder += 1;
    }
  }
  return categories;
}

export function buildDefaultExpenseCategories(now: number = Date.now()): Category[] {
  const expenseGroups: CategorySeedGroup[] = [
    {
      id: 'cat_food',
      type: 'expense',
      name: '餐饮',
      icon: '🍜',
      color: '#EA580C',
      children: [
        { id: 'cat_food_breakfast', name: '早餐', icon: '🥐' },
        { id: 'cat_food_meals', name: '午餐', icon: '🍱' },
        { id: 'cat_food_takeout', name: '晚餐', icon: '🍲' },
        { id: 'cat_food_supper', name: '夜宵', icon: '🍢' },
        { id: 'cat_food_stock', name: '食材储备', icon: '🥫' },
        { id: 'cat_food_snack', name: '零食', icon: '🍪' },
        { id: 'cat_food_drink', name: '饮料水果', icon: '🥤' },
        { id: 'cat_food_grocery', name: '买菜原料', icon: '🥬' },
        { id: 'cat_food_seasoning', name: '油盐酱醋', icon: '🧂' },
        { id: 'cat_food_other', name: '餐饮其他', icon: '🍽️' },
      ],
    },
    {
      id: 'cat_transport',
      type: 'expense',
      name: '交通',
      icon: '🚗',
      color: '#0284C7',
      children: [
        { id: 'cat_trans_charge', name: '充电', icon: '⚡' },
        { id: 'cat_trans_inspect', name: '审车', icon: '📋' },
        { id: 'cat_trans_taxi', name: '打车', icon: '🚕' },
        { id: 'cat_trans_bus', name: '公交', icon: '🚌' },
        { id: 'cat_trans_fuel', name: '加油', icon: '⛽' },
        { id: 'cat_trans_park', name: '停车费', icon: '🅿️' },
        { id: 'cat_trans_subway', name: '地铁', icon: '🚇' },
        { id: 'cat_trans_train', name: '火车', icon: '🚄' },
        { id: 'cat_trans_coach', name: '长途汽车', icon: '🚍' },
        { id: 'cat_trans_trip', name: '飞机', icon: '✈️' },
        { id: 'cat_trans_bike', name: '自行车', icon: '🚲' },
        { id: 'cat_trans_ship', name: '船舶', icon: '🚢' },
        { id: 'cat_trans_repair', name: '保养维修', icon: '🔧' },
        { id: 'cat_trans_toll', name: '过路过桥', icon: '🛣️' },
        { id: 'cat_trans_fine', name: '罚款赔偿', icon: '⚠️' },
        { id: 'cat_trans_loan', name: '车款车贷', icon: '🚘' },
        { id: 'cat_trans_insure', name: '车险', icon: '🛡️' },
        { id: 'cat_trans_license', name: '驾照费用', icon: '🪪' },
      ],
    },
    {
      id: 'cat_shopping',
      type: 'expense',
      name: '购物',
      icon: '🛒',
      color: '#7C3AED',
      children: [
        { id: 'cat_shop_food', name: '食品', icon: '🍞' },
        { id: 'cat_shop_daily', name: '家居百货', icon: '🧴' },
        { id: 'cat_shop_tea', name: '茶或饮料', icon: '🍵' },
        { id: 'cat_shop_digital', name: '电子数码', icon: '💻' },
        { id: 'cat_shop_clothes', name: '服饰鞋包', icon: '👕' },
        { id: 'cat_shop_tobacco', name: '烟酒', icon: '🍷' },
        { id: 'cat_shop_medical', name: '医疗用品', icon: '🩹' },
        { id: 'cat_shop_stationery', name: '文具玩具', icon: '✏️' },
        { id: 'cat_fun_sub', name: '会员费', icon: '👑' },
        { id: 'cat_shop_furniture', name: '家具家纺', icon: '🛋️' },
        { id: 'cat_shop_car', name: '汽车等用品', icon: '🛞' },
        { id: 'cat_shop_appliance', name: '电器', icon: '📺' },
        { id: 'cat_shop_beauty', name: '化妆护肤', icon: '💄' },
        { id: 'cat_shop_baby', name: '宝宝用品', icon: '👶' },
        { id: 'cat_shop_formula', name: '奶粉', icon: '🍼' },
        { id: 'cat_shop_sport', name: '运动装备', icon: '👟' },
        { id: 'cat_study_book', name: '报刊书籍', icon: '📚' },
        { id: 'cat_shop_jewelry', name: '珠宝首饰', icon: '💍' },
        { id: 'cat_shop_health', name: '保健用品', icon: '💊' },
        { id: 'cat_shop_print', name: '摄影文印', icon: '📷' },
        { id: 'cat_shop_other', name: '购物其他', icon: '🛍️' },
      ],
    },
    {
      id: 'cat_fun',
      type: 'expense',
      name: '娱乐',
      icon: '🎬',
      color: '#DB2777',
      children: [
        { id: 'cat_fun_travel', name: '旅游度假', icon: '🏖️' },
        { id: 'cat_fun_movie', name: '电影', icon: '🎬' },
        { id: 'cat_fun_game', name: '网游电玩', icon: '🎮' },
        { id: 'cat_fun_chess', name: '麻将棋牌', icon: '🀄' },
        { id: 'cat_fun_spa', name: '洗浴足浴', icon: '🛁' },
        { id: 'cat_fun_sport', name: '运动健身', icon: '🏋️' },
        { id: 'cat_fun_pet', name: '花鸟宠物', icon: '🐾' },
        { id: 'cat_fun_party', name: '聚会玩乐', icon: '🎉' },
        { id: 'cat_fun_cafe', name: '茶酒咖啡', icon: '☕' },
        { id: 'cat_fun_ktv', name: '卡拉OK', icon: '🎤' },
        { id: 'cat_fun_show', name: '歌舞演出', icon: '🎭' },
        { id: 'cat_fun_other', name: '娱乐其他', icon: '🎲' },
      ],
    },
    {
      id: 'cat_medical',
      type: 'expense',
      name: '医教',
      icon: '🏥',
      color: '#DC2626',
      children: [
        { id: 'cat_med_insurance', name: '医保', icon: '🛡️' },
        { id: 'cat_edu_tutor', name: '教培辅导', icon: '📖' },
        { id: 'cat_med_social', name: '社会保险', icon: '🏛️' },
        { id: 'cat_med_drug', name: '医疗药品', icon: '💊' },
        { id: 'cat_med_clinic', name: '挂号门诊', icon: '🏥' },
        { id: 'cat_med_wellness', name: '养生保健', icon: '🌿' },
        { id: 'cat_med_hospital', name: '住院费', icon: '🛏️' },
        { id: 'cat_med_elder', name: '养老院', icon: '🏡' },
        { id: 'cat_edu_textbook', name: '学杂教材', icon: '📓' },
        { id: 'cat_edu_exam', name: '培训考试', icon: '📝' },
        { id: 'cat_edu_preschool', name: '幼儿教育', icon: '🧸' },
        { id: 'cat_edu_tuition', name: '学费', icon: '🎓' },
        { id: 'cat_edu_private', name: '家教补习', icon: '👩‍🏫' },
        { id: 'cat_edu_abroad', name: '出国留学', icon: '🌍' },
        { id: 'cat_edu_loan', name: '助学贷款', icon: '🏦' },
        { id: 'cat_med_other', name: '医教其他', icon: '🩺' },
      ],
    },
    {
      id: 'cat_housing',
      type: 'expense',
      name: '居家',
      icon: '🏠',
      color: '#0F766E',
      children: [
        { id: 'cat_house_utility', name: '水电燃气', icon: '💡' },
        { id: 'cat_house_rent', name: '住宿房租', icon: '🏠' },
        { id: 'cat_house_mortgage', name: '房款房贷', icon: '🏢' },
        { id: 'cat_house_net', name: '手机电话', icon: '📱' },
        { id: 'cat_house_hair', name: '美发美容', icon: '💇' },
        { id: 'cat_house_heating', name: '暖气费', icon: '🔥' },
        { id: 'cat_house_prop', name: '物业', icon: '🏘️' },
        { id: 'cat_house_express', name: '快递邮政', icon: '📦' },
        { id: 'cat_house_broadband', name: '电脑宽带', icon: '🌐' },
        { id: 'cat_house_repair', name: '电子电器维修', icon: '🛠️' },
        { id: 'cat_house_cleaning', name: '家政服务', icon: '🧹' },
        { id: 'cat_house_material', name: '材料建材', icon: '🧱' },
        { id: 'cat_house_tax', name: '税费手续费', icon: '🧾' },
        { id: 'cat_house_insure', name: '保险费', icon: '🛡️' },
        { id: 'cat_house_loan', name: '消费贷款', icon: '💳' },
        { id: 'cat_house_missing', name: '漏记款', icon: '❓' },
        { id: 'cat_house_other', name: '生活其他', icon: '🏡' },
      ],
    },
    {
      id: 'cat_give',
      type: 'expense',
      name: '给予',
      icon: '💝',
      color: '#E11D48',
      children: [
        { id: 'cat_give_parents', name: '父母', icon: '👨‍👩‍👧' },
        { id: 'cat_give_partner', name: '亲爱的', icon: '❤️' },
        { id: 'cat_give_other', name: '其他', icon: '🎁' },
        { id: 'cat_soc_family', name: '孝敬', icon: '🙏' },
        { id: 'cat_give_donate', name: '捐赠', icon: '🤝' },
      ],
    },
    {
      id: 'cat_invest_exp',
      type: 'expense',
      name: '投资',
      icon: '📈',
      color: '#2563EB',
      children: [
        { id: 'cat_inv_exp_stock', name: '股票', icon: '📊' },
        { id: 'cat_inv_exp_fund', name: '基金', icon: '💹' },
        { id: 'cat_inv_exp_insure', name: '保险', icon: '🛡️' },
        { id: 'cat_inv_exp_tax', name: '税费', icon: '🧾' },
        { id: 'cat_inv_exp_interest', name: '利息支出', icon: '💸' },
        { id: 'cat_inv_exp_capital', name: '出资', icon: '💰' },
        { id: 'cat_inv_exp_wealth', name: '理财产品', icon: '🏦' },
        { id: 'cat_inv_exp_futures', name: '证券期货', icon: '📉' },
        { id: 'cat_inv_exp_fx', name: '外汇', icon: '💱' },
        { id: 'cat_inv_exp_metal', name: '贵金属', icon: '🥇' },
        { id: 'cat_inv_exp_collect', name: '收藏品', icon: '🏺' },
        { id: 'cat_inv_exp_other', name: '投资其他', icon: '📈' },
      ],
    },
    {
      id: 'cat_social',
      type: 'expense',
      name: '人情',
      icon: '🧧',
      color: '#D97706',
      children: [
        { id: 'cat_food_party', name: '请客', icon: '🍻' },
        { id: 'cat_soc_gift', name: '礼金红包', icon: '🧧' },
        { id: 'cat_soc_item', name: '物品', icon: '🎁' },
        { id: 'cat_soc_payfor', name: '代付款', icon: '💳' },
      ],
    },
    {
      id: 'cat_business',
      type: 'expense',
      name: '生意',
      icon: '💼',
      color: '#4F46E5',
      children: [
        { id: 'cat_biz_purchase', name: '进货采购', icon: '📦' },
        { id: 'cat_biz_labor', name: '人工支出', icon: '👷' },
        { id: 'cat_biz_material', name: '材料辅料', icon: '🔩' },
        { id: 'cat_biz_office', name: '办公费用', icon: '🖨️' },
        { id: 'cat_biz_logistics', name: '交通运输', icon: '🚚' },
        { id: 'cat_biz_project', name: '工程付款', icon: '🏗️' },
        { id: 'cat_biz_ops', name: '运营费', icon: '⚙️' },
        { id: 'cat_biz_meeting', name: '会务费', icon: '🤝' },
        { id: 'cat_biz_marketing', name: '营销广告', icon: '📣' },
        { id: 'cat_biz_rent', name: '店面租金', icon: '🏪' },
        { id: 'cat_biz_reg', name: '注册登记', icon: '📜' },
        { id: 'cat_biz_other', name: '生意其他', icon: '💼' },
      ],
    },
    {
      id: 'cat_other_exp',
      type: 'expense',
      name: '其他',
      icon: '🧾',
      color: '#475467',
      isSystem: true,
      children: [
        { id: 'cat_other_tax', name: '补交税款', icon: '🏛️' },
        { id: 'cat_other_fine', name: '其他罚款', icon: '⚠️' },
        { id: 'cat_other_diff', name: '差额', icon: '⚖️' },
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
  ];
  return flattenCategoryGroups(expenseGroups, now);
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
      ownerId: LOCAL_OWNER_ID,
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
      ownerId: LOCAL_OWNER_ID,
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
      ownerId: LOCAL_OWNER_ID,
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
      ownerId: LOCAL_OWNER_ID,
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
      ownerId: LOCAL_OWNER_ID,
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
      ownerId: LOCAL_OWNER_ID,
    },
  ];

  // 收入分类
  const incomeGroups: CategorySeedGroup[] = [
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

  const categories: Category[] = [
    ...buildDefaultExpenseCategories(now),
    ...flattenCategoryGroups(incomeGroups, now),
  ];

  const tags: Tag[] = [
    { id: 'tag_trip', name: '出差', color: '#2563EB', isArchived: false, createdAt: now, updatedAt: now, ownerId: LOCAL_OWNER_ID },
    { id: 'tag_travel', name: '旅行', color: '#0F766E', isArchived: false, createdAt: now, updatedAt: now, ownerId: LOCAL_OWNER_ID },
    { id: 'tag_social', name: '人情', color: '#D97706', isArchived: false, createdAt: now, updatedAt: now, ownerId: LOCAL_OWNER_ID },
    { id: 'tag_family', name: '家庭', color: '#7C3AED', isArchived: false, createdAt: now, updatedAt: now, ownerId: LOCAL_OWNER_ID },
  ];

  return { ledgers: buildDefaultLedgers(now), accounts, categories, tags };
}
