import assert from 'node:assert/strict';
import test from 'node:test';
import {
  commitCsvImportCandidates,
  exportTransactionsToCsv,
  parseCsvBillsForImport,
} from '../src/csv/csvService';
import {
  computeMonthlySummary,
  computeNetWorthSummary,
  createExpenseOrIncome,
  createInitialSnapshot,
  queryFilteredTransactions,
} from '../src/engine/ledgerEngine';
import { computePeriodReport } from '../src/engine/reportEngine';
import {
  computeMonthlyBudgetOverview,
  processDueRecurringRules,
  saveLedgerBook,
  saveRecurringRule,
  switchActiveLedger,
  upsertBudgetRule,
} from '../src/engine/v3Engine';
import { ALL_LEDGERS_VIEW_ID, DEFAULT_LEDGER_ID } from '../src/types/ledger';

test('多账本隔离与全局共享账户余额：日常账本与装修账本收支隔离，但共用同一储蓄卡余额', () => {
  const dec10 = new Date(2026, 11, 10, 10, 0).getTime();
  let snap = createInitialSnapshot(dec10);

  // 在默认「日常账本」用储蓄卡花 50 元买午餐
  snap = createExpenseOrIncome(snap, {
    type: 'expense',
    amount: 5000,
    accountId: 'acc_debit',
    categoryId: 'cat_food_meals',
    occurredAt: dec10,
    note: '日常午餐',
  });

  // 新建并自动切换到「装修账本」，用同一张储蓄卡花 3000 元买瓷砖
  snap = saveLedgerBook(snap, { name: '装修账本', icon: '🛠️', color: '#D97706' }, dec10);
  const renoLedgerId = snap.activeLedgerId!;
  assert.notEqual(renoLedgerId, DEFAULT_LEDGER_ID);

  snap = createExpenseOrIncome(snap, {
    type: 'expense',
    amount: 300000,
    accountId: 'acc_debit',
    categoryId: 'cat_house_prop',
    occurredAt: dec10,
    note: '客厅地砖',
  });

  // 1. 账户余额全局共享：储蓄卡共扣减 3050 元 (-305000 分)
  const debit = snap.accounts.find((a) => a.id === 'acc_debit')!;
  assert.equal(debit.currentBalance, -305000);
  assert.equal(computeNetWorthSummary(snap).netWorth, -305000);

  // 2. 按账本隔离统计：日常账本支出 50 元，装修账本支出 3000 元，全部账本汇总 3050 元
  assert.equal(computeMonthlySummary(snap, 2026, 12, DEFAULT_LEDGER_ID).totalExpense, 5000);
  assert.equal(computeMonthlySummary(snap, 2026, 12, renoLedgerId).totalExpense, 300000);
  assert.equal(computeMonthlySummary(snap, 2026, 12, ALL_LEDGERS_VIEW_ID).totalExpense, 305000);

  assert.equal(queryFilteredTransactions(snap, { ledgerId: DEFAULT_LEDGER_ID }).length, 1);
  assert.equal(queryFilteredTransactions(snap, { ledgerId: renoLedgerId }).length, 1);
  assert.equal(
    computePeriodReport(snap, { mode: 'month', year: 2026, month: 12 }, dec10, renoLedgerId)
      .totalExpense,
    300000
  );

  // 切回日常账本
  snap = switchActiveLedger(snap, DEFAULT_LEDGER_ID);
  assert.equal(snap.activeLedgerId, DEFAULT_LEDGER_ID);
});

test('月度总预算与一级分类预算：剩余额度、日均可用与 80% 预警 / 100% 超支状态判定', () => {
  const dec16 = new Date(2026, 11, 16, 12, 0).getTime(); // 12月共31天，含16日还剩 16 天
  let snap = createInitialSnapshot(dec16);

  // 设总预算 2000 元，餐饮一级分类预算 500 元
  snap = upsertBudgetRule(snap, { primaryCategoryId: null, monthlyLimit: 200000 }, dec16);
  snap = upsertBudgetRule(snap, { primaryCategoryId: 'cat_food', monthlyLimit: 50000 }, dec16);

  // 花了餐饮外卖 420 元（达餐饮预算 84% -> warning）+ 购物 1700 元（总支出 2120 元 > 2000 元 -> over）
  snap = createExpenseOrIncome(snap, {
    type: 'expense',
    amount: 42000,
    accountId: 'acc_wechat',
    categoryId: 'cat_food_takeout',
    occurredAt: dec16,
  });
  snap = createExpenseOrIncome(snap, {
    type: 'expense',
    amount: 170000,
    accountId: 'acc_alipay',
    categoryId: 'cat_shop_daily',
    occurredAt: dec16,
  });

  const overview = computeMonthlyBudgetOverview(snap, 2026, 12, DEFAULT_LEDGER_ID, dec16);
  assert.equal(overview.total.limit, 200000);
  assert.equal(overview.total.spent, 212000);
  assert.equal(overview.total.remaining, -12000);
  assert.equal(overview.total.status, 'over');
  assert.equal(overview.total.remainingDays, 16);

  const foodBudget = overview.categoryItems.find((c) => c.primaryCategoryId === 'cat_food')!;
  assert.equal(foodBudget.spent, 42000);
  assert.equal(foodBudget.status, 'warning'); // 84% >= 80%
});

test('周期自动记账：跨两月未打开 App 自动按期补齐 2 笔房租，且重复扫描幂等不重记', () => {
  const oct10 = new Date(2026, 9, 10, 9, 0).getTime(); // 2026-10-10
  const nov15 = new Date(2026, 10, 15, 12, 0).getTime(); // 2026-11-15（应触发 10-10 和 11-10 两期）

  let snap = createInitialSnapshot(oct10);
  snap = saveRecurringRule(
    snap,
    {
      name: '每月房租',
      type: 'expense',
      amount: 320000,
      accountId: 'acc_debit',
      categoryId: 'cat_house_rent',
      frequency: 'monthly',
      nextRunAt: oct10,
    },
    oct10
  );

  // 第一次在 11月15日 扫描到期规则：自动补齐 10月10日 和 11月10日 两笔房租
  const run1 = processDueRecurringRules(snap, nov15);
  assert.equal(run1.generatedCount, 2);
  assert.equal(run1.snapshot.transactions.length, 2);
  assert.equal(
    run1.snapshot.accounts.find((a) => a.id === 'acc_debit')!.currentBalance,
    -640000
  );

  // 下次执行时间已推进到 2026-12-10，同一天再次扫描 generatedCount 必须为 0
  const run2 = processDueRecurringRules(run1.snapshot, nov15);
  assert.equal(run2.generatedCount, 0);
  assert.equal(run2.snapshot.transactions.length, 2);
});

test('微信支付账单 CSV 导入（自动跳过说明头、关闭单、智能归类、重复导入防重）与 BOM CSV 导出', () => {
  const snap = createInitialSnapshot();

  const mockWechatCsv = `微信支付账单明细
微信昵称：[测试用户]
起始时间：[2026-12-01 00:00:00] 终止时间：[2026-12-26 23:59:59]
----------------------微信支付账单明细列表--------------------
交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注
2026-12-20 08:45:12,商户消费,瑞幸咖啡,生椰拿铁,支出,¥26.50,招商银行信用卡(8888),支付成功,420000202612200001,M001,/
2026-12-21 18:30:00,零钱提现,招商银行,零钱提现,/,¥500.00,零钱,提现已到账,420000202612210002,M002,服务费0元
2026-12-22 12:00:00,商户消费,某商城,未付款订单,支出,¥99.00,零钱,已全额退款,420000202612220003,M003,/
`;

  const preview1 = parseCsvBillsForImport(mockWechatCsv, snap);
  assert.equal(preview1.source, 'wechat');
  assert.equal(preview1.candidates.length, 2); // 第3条已全额退款被自动跳过
  assert.equal(preview1.ignoredStatusSkipped, 1);

  const coffee = preview1.candidates[0]!;
  assert.equal(coffee.type, 'expense');
  assert.equal(coffee.amount, 2650);
  assert.equal(coffee.categoryId, 'cat_food_drink');
  assert.equal(coffee.accountId, 'acc_credit_card');

  const withdraw = preview1.candidates[1]!;
  assert.equal(withdraw.type, 'transfer');
  assert.equal(withdraw.amount, 50000);

  // 执行入账后，再次导入同一份 CSV 应全部识别为重复并跳过
  const committed = commitCsvImportCandidates(snap, preview1.candidates);
  assert.equal(committed.importedCount, 2);

  const preview2 = parseCsvBillsForImport(mockWechatCsv, committed.snapshot);
  assert.equal(preview2.candidates.length, 0);
  assert.equal(preview2.duplicateSkipped, 2);

  // 校验导出带 UTF-8 BOM 头
  const exportedCsv = exportTransactionsToCsv(committed.snapshot);
  assert.ok(exportedCsv.startsWith('\uFEFF交易时间,账本,交易类型'));
  assert.ok(exportedCsv.includes('瑞幸咖啡'));
});
