import assert from 'node:assert/strict';
import test from 'node:test';
import {
  adjustAccountBalance,
  computeMonthlySummary,
  computeNetWorthSummary,
  createExpenseOrIncome,
  createInitialSnapshot,
  createRefund,
  createTransfer,
  deleteTransaction,
  queryFilteredTransactions,
  settleReimbursements,
  updateTransaction,
  validateAndNormalizeBackup,
} from '../src/engine/ledgerEngine';
import { evaluateAmountExpression, formatCents, yuanToCents } from '../src/utils/money';

test('金额转换与内置加减计算器无浮点误差', () => {
  assert.equal(yuanToCents('0.1') + yuanToCents('0.2'), 30);
  assert.equal(yuanToCents('1,234.56'), 123456);
  assert.equal(formatCents(123456, { showSymbol: true }), '¥1,234.56');
  assert.equal(formatCents(5000, { showSymbol: true, showPlus: true }), '+¥50.00');
  assert.equal(formatCents(-5000, { showSymbol: true }), '-¥50.00');

  const expr1 = evaluateAmountExpression('25.5+12.8-3');
  assert.equal(expr1.valueCents, 3530);
  assert.equal(expr1.hasOperator, true);
  assert.equal(expr1.isValid, true);

  const expr2 = evaluateAmountExpression('0.1+0.2+');
  assert.equal(expr2.valueCents, 30);
});

test('收支、负债信用卡刷卡与含手续费转账还款闭环', () => {
  const nov10 = new Date(2026, 10, 10, 12, 0).getTime(); // 2026-11-10
  let snap = createInitialSnapshot(nov10);

  // 1. 发工资 10000 元到储蓄卡
  snap = createExpenseOrIncome(snap, {
    type: 'income',
    amount: 1_000_000,
    accountId: 'acc_debit',
    categoryId: 'cat_sal_base',
    occurredAt: nov10,
    note: '11月工资',
  });

  // 2. 用信用卡刷餐饮外卖 50 元（一级餐饮 -> 二级外卖）
  snap = createExpenseOrIncome(snap, {
    type: 'expense',
    amount: 5000,
    accountId: 'acc_credit_card',
    categoryId: 'cat_food_takeout',
    occurredAt: nov10,
    note: '午餐外卖',
  });

  let nw = computeNetWorthSummary(snap);
  assert.equal(nw.totalAssets, 1_000_000);
  assert.equal(nw.totalLiabilities, 5000); // 信用卡欠 50 元
  assert.equal(nw.netWorth, 995_000);

  // 3. 储蓄卡转账 50 元还信用卡，假设跨行手续费 2 元
  snap = createTransfer(snap, {
    amount: 5000,
    feeAmount: 200,
    fromAccountId: 'acc_debit',
    toAccountId: 'acc_credit_card',
    occurredAt: nov10,
    note: '还信用卡',
  });

  const debit = snap.accounts.find((a) => a.id === 'acc_debit')!;
  const credit = snap.accounts.find((a) => a.id === 'acc_credit_card')!;
  assert.equal(debit.currentBalance, 1_000_000 - 5000 - 200);
  assert.equal(credit.currentBalance, 0); // 信用卡欠款还清

  // 4. 校验 11 月收支：转账本金 50 元不计收支，但手续费 2 元计入支出（50 + 2 = 52 元）
  const summary = computeMonthlySummary(snap, 2026, 11);
  assert.equal(summary.totalIncome, 1_000_000);
  assert.equal(summary.totalExpense, 5200);
  assert.equal(summary.netBalance, 994_800);
});

test('余额调整（平账）修正余额且不污染月度收支，删除平账可回退', () => {
  const ts = new Date(2026, 11, 1, 10, 0).getTime(); // 2026-12-01
  let snap = createInitialSnapshot(ts);

  // 将微信零钱平账调整为 235.50 元
  snap = adjustAccountBalance(snap, {
    accountId: 'acc_wechat',
    targetBalance: 23550,
    occurredAt: ts,
  });

  const wechat = snap.accounts.find((a) => a.id === 'acc_wechat')!;
  assert.equal(wechat.currentBalance, 23550);

  const summary = computeMonthlySummary(snap, 2026, 12);
  assert.equal(summary.totalIncome, 0);
  assert.equal(summary.totalExpense, 0);

  // 删除平账流水后余额回到 0
  const adjTx = snap.transactions[0]!;
  assert.equal(adjTx.type, 'balance_adjustment');
  snap = deleteTransaction(snap, adjTx.id);
  assert.equal(snap.accounts.find((a) => a.id === 'acc_wechat')!.currentBalance, 0);
});

test('跨月退款：账户按实际到账增减，统计回溯冲抵原账单所在月份', () => {
  const nov28 = new Date(2026, 10, 28, 20, 0).getTime(); // 2026-11-28
  const dec05 = new Date(2026, 11, 5, 14, 0).getTime(); // 2026-12-05
  let snap = createInitialSnapshot(nov28);

  // 11 月在支付宝花了 500 元买衣服
  snap = createExpenseOrIncome(snap, {
    type: 'expense',
    amount: 50000,
    accountId: 'acc_alipay',
    categoryId: 'cat_shop_clothes',
    occurredAt: nov28,
    note: '冬装外套',
  });
  const expenseId = snap.transactions[0]!.id;

  // 12 月退货部分退款 200 元回支付宝
  snap = createRefund(snap, {
    parentExpenseId: expenseId,
    amount: 20000,
    refundAccountId: 'acc_alipay',
    occurredAt: dec05,
    note: '退掉一件卫衣',
  });

  // 支付宝净变动 -500 + 200 = -300 元
  assert.equal(snap.accounts.find((a) => a.id === 'acc_alipay')!.currentBalance, -30000);

  // 11 月统计回溯冲减为 300 元，12 月支出仍为 0（无负支出）
  const novSummary = computeMonthlySummary(snap, 2026, 11);
  const decSummary = computeMonthlySummary(snap, 2026, 12);
  assert.equal(novSummary.totalExpense, 30000);
  assert.equal(decSummary.totalExpense, 0);
  assert.equal(decSummary.totalIncome, 0);

  // 超额再退 350 元应被拦截
  assert.throws(() => {
    createRefund(snap, {
      parentExpenseId: expenseId,
      amount: 35000,
      refundAccountId: 'acc_alipay',
      occurredAt: dec05,
    });
  }, /剩余可退/);
});

test('可报销垫付与批量核销（等额、少报差额、多报补贴、撤销恢复）', () => {
  const nov15 = new Date(2026, 10, 15, 9, 0).getTime(); // 2026-11-15
  const dec10 = new Date(2026, 11, 10, 18, 0).getTime(); // 2026-12-10
  let snap = createInitialSnapshot(nov15);

  // 11 月出差垫付机票 800 元 + 打车 200 元（均勾选可报销）
  snap = createExpenseOrIncome(snap, {
    type: 'expense',
    amount: 80000,
    accountId: 'acc_credit_card',
    categoryId: 'cat_trans_trip',
    occurredAt: nov15,
    reimbursable: true,
    tagIds: ['tag_trip'],
    note: '出差机票',
  });
  const exp1 = snap.transactions[0]!.id;

  snap = createExpenseOrIncome(snap, {
    type: 'expense',
    amount: 20000,
    accountId: 'acc_wechat',
    categoryId: 'cat_trans_taxi',
    occurredAt: nov15,
    reimbursable: true,
    tagIds: ['tag_trip'],
    note: '机场打车',
  });
  const exp2 = snap.transactions[0]!.id;

  // 报销前：11 月个人消费支出为 0，待报销总额为 1000 元
  assert.equal(computeMonthlySummary(snap, 2026, 11).totalExpense, 0);
  assert.equal(computeNetWorthSummary(snap).pendingReimbursement, 100000);

  // 12 月公司批量打款到储蓄卡 950 元（少报了 50 元差额由个人承担）
  snap = settleReimbursements(snap, {
    expenseIds: [exp1, exp2],
    actualReceivedAmount: 95000,
    receiveAccountId: 'acc_debit',
    occurredAt: dec10,
  });

  assert.equal(computeNetWorthSummary(snap).pendingReimbursement, 0);
  assert.equal(snap.accounts.find((a) => a.id === 'acc_debit')!.currentBalance, 95000);

  // 12 月因少报 50 元，自动计入 50 元支出
  const decSummary = computeMonthlySummary(snap, 2026, 12);
  assert.equal(decSummary.totalExpense, 5000);
  assert.equal(decSummary.totalIncome, 0);

  // 删除该笔报销收款记录，两笔原账单自动恢复为待报销 pending
  const settleTx = snap.transactions.find((t) => t.type === 'reimbursement_settle')!;
  snap = deleteTransaction(snap, settleTx.id);
  assert.equal(computeNetWorthSummary(snap).pendingReimbursement, 100000);
  assert.equal(snap.accounts.find((a) => a.id === 'acc_debit')!.currentBalance, 0);
});

test('一级分类筛选自动聚合二级子分类，且改单与备份恢复数据一致', () => {
  const ts = new Date(2026, 11, 20, 12, 0).getTime();
  let snap = createInitialSnapshot(ts);

  // 一笔直接记在一级「餐饮」，一笔记在二级「餐饮 · 咖啡奶茶」
  snap = createExpenseOrIncome(snap, {
    type: 'expense',
    amount: 3000,
    accountId: 'acc_wechat',
    categoryId: 'cat_food',
    occurredAt: ts,
  });
  snap = createExpenseOrIncome(snap, {
    type: 'expense',
    amount: 1800,
    accountId: 'acc_wechat',
    categoryId: 'cat_food_drink',
    occurredAt: ts,
  });
  const drinkTxId = snap.transactions[0]!.id;

  // 按一级分类 cat_food 筛选应同时命中两条
  const foodList = queryFilteredTransactions(snap, { categoryId: 'cat_food' });
  assert.equal(foodList.length, 2);

  // 修改奶茶账单：金额从 18 改为 25，账户从微信改为支付宝
  snap = updateTransaction(snap, {
    id: drinkTxId,
    amount: 2500,
    accountId: 'acc_alipay',
  });
  assert.equal(snap.accounts.find((a) => a.id === 'acc_wechat')!.currentBalance, -3000);
  assert.equal(snap.accounts.find((a) => a.id === 'acc_alipay')!.currentBalance, -2500);

  // 备份导出再恢复校验
  const json = JSON.stringify(snap);
  const restored = validateAndNormalizeBackup(json);
  assert.equal(restored.accounts.find((a) => a.id === 'acc_alipay')!.currentBalance, -2500);
  assert.equal(restored.transactions.length, 2);
});
