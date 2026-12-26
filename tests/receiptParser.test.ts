import assert from 'node:assert/strict';
import test from 'node:test';
import { createInitialSnapshot } from '../src/engine/ledgerEngine';
import {
  matchSavedMerchant,
  parseReceiptOcrToDraft,
  sanitizeOcrText,
} from '../src/ocr/receiptParser';

test('微信支付账单详情截图解析：金额、瑞幸咖啡分类、招行信用卡账户、精确时分与坐标同行合并', () => {
  const snap = createInitialSnapshot(new Date(2026, 11, 25, 18, 0).getTime());

  // 模拟 Apple Vision / ML Kit 返回的左右分栏文本框坐标
  const draft = parseReceiptOcrToDraft(
    {
      engine: 'apple_vision',
      fullText: '',
      lines: [
        { text: '14:25', confidence: 0.99, top: 0.02, left: 0.08, width: 0.1, height: 0.015 }, // 状态栏时间应被过滤
        { text: '全部账单', confidence: 0.99, top: 0.07, left: 0.78, width: 0.15, height: 0.02 },
        { text: '瑞幸咖啡', confidence: 0.99, top: 0.21, left: 0.38, width: 0.24, height: 0.025 },
        { text: '−28.50', confidence: 0.99, top: 0.27, left: 0.34, width: 0.32, height: 0.045 },
        { text: '当前状态', confidence: 0.98, top: 0.40, left: 0.06, width: 0.18, height: 0.02 },
        { text: '支付成功', confidence: 0.99, top: 0.402, left: 0.32, width: 0.18, height: 0.02 },
        { text: '商品', confidence: 0.98, top: 0.45, left: 0.06, width: 0.12, height: 0.02 },
        { text: '生椰拿铁大杯', confidence: 0.99, top: 0.451, left: 0.32, width: 0.28, height: 0.02 },
        { text: '商户全称', confidence: 0.98, top: 0.50, left: 0.06, width: 0.18, height: 0.02 },
        { text: '瑞幸咖啡（深圳科技园店）', confidence: 0.99, top: 0.502, left: 0.32, width: 0.45, height: 0.02 },
        { text: '支付时间', confidence: 0.98, top: 0.55, left: 0.06, width: 0.18, height: 0.02 },
        { text: '2026年12月25日 09:18:32', confidence: 0.99, top: 0.551, left: 0.32, width: 0.48, height: 0.02 },
        { text: '支付方式', confidence: 0.98, top: 0.60, left: 0.06, width: 0.18, height: 0.02 },
        { text: '招商银行信用卡(8888)', confidence: 0.99, top: 0.601, left: 0.32, width: 0.42, height: 0.02 },
        { text: '交易单号', confidence: 0.98, top: 0.65, left: 0.06, width: 0.18, height: 0.02 },
        { text: '4200002389202612251234567890', confidence: 0.99, top: 0.651, left: 0.32, width: 0.55, height: 0.02 },
      ],
    },
    snap
  );

  assert.equal(draft.platform, 'wechat');
  assert.equal(draft.type, 'expense');
  assert.equal(draft.amount, 2850);
  assert.equal(draft.accountId, 'acc_credit_card');
  assert.equal(draft.categoryId, 'cat_food_drink'); // 餐饮 · 咖啡奶茶
  assert.equal(new Date(draft.occurredAt).getHours(), 9);
  assert.equal(new Date(draft.occurredAt).getMinutes(), 18);
  assert.ok(draft.note.includes('瑞幸咖啡'));
  assert.ok(draft.note.includes('生椰拿铁'));
});

test('支付宝账单截图解析：含优惠立减时准确取实付金额，匹配花呗与滴滴打车二级分类', () => {
  const snap = createInitialSnapshot();
  const text = `
账单详情
滴滴出行
-36.80
交易成功
订单金额 ¥41.80
支付宝立减优惠 -¥5.00
实付金额 ¥36.80
付款方式 花呗
商品说明 快车-行程费用
创建时间 2026-12-24 21:45:10
支付宝交易号 2026122422001456789
  `;

  const draft = parseReceiptOcrToDraft({ fullText: text }, snap);
  assert.equal(draft.platform, 'alipay');
  assert.equal(draft.type, 'expense');
  assert.equal(draft.amount, 3680);
  assert.equal(draft.accountId, 'acc_huabei');
  assert.equal(draft.categoryId, 'cat_trans_taxi');
  assert.equal(new Date(draft.occurredAt).getDate(), 24);
  assert.equal(new Date(draft.occurredAt).getHours(), 21);
  assert.equal(new Date(draft.occurredAt).getMinutes(), 45);
});

test('微信零钱提现截图解析：自动识别为转账（微信零钱 ➔ 储蓄卡）并提取服务费', () => {
  const snap = createInitialSnapshot();
  const text = `
零钱提现-到招商银行(6688)
1,000.00
当前状态 提现已到账
提现金额 ¥1,000.00
服务费 ¥1.00
申请时间 2026-12-20 16:05:00
提现到 招商银行储蓄卡(6688)
  `;

  const draft = parseReceiptOcrToDraft({ fullText: text }, snap);
  assert.equal(draft.type, 'transfer');
  assert.equal(draft.amount, 100000);
  assert.equal(draft.feeAmount, 100);
  assert.equal(draft.accountId, 'acc_wechat');
  assert.equal(draft.toAccountId, 'acc_debit');
});

test('银行代发工资动账通知截图解析与本地自学习商户记忆命中', () => {
  let snap = createInitialSnapshot();
  const salaryText = `
招商银行动账通知
交易金额 +18,500.00
交易时间 2026-12-15 10:30
付款方 某科技有限公司
摘要 代发工资
收款账号 储蓄卡(6688)
  `;
  const salaryDraft = parseReceiptOcrToDraft({ fullText: salaryText }, snap);
  assert.equal(salaryDraft.platform, 'bank');
  assert.equal(salaryDraft.type, 'income');
  assert.equal(salaryDraft.amount, 1_850_000);
  assert.equal(salaryDraft.accountId, 'acc_debit');
  assert.equal(salaryDraft.categoryId, 'cat_sal_base');

  // 验证本地自学习商户词典优先命中
  snap = {
    ...snap,
    merchantCategoryMap: {
      '楼下王记小馆': 'cat_food_meals',
    },
  };
  const customDraft = parseReceiptOcrToDraft(
    {
      fullText: `
楼下王记小馆
-22.00
支付成功
支付方式 微信零钱
支付时间 2026-12-25 12:15:00
      `,
    },
    snap
  );
  assert.equal(customDraft.categoryId, 'cat_food_meals');
});

test('无年份跨年截图回退到去年，且商户名含银行字样不误匹配银行卡账户', () => {
  const snap = createInitialSnapshot();
  // 模拟 2027 年 1 月 1 日扫描 2026 年 12 月 31 日的微信支付截图
  const nowJan1 = new Date(2027, 0, 1, 10, 0).getTime();
  const draft = parseReceiptOcrToDraft(
    {
      fullText: `
微信支付
招商银行大厦瑞幸咖啡
-19.90
支付成功
支付时间 12月31日 22:15
      `,
    },
    snap,
    nowJan1
  );

  assert.equal(draft.platform, 'wechat');
  assert.equal(new Date(draft.occurredAt).getFullYear(), 2026);
  assert.equal(new Date(draft.occurredAt).getMonth(), 11);
  assert.equal(new Date(draft.occurredAt).getDate(), 31);
  // 未标注支付方式时按微信平台兜底为微信零钱，不应因商户名含“银行”误匹配储蓄卡
  assert.equal(draft.accountId, 'acc_wechat');
});

test('识图占位词过滤：unknown、未知、无、/、null 等一律留空，不写入商户或备注', () => {
  assert.equal(sanitizeOcrText('unknown'), '');
  assert.equal(sanitizeOcrText('Unknown Merchant'), '');
  assert.equal(sanitizeOcrText('未知商户'), '');
  assert.equal(sanitizeOcrText('null'), '');
  assert.equal(sanitizeOcrText('N/A'), '');
  assert.equal(sanitizeOcrText('无'), '');
  assert.equal(sanitizeOcrText('/'), '');
  assert.equal(sanitizeOcrText('unknown - 生椰拿铁'), '生椰拿铁');
  assert.equal(sanitizeOcrText('unknown + unknown'), '');

  const snap = createInitialSnapshot();
  const draft = parseReceiptOcrToDraft(
    {
      fullText: `
unknown
-15.00
支付成功
商品 无
商户全称 未知商户
支付时间 2026-12-26 11:30
      `,
    },
    snap
  );
  assert.equal(draft.merchant, '');
  assert.equal(draft.note, '');
});

test('未识别到年月日时默认取当天的年月日（仅有时分或完全无时间）', () => {
  const snap = createInitialSnapshot();
  const todayTs = new Date(2026, 11, 26, 12, 5, 0).getTime();

  // 仅识别到时分，无年月日 -> 取今天 2026-12-26 + 09:40
  const timeOnlyDraft = parseReceiptOcrToDraft(
    {
      fullText: `
瑞幸咖啡
-18.00
支付成功
支付时间 09:40
      `,
    },
    snap,
    todayTs
  );
  const d1 = new Date(timeOnlyDraft.occurredAt);
  assert.equal(d1.getFullYear(), 2026);
  assert.equal(d1.getMonth(), 11);
  assert.equal(d1.getDate(), 26);
  assert.equal(d1.getHours(), 9);
  assert.equal(d1.getMinutes(), 40);

  // 完全没有时间 -> 默认取当前时间（当天年月日）
  const noTimeDraft = parseReceiptOcrToDraft(
    {
      fullText: `
星巴克
-32.00
支付成功
      `,
    },
    snap,
    todayTs
  );
  const d2 = new Date(noTimeDraft.occurredAt);
  assert.equal(d2.getFullYear(), 2026);
  assert.equal(d2.getMonth(), 11);
  assert.equal(d2.getDate(), 26);
});

test('多张银行卡按 4 位尾号精确匹配，且商户自动向常用商户列表归一', () => {
  const base = createInitialSnapshot();
  const now = Date.now();
  const snap = {
    ...base,
    accounts: [
      ...base.accounts,
      {
        id: 'acc_cmb_6688',
        name: '招行6688',
        kind: 'asset' as const,
        subType: 'debit_card',
        initialBalance: 0,
        currentBalance: 0,
        currency: 'CNY',
        icon: '🏦',
        color: '#2563EB',
        includeInNetWorth: true,
        isArchived: false,
        sortOrder: 99,
        createdAt: now,
        updatedAt: now,
      },
    ],
    merchants: [
      {
        id: 'm_luckin',
        name: '瑞幸咖啡',
        isArchived: false,
        createdAt: now,
        updatedAt: now,
      },
    ],
  };

  assert.equal(matchSavedMerchant('瑞幸咖啡科技园店', snap.merchants), '瑞幸咖啡');

  const draft = parseReceiptOcrToDraft(
    {
      fullText: `
支付宝
瑞幸咖啡科技园店
-21.50
交易成功
付款方式 招商银行储蓄卡(6688)
创建时间 2026-12-26 10:15
      `,
    },
    snap
  );

  assert.equal(draft.accountId, 'acc_cmb_6688');
  assert.equal(draft.merchant, '瑞幸咖啡');
});
