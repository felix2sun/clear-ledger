import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeMonthlySummary,
  createExpenseOrIncome,
  createInitialSnapshot,
  createRefund,
  createTransfer,
  settleReimbursements,
} from '../src/engine/ledgerEngine';
import { computePeriodReport, computeTagSpecialReport } from '../src/engine/reportEngine';

test('月度与年度报表总览、趋势桶、一二级分类汇总与首页收支口径 100% 闭合', () => {
  const nov20 = new Date(2026, 10, 20, 12, 0).getTime(); // 2026-11-20
  const dec05 = new Date(2026, 11, 5, 9, 30).getTime(); // 2026-12-05
  const dec15 = new Date(2026, 11, 15, 19, 0).getTime(); // 2026-12-15

  let snap = createInitialSnapshot(nov20);

  // 1. 11 月买衣服 500 元，12 月退货 200 元（回溯冲减 11 月为 300 元，12 月无负分类）
  snap = createExpenseOrIncome(snap, {
    type: 'expense',
    amount: 50000,
    accountId: 'acc_alipay',
    categoryId: 'cat_shop_clothes',
    occurredAt: nov20,
    note: '羽绒服',
  });
  const clothesTxId = snap.transactions[0]!.id;

  snap = createRefund(snap, {
    parentExpenseId: clothesTxId,
    amount: 20000,
    refundAccountId: 'acc_alipay',
    occurredAt: dec05,
  });

  // 2. 12 月餐饮三笔：直接记一级「餐饮」40 元 + 二级「外卖」35 元 + 二级「咖啡奶茶」25 元 = 共 100 元
  snap = createExpenseOrIncome(snap, {
    type: 'expense',
    amount: 4000,
    accountId: 'acc_wechat',
    categoryId: 'cat_food',
    occurredAt: dec05,
    note: '简餐',
  });
  snap = createExpenseOrIncome(snap, {
    type: 'expense',
    amount: 3500,
    accountId: 'acc_wechat',
    categoryId: 'cat_food_takeout',
    occurredAt: dec15,
    note: '晚餐外卖',
  });
  snap = createExpenseOrIncome(snap, {
    type: 'expense',
    amount: 2500,
    accountId: 'acc_wechat',
    categoryId: 'cat_food_drink',
    occurredAt: dec15,
    note: '拿铁',
  });

  // 3. 12 月微信提现 1000 元，手续费 1 元（本金不计支出，手续费 1 元计入金融其他·转账手续费）
  snap = createTransfer(snap, {
    amount: 100000,
    feeAmount: 100,
    fromAccountId: 'acc_wechat',
    toAccountId: 'acc_debit',
    occurredAt: dec15,
  });

  // 4. 12 月发工资 15000 元
  snap = createExpenseOrIncome(snap, {
    type: 'income',
    amount: 1_500_000,
    accountId: 'acc_debit',
    categoryId: 'cat_sal_base',
    occurredAt: dec15,
  });

  const homeDecSummary = computeMonthlySummary(snap, 2026, 12);
  const decReport = computePeriodReport(
    snap,
    { mode: 'month', year: 2026, month: 12 },
    new Date(2026, 11, 25).getTime()
  );

  // 校验总额与首页月度统计严格相等（100 元餐饮 + 1 元手续费 = 101 元 = 10100 分）
  assert.equal(decReport.totalExpense, homeDecSummary.totalExpense);
  assert.equal(decReport.totalExpense, 10100);
  assert.equal(decReport.totalIncome, 1_500_000);

  // 校验所有一级支出分类之和 === 月度总支出
  const catSum = decReport.expenseCategories.reduce((s, c) => s + c.amount, 0);
  assert.equal(catSum, decReport.totalExpense);

  // 校验所有日趋势桶之和 === 月度总支出
  const trendSum = decReport.trendBuckets.reduce((s, b) => s + b.expense, 0);
  assert.equal(trendSum, decReport.totalExpense);
  assert.equal(decReport.peakBucketLabel, '12月15日');
  assert.equal(decReport.peakBucketExpense, 3500 + 2500 + 100);

  // 校验「餐饮」一级分类下钻：包含「餐饮（未细分）40元」「外卖 35元」「咖啡奶茶 25元」
  const foodCat = decReport.expenseCategories.find((c) => c.primaryCategoryId === 'cat_food')!;
  assert.equal(foodCat.amount, 10000);
  assert.equal(foodCat.children.length, 3);
  assert.equal(foodCat.children[0]!.secondaryCategoryId, null); // 未细分 40 元排第一
  assert.equal(foodCat.children[0]!.amount, 4000);
  assert.equal(foodCat.children[1]!.secondaryCategoryId, 'cat_food_takeout');
  assert.equal(foodCat.children[1]!.amount, 3500);
  assert.equal(foodCat.children[2]!.secondaryCategoryId, 'cat_food_drink');
  assert.equal(foodCat.children[2]!.amount, 2500);

  // 校验年度报表：11 月回溯实付 300 元 + 12 月 101 元 = 401 元 (40100 分)
  const yearReport = computePeriodReport(snap, { mode: 'year', year: 2026 });
  assert.equal(yearReport.totalExpense, 30000 + 10100);
  assert.equal(yearReport.trendBuckets.length, 12);
  assert.equal(yearReport.trendBuckets[10]!.expense, 30000); // 11月
  assert.equal(yearReport.trendBuckets[11]!.expense, 10100); // 12月
});

test('标签专项统计：支持跨月累计（如 #旅行）以及 #出差 可报销垫付单独透视', () => {
  const dec30 = new Date(2026, 11, 30, 10, 0).getTime();
  const jan02 = new Date(2027, 0, 2, 18, 0).getTime();

  let snap = createInitialSnapshot(dec30);

  // 跨年旅行（#旅行）：12月买机票 1200 元 + 1月住酒店 800 元 + 1月吃海鲜 400 元
  snap = createExpenseOrIncome(snap, {
    type: 'expense',
    amount: 120000,
    accountId: 'acc_credit_card',
    categoryId: 'cat_trans_trip',
    occurredAt: dec30,
    tagIds: ['tag_travel'],
    note: '三亚往返机票',
  });
  snap = createExpenseOrIncome(snap, {
    type: 'expense',
    amount: 80000,
    accountId: 'acc_credit_card',
    categoryId: 'cat_fun_travel',
    occurredAt: jan02,
    tagIds: ['tag_travel'],
    note: '海景酒店',
  });
  snap = createExpenseOrIncome(snap, {
    type: 'expense',
    amount: 40000,
    accountId: 'acc_wechat',
    categoryId: 'cat_food_party',
    occurredAt: jan02,
    tagIds: ['tag_travel'],
    note: '海鲜大餐',
  });

  // 公司出差（#出差）：可报销机票垫付 1500 元 + 个人自费买咖啡 30 元
  snap = createExpenseOrIncome(snap, {
    type: 'expense',
    amount: 150000,
    accountId: 'acc_credit_card',
    categoryId: 'cat_trans_trip',
    occurredAt: dec30,
    reimbursable: true,
    tagIds: ['tag_trip'],
    note: '出差机票',
  });
  const reimbTxId = snap.transactions[0]!.id;

  snap = createExpenseOrIncome(snap, {
    type: 'expense',
    amount: 3000,
    accountId: 'acc_wechat',
    categoryId: 'cat_food_drink',
    occurredAt: dec30,
    tagIds: ['tag_trip'],
    note: '机场咖啡',
  });

  // 即使后续已报销核销，#出差 标签依然保留历史差旅垫付规模与自费规模
  snap = settleReimbursements(snap, {
    expenseIds: [reimbTxId],
    actualReceivedAmount: 150000,
    receiveAccountId: 'acc_debit',
    occurredAt: jan02,
  });

  // 1. 全量跨年标签统计
  const allTimeTags = computeTagSpecialReport(snap, null);
  const travelStat = allTimeTags.find((t) => t.tagId === 'tag_travel')!;
  assert.equal(travelStat.expenseAmount, 240000); // 1200 + 800 + 400 = 2400 元
  assert.equal(travelStat.totalCount, 3);
  assert.equal(travelStat.categoryBreakdown.length, 3); // 交通、娱乐、餐饮三类构成

  const tripStat = allTimeTags.find((t) => t.tagId === 'tag_trip')!;
  assert.equal(tripStat.expenseAmount, 3000); // 个人自费 30 元
  assert.equal(tripStat.reimbursableAmount, 150000); // 差旅垫付 1500 元
  assert.equal(tripStat.totalCount, 2);

  // 2. 仅看 2026年12月 周期内的 #旅行 标签
  const decOnlyTags = computeTagSpecialReport(snap, { mode: 'month', year: 2026, month: 12 });
  const decTravel = decOnlyTags.find((t) => t.tagId === 'tag_travel')!;
  assert.equal(decTravel.expenseAmount, 120000); // 仅含 12 月的机票 1200 元
});
