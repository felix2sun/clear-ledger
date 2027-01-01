import type { OcrTextLine } from '../../modules/native-ocr';
import { Account, Category, LedgerSnapshot, Merchant } from '../types/ledger';
import { yuanToCents } from '../utils/money';

export type DetectedReceiptPlatform = 'wechat' | 'alipay' | 'bank' | 'unknown';

export interface ParsedReceiptDraft {
  id: string;
  imageUri?: string;
  platform: DetectedReceiptPlatform;
  engine: 'apple_vision' | 'google_mlkit_zh' | 'cloud_vision' | 'text_rule';
  type: 'expense' | 'income' | 'transfer';
  /** 识别出的主金额（分） */
  amount: number;
  /** 识别出的转账/提现手续费（分） */
  feeAmount: number;
  /** 匹配到的主账户（或转出账户）ID */
  accountId: string;
  /** 转账时的转入账户 ID */
  toAccountId: string | null;
  /** 匹配到的一级或二级分类 ID（转账为 null） */
  categoryId: string | null;
  /** 识别出的交易发生时间戳（毫秒） */
  occurredAt: number;
  /** 提取出的商户简称（用于本地自学习分类记忆） */
  merchant: string;
  /** 自动组合的备注（商户 + 商品说明） */
  note: string;
  /** 识别置信度提示 */
  confidence: 'high' | 'medium' | 'low';
  rawText: string;
}

const NOISE_HEADER_PATTERNS = [
  /^\d{1,2}:\d{2}$/, // 手机顶部状态栏时钟
  /^[45]G\b/i,
  /^LTE\b/i,
  /^\d{1,3}%$/,
  /^\d+(?:\.\d+)?\s*[KM]B\/s$/i,
  /^<(?:返回)?$/,
  /^✕$|^×$/,
  /^[·•.…>›]+$/,
  /^账单详情\s*[>›]?$/,
  /^交易详情\s*[>›]?$/,
  /^查看详情\s*[>›]?$/,
  /^全部账单$/,
  /^服务消息$/,
  /^支付消息$/,
  /^支付助手$/,
  /^微信支付$/,
  /^支付宝$/,
  /^我的账单$/,
  /^支付服务$/,
  /^支付成功$/,
  /^交易成功$/,
  /^付款成功$/,
  /^自动扣款成功$/,
  /^扣款成功$/,
  /^收款成功$/,
  /^转账成功$/,
  /^退款成功$/,
  /^已收钱$/,
  /^已存入零钱$/,
  /^交易关闭$/,
  /^使用.+支付$/,
];

const IGNORE_AMOUNT_LINE_KEYWORDS = [
  '单号',
  '订单号',
  '交易号',
  '流水号',
  '凭证号',
  '优惠',
  '立减',
  '立减金',
  '抵扣金额',
  '红包',
  '支付奖励',
  '服务推荐',
  '代金券',
  '折扣',
  '积分',
  '原价',
  '订单金额',
  '余额:',
  '可用余额',
  '账单服务',
  '常见问题',
  '客服',
];

const EXPLICIT_PAID_AMOUNT_LABELS = [
  '实付金额',
  '实际支付',
  '实付款',
  '交易金额',
  '付款金额',
  '转账金额',
  '提现金额',
  '消费金额',
  '扣款金额',
  '入账金额',
  '收款金额',
  '还款金额',
];

const TIME_LABELS = [
  '支付时间',
  '交易时间',
  '付款时间',
  '转账时间',
  '收款时间',
  '到账时间',
  '创建时间',
  '申请时间',
  '动账时间',
  '时间',
];

const ACCOUNT_SOURCE_LABELS = [
  '支付方式',
  '付款方式',
  '付款账户',
  '付款账号',
  '付款方',
  '扣款账户',
  '转出账户',
  '交易卡号',
];

const ACCOUNT_TARGET_LABELS = [
  '提现到',
  '到账账户',
  '收款账户',
  '转入账户',
  '还款账户',
  '还款卡号',
];

const MERCHANT_LABELS = [
  '商户全称',
  '收款方全称',
  '收款方',
  '商家名称',
  '交易对手',
  '对方户名',
  '收款人',
];

const GOODS_LABELS = ['商品说明', '商品', '转账说明', '付款备注', '附言', '摘要'];

interface KeywordRule {
  keywords: string[];
  /** 优先匹配种子分类 ID，若用户已删改则按 fallbackNames 模糊匹配名称 */
  seedId: string;
  fallbackNames: string[];
}

const EXPENSE_KEYWORD_RULES: KeywordRule[] = [
  {
    keywords: [
      '瑞幸', 'luckin', '星巴克', 'starbucks', '喜茶', '奈雪', '霸王茶姬', '蜜雪冰城',
      '古茗', '茶百道', '一点点', '沪上阿姨', '库迪', 'cotti', 'manner', '柠季', '咖啡', '奶茶', '茶饮',
    ],
    seedId: 'cat_food_drink',
    fallbackNames: ['咖啡奶茶', '零食饮料', '餐饮'],
  },
  {
    keywords: ['美团外卖', '饿了么', '拉扎斯', '外卖'],
    seedId: 'cat_food_takeout',
    fallbackNames: ['外卖', '餐饮'],
  },
  {
    keywords: [
      '盒马', '叮咚买菜', '朴朴', '山姆', '永辉', '沃尔玛', '大润发', '物美', '钱大妈',
      '百果园', '鲜丰水果', '生鲜', '菜场', '水果', '买菜',
    ],
    seedId: 'cat_food_grocery',
    fallbackNames: ['买菜水果', '生鲜', '餐饮'],
  },
  {
    keywords: ['海底捞', '烤肉', '火锅', '酒楼', '居酒屋', '大排档', '聚餐'],
    seedId: 'cat_food_party',
    fallbackNames: ['请客聚餐', '餐饮'],
  },
  {
    keywords: [
      '麦当劳', '金拱门', '肯德基', 'kfc', '必胜客', '汉堡王', '萨莉亚', '老乡鸡',
      '真功夫', '大米先生', '沙县', '兰州拉面', '面馆', '餐饮', '餐厅', '饭店', '食堂',
      '快餐', '小吃', '烧烤', '早餐', '午餐', '晚餐', '烘焙', '面包',
    ],
    seedId: 'cat_food_meals',
    fallbackNames: ['三餐堂食', '餐饮'],
  },
  {
    keywords: [
      '地铁', '公交', '一卡通', '交通卡', '交运行', '深圳通', '羊城通', '岭南通', '亿通行', 'Metro',
      '乘车码', '轨道交通', '巴士',
    ],
    seedId: 'cat_trans_subway',
    fallbackNames: ['公交地铁', '交通'],
  },
  {
    keywords: ['滴滴', '高德打车', '花小猪', '曹操出行', 'T3出行', '享道', '出租车', '打车', '网约车', '快车'],
    seedId: 'cat_trans_taxi',
    fallbackNames: ['打车', '交通'],
  },
  {
    keywords: ['中国石化', '中石化', '中国石油', '中石油', '壳牌', '中海油', '特来电', '星星充电', '加油', '充电桩'],
    seedId: 'cat_trans_fuel',
    fallbackNames: ['加油充电', '交通'],
  },
  {
    keywords: ['捷停车', 'ETCP', '停车场', '停车费', 'ETC', '高速通行'],
    seedId: 'cat_trans_park',
    fallbackNames: ['停车过路', '交通'],
  },
  {
    keywords: ['12306', '中铁网络', '铁路', '携程', '去哪儿', '飞猪', '同程', '航空', '南航', '东航', '国航', '机票', '火车票'],
    seedId: 'cat_trans_trip',
    fallbackNames: ['火车机票', '交通'],
  },
  {
    keywords: ['优衣库', 'ZARA', '迪卡侬', '耐克', '阿迪达斯', '李宁', '安踏', '波司登', '服饰', '服装', '女装', '男装', '鞋'],
    seedId: 'cat_shop_clothes',
    fallbackNames: ['服饰鞋包', '购物'],
  },
  {
    keywords: ['Apple', '苹果', '京东数码', '小米之家', '华为商城', '大疆', '数码', '电器', '电脑', '手机'],
    seedId: 'cat_shop_digital',
    fallbackNames: ['数码电器', '购物'],
  },
  {
    keywords: ['丝芙兰', '屈臣氏', '调色师', '完美日记', '化妆品', '护肤', '美妆', '美容', '理发'],
    seedId: 'cat_shop_beauty',
    fallbackNames: ['护肤美妆', '购物'],
  },
  {
    keywords: ['淘宝', '天猫', '京东', '拼多多', '唯品会', '名创优品', '无印良品', '全家', '罗森', '7-ELEVEn', '便利店', '超市', '百货'],
    seedId: 'cat_shop_daily',
    fallbackNames: ['日用百货', '购物'],
  },
  {
    keywords: ['中国移动', '中国联通', '中国电信', '话费', '宽带', '流量'],
    seedId: 'cat_house_net',
    fallbackNames: ['话费宽带', '居住'],
  },
  {
    keywords: ['供电', '电费', '水务', '水费', '燃气', '天然气', '供暖'],
    seedId: 'cat_house_utility',
    fallbackNames: ['水电燃气', '居住'],
  },
  {
    keywords: ['自如', '贝壳', '房租', '租金', '按揭', '房贷'],
    seedId: 'cat_house_rent',
    fallbackNames: ['房租房贷', '居住'],
  },
  {
    keywords: ['物业', '保洁', '家政', '丰巢'],
    seedId: 'cat_house_prop',
    fallbackNames: ['物业家政', '居住'],
  },
  {
    keywords: ['猫眼', '淘票票', '万达影城', '电影', '大麦', '演唱会', '剧场'],
    seedId: 'cat_fun_movie',
    fallbackNames: ['电影演出', '娱乐'],
  },
  {
    keywords: ['Keep', '乐刻', '健身', '游泳', '羽毛球', '球馆'],
    seedId: 'cat_fun_sport',
    fallbackNames: ['运动健身', '娱乐'],
  },
  {
    keywords: ['腾讯视频', '爱奇艺', '优酷', '哔哩哔哩', 'B站', '网易云音乐', 'QQ音乐', 'iCloud', 'Steam', '任天堂', '会员', '订阅'],
    seedId: 'cat_fun_sub',
    fallbackNames: ['会员订阅', '娱乐'],
  },
  {
    keywords: ['酒店', '民宿', '华住', '亚朵', '如家', '汉庭', '景区', '门票'],
    seedId: 'cat_fun_travel',
    fallbackNames: ['旅行度假', '娱乐'],
  },
  {
    keywords: ['医院', '门诊', '诊所', '妇幼', '口腔', '齿科', '挂号'],
    seedId: 'cat_med_clinic',
    fallbackNames: ['门诊挂号', '医疗'],
  },
  {
    keywords: ['大参林', '老百姓大药房', '益丰', '一心堂', '海王星辰', '药房', '药店', '买药', '体检'],
    seedId: 'cat_med_drug',
    fallbackNames: ['买药体检', '医疗'],
  },
  {
    keywords: ['微信红包', '红包', '礼金', '随礼'],
    seedId: 'cat_soc_gift',
    fallbackNames: ['红包礼金', '人情'],
  },
  {
    keywords: ['书店', '当当', '得到', '知网', '培训', '课程', '学费'],
    seedId: 'cat_study_book',
    fallbackNames: ['书籍资料', '学习'],
  },
];

const INCOME_KEYWORD_RULES: KeywordRule[] = [
  {
    keywords: ['工资', '薪资', '代发工资', '薪酬', '奖金', '年终奖', '绩效'],
    seedId: 'cat_sal_base',
    fallbackNames: ['基本工资', '薪资'],
  },
  {
    keywords: ['理财', '分红', '利息', '结息', '收益', '基金'],
    seedId: 'cat_inv_profit',
    fallbackNames: ['理财收益', '理财'],
  },
  {
    keywords: ['红包', '礼金'],
    seedId: 'cat_gift_redpack',
    fallbackNames: ['红包礼金', '人情礼金'],
  },
  {
    keywords: ['闲鱼', '转转', '二手'],
    seedId: 'cat_in_secondhand',
    fallbackNames: ['闲置回血', '其他收入'],
  },
  {
    keywords: ['退税', '补贴', '津贴', '公积金'],
    seedId: 'cat_in_subsidy',
    fallbackNames: ['补贴退税', '其他收入'],
  },
];

/**
 * 将带坐标的 OCR 文本框按视觉同一行（top 相近）合并，使得左侧标签（"支付时间"）和右侧值（"2026-12-25 14:22"）拼接到同一行。
 */
export function mergeOcrLinesIntoRows(lines: OcrTextLine[], fallbackText: string): string[] {
  if (!lines || lines.length === 0) {
    return fallbackText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  // 过滤明显位于手机最顶部状态栏 (< 4.5% 高度且像时钟/电量/网速) 的干扰项
  const filtered = lines.filter((l) => {
    const t = l.text.trim();
    if (!t) return false;
    if (
      l.top < 0.045 &&
      (/^\d{1,2}:\d{2}/.test(t) ||
        /\d+%/.test(t) ||
        /^[45]G/i.test(t) ||
        /[KM]B\/s/i.test(t) ||
        /^\d{1,3}$/.test(t))
    ) {
      return false;
    }
    if (/^[·•.…]+$/.test(t)) {
      return false;
    }
    return true;
  });

  const sorted = [...filtered].sort((a, b) => {
    const hA = a.height > 0 ? a.height : 0.02;
    const hB = b.height > 0 ? b.height : 0.02;
    return a.top + hA / 2 - (b.top + hB / 2);
  });
  const rowGroups: OcrTextLine[][] = [];

  for (const item of sorted) {
    const lastGroup = rowGroups[rowGroups.length - 1];
    if (!lastGroup) {
      rowGroups.push([item]);
      continue;
    }
    const itemHeight = item.height > 0 ? item.height : 0.02;
    const itemCenterY = item.top + itemHeight / 2;
    const avgHeight =
      lastGroup.reduce((s, x) => s + (x.height > 0 ? x.height : 0.02), 0) / lastGroup.length;
    const avgCenterY =
      lastGroup.reduce((s, x) => s + x.top + (x.height > 0 ? x.height : 0.02) / 2, 0) /
      lastGroup.length;

    const minH = Math.min(avgHeight, itemHeight);
    const threshold = Math.max(0.005, minH * 0.65);

    const groupTop = lastGroup.reduce((m, x) => Math.min(m, x.top), 1);
    const groupBottom = lastGroup.reduce(
      (m, x) => Math.max(m, x.top + (x.height > 0 ? x.height : 0.02)),
      0
    );
    const overlap = Math.min(groupBottom, item.top + itemHeight) - Math.max(groupTop, item.top);
    const overlapRatio = minH > 0 ? overlap / minH : 0;

    if (Math.abs(itemCenterY - avgCenterY) <= threshold || overlapRatio >= 0.4) {
      lastGroup.push(item);
    } else {
      rowGroups.push([item]);
    }
  }

  return rowGroups
    .map((group) =>
      group
        .sort((a, b) => a.left - b.left)
        .map((x) => x.text.trim())
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter(Boolean);
}

export function detectPlatform(fullText: string): DetectedReceiptPlatform {
  if (
    /微信支付|零钱通|已存入零钱|商户单号|转账单号|微信红包|当前状态|全部账单|我的账单|支付服务|交易单号\s*4200/.test(
      fullText
    )
  ) {
    return 'wechat';
  }
  if (
    /支付宝|花呗|余额宝|支付宝交易号|商家订单号|支付消息|服务消息|付款方式|支付奖励|立减金|碰支付|因公付/.test(
      fullText
    )
  ) {
    return 'alipay';
  }
  if (/银行|云闪付|尾号|付款账号|收款账号|活期|银联|动账/.test(fullText)) {
    return 'bank';
  }
  if (/零钱|支付方式/.test(fullText)) {
    return 'wechat';
  }
  return 'unknown';
}

const ALL_KNOWN_FIELD_LABELS = [
  ...EXPLICIT_PAID_AMOUNT_LABELS,
  ...TIME_LABELS,
  ...ACCOUNT_SOURCE_LABELS,
  ...ACCOUNT_TARGET_LABELS,
  ...MERCHANT_LABELS,
  ...GOODS_LABELS,
  '抵扣金额',
  '支付奖励',
  '服务推荐',
  '扣款服务',
  '账单分类',
  '当前状态',
  '手续费',
  '服务费',
  '订单金额',
  '商家订单号',
  '支付宝交易号',
  '交易单号',
  '商户单号',
  '转账单号',
];

function startsWithKnownFieldLabel(row: string): boolean {
  const cleaned = row.trim();
  return ALL_KNOWN_FIELD_LABELS.some((label) => {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`^(?:[·•*\\-\\s]*)${escaped}(?:\\s*[:：]|\\s|$)`).test(cleaned);
  });
}

/**
 * 提取形如 "支付时间 2026-12-25 14:22:10" 或下一行的值
 */
function findValueByLabels(rows: string[], labels: string[]): string | null {
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    for (const label of labels) {
      const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const inlineMatch = new RegExp(`^(?:[·•*\\-\\s]*)${escaped}\\s*[:：]?\\s+(.+)$`).exec(row) ||
        new RegExp(`^(?:[·•*\\-\\s]*)${escaped}\\s*[:：]\\s*(.+)$`).exec(row);
      if (inlineMatch && inlineMatch[1]!.trim()) {
        return inlineMatch[1]!.trim();
      }
      if (row.replace(/^[·•*\-\s]+/, '').replace(/[:：]/g, '').trim() === label && i + 1 < rows.length) {
        const nextRow = rows[i + 1]!.trim();
        if (nextRow && !startsWithKnownFieldLabel(nextRow)) return nextRow;
      }
    }
  }
  return null;
}

/**
 * 从卡片文本中提取付款方式线索：
 * 1. 优先匹配显式标签（付款方式 / 支付方式 / 付款账户 等）
 * 2. 匹配微信卡片常见句式“使用招商银行信用卡(5603)支付”
 * 3. 兜底匹配非优惠/非营销行中的明确金融账户名称
 */
function extractAccountSourceHint(rows: string[]): string {
  const labeled = findValueByLabels(rows, ACCOUNT_SOURCE_LABELS);
  if (labeled) return labeled;

  for (const row of rows) {
    const usingMatch = /使用\s*(.+?)\s*支付/.exec(row);
    if (usingMatch && usingMatch[1]!.trim()) {
      return usingMatch[1]!.trim();
    }
  }

  for (const row of rows) {
    if (IGNORE_AMOUNT_LINE_KEYWORDS.some((kw) => row.includes(kw))) continue;
    if (startsWithKnownFieldLabel(row)) continue;
    if (
      /^(?:[\u4e00-\u9fa5]{2,12}(?:信用卡|储蓄卡|借记卡|贷记卡)(?:[(（]\d{4}[)）])?|花呗|余额宝|微信零钱|零钱通|账户余额|京东白条|因公付(?:[(（].+[)）])?)$/.test(
        row.trim()
      )
    ) {
      return row.trim();
    }
  }

  return '';
}

function normalizeMinusSign(s: string): string {
  return s.replace(/[−–—－]/g, '-').replace(/[＋]/g, '+');
}

function extractAmountAndDirection(
  rows: string[],
  rawLines: OcrTextLine[],
  fullText: string
): {
  amountCents: number;
  feeCents: number;
  direction: 'expense' | 'income' | 'transfer';
  heroRowIndex: number;
} {
  let feeCents = 0;
  // 提取手续费/服务费（如微信零钱提现 "服务费 ¥1.00"）
  const feeValue = findValueByLabels(rows, ['手续费', '服务费']);
  if (feeValue) {
    const feeMatch = /([0-9]+(?:\.[0-9]{1,2})?)/.exec(feeValue.replace(/,/g, ''));
    if (feeMatch) {
      const parsedFee = yuanToCents(feeMatch[1]!);
      if (!Number.isNaN(parsedFee) && parsedFee > 0) {
        feeCents = parsedFee;
      }
    }
  }

  const isTransferText =
    /信用卡还款|自动还款|预约还款|零钱提现|提现到|转入余额宝|余额宝转出|账户互转|本人账户/.test(
      fullText
    );

  const isExplicitIncomeText =
    /已存入零钱|收款成功|已收钱|退款成功|退回零钱|退回原支付|代发工资|薪酬入账|汇入/.test(
      fullText
    );

  // 1. 优先找明确带有“实付金额 / 交易金额 / 转账金额”标签的值（可规避原价+优惠券干扰）
  const explicitVal = findValueByLabels(rows, EXPLICIT_PAID_AMOUNT_LABELS);
  let explicitAmount = 0;
  let explicitSign: '+' | '-' | null = null;
  if (explicitVal) {
    const norm = normalizeMinusSign(explicitVal).replace(/,/g, '');
    const m = /([+-])?\s*[¥￥]?\s*(\d+\.\d{1,2}|\d+)\s*(?:元|RMB|CNY)?/i.exec(norm);
    if (m) {
      const c = yuanToCents(m[2]!);
      if (!Number.isNaN(c) && c > 0 && c < 100_000_000_00) {
        explicitAmount = c;
        explicitSign = (m[1] as '+' | '-' | undefined) ?? null;
      }
    }
  }

  // 2. 扫描独立大字号主金额行（如 "-28.50"、"+1,500.00"、"¥35.00"、ML Kit 误识的 "Y 113.31"）
  let heroAmount = 0;
  let heroSign: '+' | '-' | null = null;
  let heroRowIndex = -1;

  for (let i = 0; i < rows.length; i += 1) {
    const parsedHero = parseStandaloneAmountRow(rows[i]!);
    if (parsedHero) {
      heroAmount = parsedHero.amountCents;
      heroSign = parsedHero.sign;
      heroRowIndex = i;
      break;
    }
  }

  // 3. 若仍未命中，按文本框高度最大或全文带小数金额兜底
  let fallbackAmount = 0;
  if (explicitAmount === 0 && heroAmount === 0) {
    const sortedByHeight = [...rawLines].sort((a, b) => (b.height || 0) - (a.height || 0));
    for (const line of sortedByHeight) {
      const t = normalizeMinusSign(line.text).replace(/,/g, '').trim();
      if (IGNORE_AMOUNT_LINE_KEYWORDS.some((kw) => t.includes(kw))) continue;
      const m = /([+-])?\s*[¥￥]?\s*(\d+\.\d{2})/.exec(t);
      if (m) {
        const c = yuanToCents(m[2]!);
        if (!Number.isNaN(c) && c > 0) {
          fallbackAmount = c;
          if (!heroSign && m[1]) heroSign = m[1] as '+' | '-';
          break;
        }
      }
    }
    if (fallbackAmount === 0) {
      for (const row of rows) {
        if (IGNORE_AMOUNT_LINE_KEYWORDS.some((kw) => row.includes(kw))) continue;
        const norm = normalizeMinusSign(row).replace(/,/g, '');
        const m = /(?:[¥￥]|人民币|RMB)\s*(\d+(?:\.\d{1,2})?)|(\d+\.\d{2})\s*元/i.exec(norm);
        if (m) {
          const numStr = m[1] || m[2]!;
          const c = yuanToCents(numStr);
          if (!Number.isNaN(c) && c > 0) {
            fallbackAmount = c;
            break;
          }
        }
      }
    }
  }

  const finalAmount = explicitAmount || heroAmount || fallbackAmount;
  const finalSign = explicitSign ?? heroSign;

  let direction: 'expense' | 'income' | 'transfer' = 'expense';
  if (isTransferText) {
    direction = 'transfer';
  } else if (finalSign === '+' || (finalSign !== '-' && isExplicitIncomeText)) {
    direction = 'income';
  }

  return {
    amountCents: finalAmount,
    feeCents,
    direction,
    heroRowIndex,
  };
}

export function parseDateTimeString(
  text: string,
  nowTs: number,
  options?: { allowTimeOnly?: boolean }
): number | null {
  const cleaned = sanitizeOcrText(text);
  if (!cleaned) return null;

  const now = new Date(nowTs);
  // 匹配 2026年12月25日 14:22(:10)? 或 2026-12-25 14:22(:10)? 或 2026/12/25 14:22
  const fullMatch =
    /(20\d{2})\s*[年\-/.]\s*(\d{1,2})\s*[月\-/.]\s*(\d{1,2})\s*日?\s+(\d{1,2})\s*[:：]\s*(\d{1,2})(?:\s*[:：]\s*(\d{1,2}))?/.exec(
      cleaned
    );
  if (fullMatch) {
    const y = Number(fullMatch[1]);
    const m = Number(fullMatch[2]);
    const d = Number(fullMatch[3]);
    const hh = Number(fullMatch[4]);
    const mm = Number(fullMatch[5]);
    const ss = fullMatch[6] ? Number(fullMatch[6]) : 0;
    if (
      y >= 2000 &&
      y <= now.getFullYear() + 1 &&
      m >= 1 &&
      m <= 12 &&
      d >= 1 &&
      d <= 31 &&
      hh <= 23 &&
      mm <= 59
    ) {
      return new Date(y, m - 1, d, hh, mm, ss).getTime();
    }
  }

  // 匹配无年份：12月25日 14:22 或 12-25 14:22
  const noYearMatch =
    /(?:^|\D)(\d{1,2})\s*[月\-/]\s*(\d{1,2})\s*日?\s+(\d{1,2})\s*[:：]\s*(\d{1,2})(?:\s*[:：]\s*(\d{1,2}))?/.exec(
      cleaned
    );
  if (noYearMatch) {
    const m = Number(noYearMatch[1]);
    const d = Number(noYearMatch[2]);
    const hh = Number(noYearMatch[3]);
    const mm = Number(noYearMatch[4]);
    const ss = noYearMatch[5] ? Number(noYearMatch[5]) : 0;
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31 && hh <= 23 && mm <= 59) {
      let candidate = new Date(now.getFullYear(), m - 1, d, hh, mm, ss).getTime();
      // 跨年场景（如 1 月初识别去年 12 月底的无年份截图）：若推算时间超过当前 24 小时，则回退一年
      if (candidate > nowTs + 24 * 60 * 60 * 1000) {
        candidate = new Date(now.getFullYear() - 1, m - 1, d, hh, mm, ss).getTime();
      }
      return candidate;
    }
  }

  // 仅日期：2026-12-25 或 2026年12月25日
  const dateOnlyMatch = /(20\d{2})\s*[年\-/.]\s*(\d{1,2})\s*[月\-/.]\s*(\d{1,2})\s*日?/.exec(
    cleaned
  );
  if (dateOnlyMatch) {
    const y = Number(dateOnlyMatch[1]);
    const m = Number(dateOnlyMatch[2]);
    const d = Number(dateOnlyMatch[3]);
    if (y >= 2000 && y <= now.getFullYear() + 1 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return new Date(y, m - 1, d, now.getHours(), now.getMinutes(), 0).getTime();
    }
  }

  // 相对日期：昨天 21:31 / 前天 09:05 / 今天 14:22
  const relativeDayMatch =
    /(今天|今日|昨天|昨日|前天)\s*(\d{1,2})\s*[:：]\s*(\d{1,2})(?:\s*[:：]\s*(\d{1,2}))?/.exec(
      cleaned
    );
  if (relativeDayMatch) {
    const tag = relativeDayMatch[1]!;
    const hh = Number(relativeDayMatch[2]);
    const mm = Number(relativeDayMatch[3]);
    const ss = relativeDayMatch[4] ? Number(relativeDayMatch[4]) : 0;
    if (hh <= 23 && mm <= 59) {
      const offsetDays =
        tag === '昨天' || tag === '昨日' ? -1 : tag === '前天' ? -2 : 0;
      return new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + offsetDays,
        hh,
        mm,
        ss
      ).getTime();
    }
  }

  // 星期相对日期：星期四 19:06 / 周四 19:06（基于当前时间往前推最近一个对应星期几）
  const weekdayMatch =
    /(?:星期|周)([一二三四五六日天])\s*(\d{1,2})\s*[:：]\s*(\d{1,2})(?:\s*[:：]\s*(\d{1,2}))?/.exec(
      cleaned
    );
  if (weekdayMatch) {
    const weekdayMap: Record<string, number> = {
      日: 0,
      天: 0,
      一: 1,
      二: 2,
      三: 3,
      四: 4,
      五: 5,
      六: 6,
    };
    const targetDow = weekdayMap[weekdayMatch[1]!];
    const hh = Number(weekdayMatch[2]);
    const mm = Number(weekdayMatch[3]);
    const ss = weekdayMatch[4] ? Number(weekdayMatch[4]) : 0;
    if (targetDow !== undefined && hh <= 23 && mm <= 59) {
      const currentDow = now.getDay();
      let diff = (currentDow - targetDow + 7) % 7;
      let candidate = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() - diff,
        hh,
        mm,
        ss
      ).getTime();
      if (candidate > nowTs + 60_000) {
        candidate = new Date(
          now.getFullYear(),
          now.getMonth(),
          now.getDate() - diff - 7,
          hh,
          mm,
          ss
        ).getTime();
      }
      return candidate;
    }
  }

  // 仅时分（无年月日，如 "14:22" 或 "今天 14:22:10"）：默认取当天的年月日
  if (options?.allowTimeOnly) {
    const timeOnlyMatch =
      /(?:^|今天|今日|\s)(\d{1,2})\s*[:：]\s*(\d{1,2})(?:\s*[:：]\s*(\d{1,2}))?(?:\s*$)/.exec(
        cleaned
      );
    if (timeOnlyMatch) {
      const hh = Number(timeOnlyMatch[1]);
      const mm = Number(timeOnlyMatch[2]);
      const ss = timeOnlyMatch[3] ? Number(timeOnlyMatch[3]) : 0;
      if (hh <= 23 && mm <= 59) {
        return new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, ss).getTime();
      }
    }
  }

  return null;
}

function extractOccurredAt(rows: string[], fullText: string, nowTs: number): number {
  const labeledTime = findValueByLabels(rows, TIME_LABELS);
  if (labeledTime) {
    const parsed = parseDateTimeString(labeledTime, nowTs, { allowTimeOnly: true });
    if (parsed !== null) return parsed;
  }

  for (const row of rows) {
    const parsed = parseDateTimeString(row, nowTs);
    if (parsed !== null) return parsed;
  }

  const fromFull = parseDateTimeString(fullText, nowTs);
  return fromFull ?? nowTs;
}

function matchBestAccount(
  hintText: string,
  platform: DetectedReceiptPlatform,
  accounts: Account[],
  fallbackId: string
): string {
  const visible = accounts.filter((a) => !a.isArchived && !a.isHidden);
  const active = visible.length > 0 ? visible : accounts.filter((a) => !a.isArchived);
  if (active.length === 0) return fallbackId;

  const cleanHint = hintText.trim();

  if (cleanHint) {
    // 1. 优先按 4 位卡尾号精确匹配（如 招商银行(6688) / 尾号6688 匹配账户名中的 6688）
    const tailMatch = /(?:尾号\s*|[(\（])(\d{4})(?:[)\）]|$|\D)/.exec(cleanHint);
    if (tailMatch) {
      const tail = tailMatch[1]!;
      const byTail = active.find((acc) => acc.name.includes(tail));
      if (byTail) return byTail.id;
    }

    // 2. 优先直接匹配用户在账本中命名的账户名（如用户建了“招商银行”、“京东白条”）
    for (const acc of active) {
      if (acc.name.length >= 2 && cleanHint.includes(acc.name)) {
        return acc.id;
      }
    }
  }

  // 2. 按支付方式语义词精确匹配账户类型
  if (/花呗|信用购|白条|月付/.test(cleanHint)) {
    const creditPay =
      active.find((a) => a.subType === 'credit_pay') ??
      active.find((a) => a.kind === 'liability');
    if (creditPay) return creditPay.id;
  }

  if (/信用卡|贷记卡/.test(cleanHint)) {
    const creditCard =
      active.find((a) => a.subType === 'credit_card') ??
      active.find((a) => a.kind === 'liability');
    if (creditCard) return creditCard.id;
  }

  if (/储蓄卡|借记卡|银行|尾号|\(\d{4}\)/.test(cleanHint)) {
    const debit = active.find((a) => a.subType === 'debit_card');
    if (debit) return debit.id;
  }

  if (/零钱|微信/.test(cleanHint)) {
    const wx = active.find((a) => a.id === 'acc_wechat' || /微信|零钱/.test(a.name));
    if (wx) return wx.id;
  }

  if (/余额宝|账户余额|支付宝/.test(cleanHint)) {
    const ali = active.find((a) => a.id === 'acc_alipay' || /支付宝|余额宝/.test(a.name));
    if (ali) return ali.id;
  }

  // 3. 若未提取到明确的“支付方式”字段，则根据截图所属平台兜底
  if (platform === 'wechat') {
    const wx = active.find((a) => a.id === 'acc_wechat' || /微信|零钱/.test(a.name));
    if (wx) return wx.id;
  }
  if (platform === 'alipay') {
    const ali = active.find((a) => a.id === 'acc_alipay' || /支付宝/.test(a.name));
    if (ali) return ali.id;
  }
  if (platform === 'bank') {
    const debit = active.find((a) => a.subType === 'debit_card');
    if (debit) return debit.id;
  }

  return fallbackId;
}

export function resolveCategoryByRules(
  searchText: string,
  merchantKey: string,
  type: 'expense' | 'income',
  categories: Category[],
  merchantMemory: Record<string, string>
): string | null {
  const activeCats = categories.filter((c) => !c.isArchived && c.type === type && !c.systemKey);
  if (activeCats.length === 0) return null;

  // 1. 优先命中本地自学习记忆（精确匹配 ➔ 前缀/包含匹配）
  if (merchantKey) {
    const lowerKey = merchantKey.toLowerCase();
    const exactRemembered = merchantMemory[lowerKey];
    if (exactRemembered && activeCats.some((c) => c.id === exactRemembered)) {
      return exactRemembered;
    }
    for (const [savedKey, savedCatId] of Object.entries(merchantMemory)) {
      if (
        savedKey.length >= 2 &&
        (lowerKey.includes(savedKey) || savedKey.includes(lowerKey)) &&
        activeCats.some((c) => c.id === savedCatId)
      ) {
        return savedCatId;
      }
    }
  }

  const lowerText = searchText.toLowerCase();

  // 2. 检查用户自定义分类名称是否直接出现在文本中（优先二级分类，其次一级分类）
  const secondaries = activeCats.filter((c) => c.parentId !== null);
  for (const sub of secondaries) {
    if (sub.name.length >= 2 && lowerText.includes(sub.name.toLowerCase())) {
      return sub.id;
    }
  }

  // 3. 匹配内置高频商户与生活场景词库
  const rules = type === 'expense' ? EXPENSE_KEYWORD_RULES : INCOME_KEYWORD_RULES;
  for (const rule of rules) {
    if (rule.keywords.some((kw) => lowerText.includes(kw.toLowerCase()))) {
      const exactSeed = activeCats.find((c) => c.id === rule.seedId);
      if (exactSeed) return exactSeed.id;

      for (const fname of rule.fallbackNames) {
        const byName = activeCats.find((c) => c.name.includes(fname));
        if (byName) return byName.id;
      }
    }
  }

  // 4. 再检查一级分类名是否命中
  const primaries = activeCats.filter((c) => c.parentId === null);
  for (const pri of primaries) {
    if (lowerText.includes(pri.name.toLowerCase())) {
      return pri.id;
    }
  }

  // 5. 默认兜底第一个一级分类
  return primaries[0]?.id ?? activeCats[0]?.id ?? null;
}

const PLACEHOLDER_TEXT_REGEX =
  /^(?:unknown(?:\s+(?:merchant|shop|store|item|goods|platform|source|note))?|null|none|nil|undefined|n\/a|na|nan|empty|unrecognized|unidentified|not\s+(?:available|applicable|found)|未知(?:商户|商家|商品|来源|平台|备注|名称)?|无(?:备注|说明|商户|商品)?|暂无(?:备注|说明|商户|商品)?|没有|空|未识别|无法识别|不详|[-—–_/\\·.,，。、\s]+)$/i;

/**
 * 过滤模型或账单原文中的无效占位词（如 unknown / 未知 / null / N/A / 无 / /），识别不出来时统一返回空字符串
 */
export function sanitizeOcrText(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  const trimmed = String(raw).trim();
  if (!trimmed || PLACEHOLDER_TEXT_REGEX.test(trimmed)) {
    return '';
  }
  // 处理模型拼接的 "unknown - xxx"、"xxx + unknown"、"unknown / unknown" 等形式
  if (/\s+[-+/]\s+/.test(trimmed)) {
    const parts = trimmed
      .split(/\s+[-+/]\s+/)
      .map((p) => p.trim())
      .filter((p) => p && !PLACEHOLDER_TEXT_REGEX.test(p));
    return parts.join(' - ');
  }
  return trimmed;
}

export function normalizeMerchantKey(merchant: string): string {
  const cleaned = sanitizeOcrText(merchant);
  if (!cleaned) return '';
  const normalized = cleaned
    .replace(/^(扫二维码付款-给|二维码收款-|转账-转给|商户_|特约_)/, '')
    .replace(/\s+[·•.…>›]+$/, '')
    .replace(/\([^)]*\)$/, '')
    .trim()
    .slice(0, 32);
  return sanitizeOcrText(normalized);
}

/**
 * 将识别出的商户名与用户在「管理 ➔ 商户」中维护的常用商户列表做归一对齐，
 * 避免同一商户被拆成多个变体名称（如“瑞幸咖啡科技园店”归一为“瑞幸咖啡”）。
 */
export function matchSavedMerchant(
  rawMerchant: string,
  savedMerchants?: Merchant[]
): string {
  const cleaned = normalizeMerchantKey(rawMerchant);
  if (!cleaned) return '';
  const active = (savedMerchants ?? []).filter((m) => !m.isArchived && m.name.trim().length > 0);
  if (active.length === 0) return cleaned;

  const lowerCleaned = cleaned.toLowerCase();
  const exact = active.find((m) => m.name.trim().toLowerCase() === lowerCleaned);
  if (exact) return exact.name.trim();

  // 按名称长度降序，优先命中更具体的常用商户（要求长度 >= 2 防止单字误命中）
  const sorted = [...active].sort((a, b) => b.name.trim().length - a.name.trim().length);
  for (const m of sorted) {
    const name = m.name.trim();
    const lowerName = name.toLowerCase();
    if (name.length >= 2 && (lowerCleaned.includes(lowerName) || lowerName.includes(lowerCleaned))) {
      return name;
    }
  }
  return cleaned;
}

function parseStandaloneAmountRow(
  rawRow: string
): { amountCents: number; sign: '+' | '-' | null } | null {
  if (IGNORE_AMOUNT_LINE_KEYWORDS.some((kw) => rawRow.includes(kw))) {
    return null;
  }
  const norm = normalizeMinusSign(rawRow)
    // 仅去除数字间千分位逗号（避免破坏其他文本）
    .replace(/(?<=\d),(?=\d{3}\b)/g, '')
    // 容错 ML Kit 在小数点前后插入空格或误识为中文句号（如 "13 . 90" / "10。00"）
    .replace(/(\d)\s*[.。]\s*(\d{1,2})\b/g, '$1.$2')
    // 容错状态词或“查看详情”与主金额偶发同行合并
    .replace(
      /^(?:付款成功|支付成功|交易成功|自动扣款成功|扣款成功|收款成功|转账成功|退款成功)\s*/,
      ''
    )
    .replace(/\s*(?:查看详情|账单详情)\s*[>›]?$/, '')
    .trim();

  // 严格匹配独立金额行：
  // 1) 带正负号（如 -28.50 / +1500.00 / -¥28.50）
  // 2) 带明确货币符号（¥ / ￥ / Ұ，如 ¥ 113.31 / ￥10）
  // 3) 兼容 ML Kit 将大字号加粗 ¥ 误识别为 Y / y / V / 羊 / 半 / #（要求后接 2 位小数金额，防止误命中普通字母/汉字）
  // 4) 纯两位小数金额（如 113.31 / 10.00）
  const m =
    /^([+-])\s*[¥￥ҰYyV羊半#]?\s*(\d+(?:\.\d{1,2})?)\s*(?:元)?$/.exec(norm) ||
    /^([+-])?\s*[¥￥Ұ]\s*(\d+(?:\.\d{1,2})?)\s*(?:元)?$/.exec(norm) ||
    /^([+-])?\s*[YyV羊半#]\s*(\d+\.\d{2})\s*(?:元)?$/.exec(norm) ||
    /^([+-])?\s*(\d+\.\d{2})\s*(?:元)?$/.exec(norm);

  if (!m) return null;
  const c = yuanToCents(m[2]!);
  if (Number.isNaN(c) || c <= 0 || c >= 100_000_000_00) return null;
  return {
    amountCents: c,
    sign: (m[1] as '+' | '-' | undefined) ?? null,
  };
}

function isStandaloneAmountRow(rawRow: string): boolean {
  return parseStandaloneAmountRow(rawRow) !== null;
}

function isRelativeOrDateTimeRow(text: string): boolean {
  const cleaned = text.trim();
  if (!cleaned) return false;
  if (
    /^(?:今天|今日|昨天|昨日|前天|星期[一二三四五六日天]|周[一二三四五六日天])\s*\d{1,2}[:：]\d{2}(?:[:：]\d{2})?$/.test(
      cleaned
    )
  ) {
    return true;
  }
  if (
    /^(?:20\d{2}[年\-/.])?\d{1,2}[月\-/.]\d{1,2}日?(?:\s+\d{1,2}[:：]\d{2}(?:[:：]\d{2})?)?$/.test(
      cleaned
    )
  ) {
    return true;
  }
  return false;
}

function isNonMerchantCandidate(text: string): boolean {
  const cleaned = text.trim();
  if (!cleaned) return true;
  if (NOISE_HEADER_PATTERNS.some((p) => p.test(cleaned))) return true;
  if (isRelativeOrDateTimeRow(cleaned)) return true;
  if (isStandaloneAmountRow(cleaned)) return true;
  if (startsWithKnownFieldLabel(cleaned)) return true;
  if (
    /支付成功|交易成功|付款成功|自动扣款成功|扣款成功|收款成功|转账成功|退款成功|已存入|已收钱|当前状态|查看详情|账单详情|服务消息|支付消息/.test(
      cleaned
    )
  ) {
    return true;
  }
  if (/^使用.+支付$/.test(cleaned)) return true;
  return false;
}

/**
 * 识别支付宝「支付消息」/ 微信「支付通知」等多笔卡片列表截图，
 * 按多个独立主金额行将视觉行列表切分为多张独立交易卡片。
 */
function splitRowsIntoCards(rows: string[]): string[][] {
  const heroIndices: number[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    if (isStandaloneAmountRow(rows[i]!)) {
      // 跳过连续紧邻的金额行（同一笔单据可能同时出现原价与实付）
      if (heroIndices.length === 0 || i - heroIndices[heroIndices.length - 1]! >= 3) {
        heroIndices.push(i);
      }
    }
  }

  if (heroIndices.length <= 1) {
    return [rows];
  }

  const cardStarts: number[] = [0];
  for (let j = 1; j < heroIndices.length; j += 1) {
    const prevHero = heroIndices[j - 1]!;
    const curHero = heroIndices[j]!;
    let start = curHero;
    let foundMerchantLine = false;

    // 从当前主金额行向上回溯，吸收本卡片的状态行、时间行与 1 行商户标题行
    for (let k = curHero - 1; k > prevHero; k -= 1) {
      const row = rows[k]!.trim();
      if (!row) continue;

      // 碰到上一张卡片的尾部详情字段立即停止
      if (
        startsWithKnownFieldLabel(row) ||
        /查看详情|账单详情|支付奖励|服务推荐|立减|红包|去查看/.test(row)
      ) {
        break;
      }

      if (foundMerchantLine) {
        // 已经吸收到本卡片商户名，再往上属于上一张卡片的残留内容
        break;
      }

      start = k;
      if (!isNonMerchantCandidate(row)) {
        foundMerchantLine = true;
      }
    }

    cardStarts.push(start);
  }

  const cards: string[][] = [];
  for (let j = 0; j < cardStarts.length; j += 1) {
    const begin = cardStarts[j]!;
    const end = j + 1 < cardStarts.length ? cardStarts[j + 1]! : rows.length;
    const slice = rows.slice(begin, end);
    if (slice.length > 0) {
      cards.push(slice);
    }
  }

  return cards.length > 0 ? cards : [rows];
}

function parseRowsToSingleDraft(
  rows: string[],
  rawLines: OcrTextLine[],
  snapshot: LedgerSnapshot,
  nowTs: number,
  options: {
    imageUri?: string;
    engine?: ParsedReceiptDraft['engine'];
    fallbackPlatform?: DetectedReceiptPlatform;
    indexSuffix?: number;
  }
): ParsedReceiptDraft {
  const joinedText = rows.join('\n');
  const localPlatform = detectPlatform(joinedText);
  const platform =
    localPlatform !== 'unknown' ? localPlatform : options.fallbackPlatform ?? 'unknown';

  const { amountCents, feeCents, direction, heroRowIndex } = extractAmountAndDirection(
    rows,
    rawLines,
    joinedText
  );

  const occurredAt = extractOccurredAt(rows, joinedText, nowTs);

  // 提取商户与商品说明（在主金额行上方最多回溯 5 行，跳过“付款成功”“昨天 21:31”“使用xxx支付”等非商户行）
  let heroTitle = '';
  if (heroRowIndex > 0) {
    for (let k = heroRowIndex - 1; k >= Math.max(0, heroRowIndex - 5); k -= 1) {
      const candidate = rows[k]!.trim();
      if (candidate && candidate.length <= 36 && !isNonMerchantCandidate(candidate)) {
        heroTitle = candidate;
        break;
      }
    }
  }

  const labeledMerchant = sanitizeOcrText(findValueByLabels(rows, MERCHANT_LABELS) ?? '');
  const labeledGoods = sanitizeOcrText(findValueByLabels(rows, GOODS_LABELS) ?? '');
  const alipayBillCat = sanitizeOcrText(findValueByLabels(rows, ['账单分类']) ?? '');

  const rawMerchant = sanitizeOcrText(heroTitle) || labeledMerchant;
  const detectedMerchant = matchSavedMerchant(rawMerchant, snapshot.merchants);

  const noteParts: string[] = [];
  if (detectedMerchant) noteParts.push(detectedMerchant);
  if (labeledGoods && labeledGoods !== detectedMerchant && !detectedMerchant.includes(labeledGoods)) {
    noteParts.push(labeledGoods);
  }
  const note = sanitizeOcrText(noteParts.join(' - ')).slice(0, 80);

  // 匹配主账户与转入账户
  const activeAccounts = snapshot.accounts.filter((a) => !a.isArchived);
  const fallbackAccId =
    (snapshot.lastUsedAccountId &&
    activeAccounts.some((a) => a.id === snapshot.lastUsedAccountId)
      ? snapshot.lastUsedAccountId
      : activeAccounts[0]?.id) ?? '';

  const sourceAccHint = extractAccountSourceHint(rows);
  const targetAccHint = findValueByLabels(rows, ACCOUNT_TARGET_LABELS) ?? '';

  // 收入优先匹配“收款账户/到账账户”，支出/转账优先匹配“支付方式/付款账户”；避免拿整段正文（含商户名）误匹配账户
  const primaryAccHint =
    direction === 'income' ? targetAccHint || sourceAccHint : sourceAccHint;

  let accountId = matchBestAccount(
    primaryAccHint,
    platform,
    snapshot.accounts,
    fallbackAccId
  );

  let toAccountId: string | null = null;
  if (direction === 'transfer') {
    if (/零钱提现|提现到/.test(joinedText)) {
      // 微信零钱提现：转出为微信零钱，转入为目标银行卡
      const wx = activeAccounts.find((a) => a.id === 'acc_wechat' || /微信|零钱/.test(a.name));
      if (wx) accountId = wx.id;
      toAccountId = matchBestAccount(
        targetAccHint || '储蓄卡',
        'bank',
        snapshot.accounts,
        activeAccounts.find((a) => a.id !== accountId)?.id ?? accountId
      );
    } else if (/信用卡还款|自动还款/.test(joinedText)) {
      toAccountId = matchBestAccount(
        targetAccHint || '信用卡',
        'bank',
        snapshot.accounts,
        activeAccounts.find((a) => a.subType === 'credit_card')?.id ?? fallbackAccId
      );
      if (toAccountId === accountId) {
        const debit = activeAccounts.find((a) => a.id !== toAccountId && a.kind === 'asset');
        if (debit) accountId = debit.id;
      }
    } else {
      const candidateTo = matchBestAccount(
        targetAccHint,
        platform,
        snapshot.accounts,
        activeAccounts.find((a) => a.id !== accountId)?.id ?? accountId
      );
      toAccountId =
        candidateTo !== accountId
          ? candidateTo
          : activeAccounts.find((a) => a.id !== accountId)?.id ?? accountId;
    }
  }

  const categoryId =
    direction === 'transfer'
      ? null
      : resolveCategoryByRules(
          `${detectedMerchant} ${labeledMerchant} ${labeledGoods} ${alipayBillCat}`,
          detectedMerchant,
          direction,
          snapshot.categories,
          snapshot.merchantCategoryMap ?? {}
        );

  const confidence: ParsedReceiptDraft['confidence'] =
    amountCents > 0 && (detectedMerchant.length > 0 || direction === 'transfer')
      ? 'high'
      : amountCents > 0
        ? 'medium'
        : 'low';

  const suffix = options.indexSuffix !== undefined ? `_${options.indexSuffix}` : '';
  return {
    id: `ocr_${nowTs}${suffix}_${Math.random().toString(36).slice(2, 8)}`,
    imageUri: options.imageUri,
    platform,
    engine: options.engine ?? 'text_rule',
    type: direction,
    amount: amountCents,
    feeAmount: direction === 'transfer' ? feeCents : 0,
    accountId,
    toAccountId,
    categoryId,
    occurredAt,
    // 识图结果不填充“商户”字段，识别到的商户统一写入备注（note）
    merchant: '',
    note,
    confidence,
    rawText: joinedText,
  };
}

/**
 * 多笔入口：将端侧 OCR 提取出的文字行解析为 1 条或多条账单草稿（自动兼容支付宝「支付消息」等多卡片列表截图）
 */
export function parseReceiptOcrToDrafts(
  input: {
    fullText: string;
    lines?: OcrTextLine[];
    imageUri?: string;
    engine?: ParsedReceiptDraft['engine'];
  },
  snapshot: LedgerSnapshot,
  nowTs: number = Date.now()
): ParsedReceiptDraft[] {
  const rows = mergeOcrLinesIntoRows(input.lines ?? [], input.fullText);
  const fullJoined = rows.join('\n');
  const overallPlatform = detectPlatform(fullJoined);
  const cards = splitRowsIntoCards(rows);

  if (cards.length === 1) {
    const single = parseRowsToSingleDraft(cards[0]!, input.lines ?? [], snapshot, nowTs, {
      imageUri: input.imageUri,
      engine: input.engine,
      fallbackPlatform: overallPlatform,
    });
    return [{ ...single, rawText: input.fullText || single.rawText }];
  }

  return cards.map((cardRows, idx) =>
    parseRowsToSingleDraft(cardRows, [], snapshot, nowTs, {
      imageUri: input.imageUri,
      engine: input.engine,
      fallbackPlatform: overallPlatform,
      indexSuffix: idx,
    })
  );
}

/**
 * 核心单笔入口：将端侧 OCR 提取出的文字行解析为单条账单草稿（向后兼容）
 */
export function parseReceiptOcrToDraft(
  input: {
    fullText: string;
    lines?: OcrTextLine[];
    imageUri?: string;
    engine?: ParsedReceiptDraft['engine'];
  },
  snapshot: LedgerSnapshot,
  nowTs: number = Date.now()
): ParsedReceiptDraft {
  const drafts = parseReceiptOcrToDrafts(input, snapshot, nowTs);
  return drafts[0]!;
}
