import assert from 'node:assert/strict';
import test from 'node:test';
import {
  attributeSnapshotChanges,
  claimLocalSnapshotForUser,
  getOtherCreatorName,
  getPersonalDefaultLedgerId,
  isOtherCreator,
  resolveAccountSwitchDecision,
} from '../src/engine/claimEngine';
import {
  createExpenseOrIncome,
  createInitialSnapshot,
  createRefund,
  createTransfer,
  queryFilteredTransactions,
  recalculateAccounts,
  saveTag,
  settleReimbursements,
  updateTransaction,
} from '../src/engine/ledgerEngine';
import { canEditLedger, getLedgerAccess, isSharedLedger } from '../src/engine/ledgerAccess';
import { saveLedgerBook, saveRecurringRule, upsertBudgetRule } from '../src/engine/v3Engine';
import {
  DEFAULT_LEDGER_ID,
  LedgerSnapshot,
  LOCAL_OWNER_ID,
  Transaction,
} from '../src/types/ledger';

const T0 = new Date(2026, 0, 10, 9, 0).getTime(); // 2026-01-10 09:00
const USER = 'user-aaaa-bbbb';
const USER2 = 'user-cccc-dddd';

function expenseInput(snap: LedgerSnapshot, cents: number, accountId?: string) {
  return {
    accountId: accountId ?? snap.accounts.find((a) => !a.isArchived)!.id,
    categoryId: snap.categories.find((c) => c.type === 'expense' && !c.isArchived && c.parentId === null)!.id,
    type: 'expense' as const,
    amount: cents,
    occurredAt: T0,
  };
}

test('getPersonalDefaultLedgerId：同一 userId 多设备认领得到完全相同的默认账本 ID', () => {
  assert.equal(getPersonalDefaultLedgerId(USER), `ledger_${USER}_default`);
  assert.equal(getPersonalDefaultLedgerId(USER), getPersonalDefaultLedgerId(USER));
  assert.notEqual(getPersonalDefaultLedgerId(USER), getPersonalDefaultLedgerId(USER2));
  assert.notEqual(getPersonalDefaultLedgerId(USER), DEFAULT_LEDGER_ID);
});

test('认领：ledger_default 确定性重映射，流水 / 预算 / 周期账 / activeLedgerId / tombstones 级联更新', () => {
  let snap = createExpenseOrIncome(createInitialSnapshot(T0), expenseInput(createInitialSnapshot(T0), 1250), T0);
  snap = upsertBudgetRule(snap, { primaryCategoryId: null, monthlyLimit: 100000 }, T0);
  snap = saveRecurringRule(
    snap,
    {
      name: '房租',
      type: 'expense',
      amount: 300000,
      accountId: snap.accounts[0].id,
      categoryId: snap.categories.find((c) => c.type === 'expense' && c.parentId === null)!.id,
      frequency: 'monthly',
      nextRunAt: T0 + 86_400_000,
    },
    T0
  );
  // 模拟历史遗留的 ledger_default tombstone（例如导入旧备份时产生）
  snap = { ...snap, tombstones: { ledgers: { [DEFAULT_LEDGER_ID]: T0 - 1000 } } };
  snap = { ...snap, ledgers: snap.ledgers!.map((l) => ({ ...l, updatedAt: T0 + 5000 })) };
  assert.equal(snap.activeLedgerId, DEFAULT_LEDGER_ID);

  const claimedId = getPersonalDefaultLedgerId(USER);
  const claimed = claimLocalSnapshotForUser(snap, USER, '小明');

  assert.equal(claimed.ledgers!.length, 1);
  assert.equal(claimed.ledgers![0].id, claimedId);
  assert.equal(claimed.activeLedgerId, claimedId);
  assert.equal(claimed.transactions[0].ledgerId, claimedId);
  assert.equal(claimed.budgets![0].ledgerId, claimedId);
  assert.equal(claimed.recurringRules![0].ledgerId, claimedId);
  assert.equal(claimed.tombstones?.ledgers?.[DEFAULT_LEDGER_ID], undefined);
  assert.equal(claimed.tombstones?.ledgers?.[claimedId], T0 - 1000);
  // 认领不修改 updatedAt，避免把旧离线数据误判为比云端更新
  assert.equal(claimed.ledgers![0].updatedAt, T0 + 5000);
  assert.equal(claimed.transactions[0].updatedAt, T0);

  // 幂等：重复认领、以及另一台设备用同一账号认领，结果一致
  const again = claimLocalSnapshotForUser(claimed, USER, '小明');
  assert.deepEqual(again, claimed);
  const otherDevice = claimLocalSnapshotForUser(snap, USER, '小明');
  assert.deepEqual(otherDevice, claimed);
});

test('认领：所有实体 ownerId 由 local 改为 userId，流水补 createdBy / createdByName / 展示快照', () => {
  const base = createInitialSnapshot(T0);
  assert.ok(base.accounts.every((a) => a.ownerId === LOCAL_OWNER_ID));
  assert.ok(base.categories.every((c) => c.ownerId === LOCAL_OWNER_ID));
  assert.ok(base.ledgers!.every((l) => l.ownerId === LOCAL_OWNER_ID));

  const wechat = base.accounts.find((a) => a.id === 'acc_wechat')!;
  const food = base.categories.find((c) => c.id === 'cat_food')!;
  const child = base.categories.find((c) => c.parentId === 'cat_food')!;
  let snap = createExpenseOrIncome(base, { ...expenseInput(base, 8800, wechat.id), categoryId: child.id }, T0);
  const debit = base.accounts.find((a) => a.id === 'acc_debit')!;
  snap = createTransfer(snap, { amount: 5000, fromAccountId: wechat.id, toAccountId: debit.id, occurredAt: T0 }, T0);
  const expense = snap.transactions.find((t) => t.type === 'expense')!;
  // 一笔尚未认领的离线流水：ownerId / createdBy 为 local，且没有展示快照
  const legacyLocal: Transaction = {
    ...expense,
    id: 'legacy-local',
    ownerId: LOCAL_OWNER_ID,
    createdBy: LOCAL_OWNER_ID,
    createdByName: '',
    accountLabel: '',
    categoryLabel: '',
  };
  // 伴侣的流水（已归属他人）不应被认领
  const partnerTx: Transaction = {
    ...expense,
    id: 'partner-tx',
    ownerId: 'partner-id',
    createdBy: 'partner-id',
    createdByName: '伴侣',
    accountLabel: '伴侣的微信',
  };
  snap = { ...snap, transactions: [legacyLocal, partnerTx, ...snap.transactions] };

  const claimed = claimLocalSnapshotForUser(snap, USER, '小明');

  for (const list of [claimed.accounts, claimed.categories, claimed.tags, claimed.ledgers!]) {
    assert.ok(list.every((e) => e.ownerId === USER), '所有本机实体归属人应为当前用户');
  }
  const legacy = claimed.transactions.find((t) => t.id === 'legacy-local')!;
  assert.equal(legacy.ownerId, USER);
  assert.equal(legacy.createdBy, USER);
  assert.equal(legacy.createdByName, '小明');
  assert.equal(legacy.accountLabel, '微信零钱');
  assert.equal(legacy.categoryLabel, `${food.name} · ${child.name}`);

  const ownExpense = claimed.transactions.find(
    (t) => t.type === 'expense' && t.id !== 'legacy-local' && t.id !== 'partner-tx'
  )!;
  assert.equal(ownExpense.ownerId, USER);
  assert.equal(ownExpense.createdBy, USER);
  assert.equal(ownExpense.createdByName, '小明');
  assert.equal(ownExpense.accountLabel, '微信零钱');
  assert.equal(ownExpense.categoryLabel, `${food.name} · ${child.name}`);

  const transfer = claimed.transactions.find((t) => t.type === 'transfer')!;
  assert.equal(transfer.toAccountLabel, '储蓄卡');

  const keptPartner = claimed.transactions.find((t) => t.id === 'partner-tx')!;
  assert.equal(keptPartner.ownerId, 'partner-id');
  assert.equal(keptPartner.createdBy, 'partner-id');
  assert.equal(keptPartner.createdByName, '伴侣');
  assert.equal(keptPartner.accountLabel, '伴侣的微信');
  assert.equal(claimed.ledgers![0].myRole, 'owner');
});

test('余额隔离：共享账本混入他人流水时，recalculateAccounts 只变动本人账户余额', () => {
  const base = createInitialSnapshot(T0);
  let mine = createExpenseOrIncome(base, expenseInput(base, 20000), T0); // 本人：招行卡（这里用 acc_wechat）花 200
  mine = claimLocalSnapshotForUser(mine, USER, '我');
  const wechat = mine.accounts.find((a) => a.id === 'acc_wechat')!;
  assert.equal(wechat.ownerId, USER);
  const balanceAfterOwn = wechat.currentBalance;
  assert.equal(balanceAfterOwn, -20000);

  // 伴侣用 TA 自己的「微信零钱」（seed id 同为 acc_wechat）在家庭账本花 100，收款到 TA 的 acc_alipay 50
  const partnerTx: Transaction = {
    ...mine.transactions[0],
    id: 'partner-expense',
    ownerId: 'partner-id',
    createdBy: 'partner-id',
    accountId: 'acc_wechat',
    amount: 10000,
  };
  const partnerIncome: Transaction = {
    ...partnerTx,
    id: 'partner-income',
    type: 'income',
    accountId: 'acc_alipay',
    amount: 5000,
  };
  const shared = {
    ...mine,
    transactions: [...mine.transactions, partnerTx, partnerIncome],
  };

  const recalculated = recalculateAccounts(shared.accounts, shared.transactions);
  assert.equal(recalculated.find((a) => a.id === 'acc_wechat')!.currentBalance, balanceAfterOwn);
  assert.equal(recalculated.find((a) => a.id === 'acc_alipay')!.currentBalance, 0);

  // 本人再用微信花 30，正常扣减
  const own = createExpenseOrIncome(shared, expenseInput(shared, 3000, 'acc_wechat'), T0 + 1000);
  assert.equal(own.accounts.find((a) => a.id === 'acc_wechat')!.currentBalance, balanceAfterOwn - 3000);

  // 未认领的本机账户 + 已归属他人的流水：同样隔离
  const unclaimed = createInitialSnapshot(T0);
  const partnerOnUnclaimed: Transaction = {
    ...unclaimed.transactions[0],
    id: 'p2',
    type: 'expense',
    accountId: 'acc_cash',
    amount: 999,
    ownerId: 'partner-id',
  } as Transaction;
  const r = recalculateAccounts(unclaimed.accounts, [partnerOnUnclaimed]);
  assert.equal(r.find((a) => a.id === 'acc_cash')!.currentBalance, 0);

  // 按账户筛选流水时同样排除他人使用同名默认账户记的账
  const visible = queryFilteredTransactions(shared, { accountId: 'acc_wechat' });
  assert.deepEqual(
    visible.map((t) => t.id),
    shared.transactions.filter((t) => t.accountId === 'acc_wechat' && t.ownerId === USER).map((t) => t.id)
  );
  assert.ok(!visible.some((t) => t.id === 'partner-expense'));
});

test('创建流水自动填充 ownerId / createdBy / 账户与分类快照', () => {
  const offline = createInitialSnapshot(T0);
  let snap = createExpenseOrIncome(offline, expenseInput(offline, 100), T0);
  snap = createTransfer(snap, { amount: 200, fromAccountId: 'acc_wechat', toAccountId: 'acc_debit', occurredAt: T0 }, T0);
  const [transfer, expense] = [snap.transactions[0], snap.transactions[1]];
  assert.equal(expense.ownerId, LOCAL_OWNER_ID);
  assert.equal(expense.createdBy, LOCAL_OWNER_ID);
  assert.equal(expense.accountLabel, '微信零钱');
  // 一级分类快照为分类名本身
  const primaryCat = offline.categories.find((c) => c.id === expense.categoryId)!;
  assert.equal(expense.categoryLabel, primaryCat.name);
  assert.equal(transfer.toAccountLabel, '储蓄卡');

  // 登录后新建：归属人跟随账户 ownerId
  let claimed = claimLocalSnapshotForUser(snap, USER, '小明');
  claimed = createExpenseOrIncome(claimed, expenseInput(claimed, 300), T0 + 1000);
  const newTx = claimed.transactions[0];
  assert.equal(newTx.ownerId, USER);
  assert.equal(newTx.createdBy, USER);

  // 退款 / 报销核销同样带上归属
  const base = createExpenseOrIncome(claimed, { ...expenseInput(claimed, 5000), reimbursable: true }, T0 + 2000);
  const refunded = createRefund(base, { parentExpenseId: base.transactions[0].id, amount: 1000, refundAccountId: 'acc_cash', occurredAt: T0 + 3000 }, T0 + 3000);
  const refund = refunded.transactions[0];
  assert.equal(refund.type, 'refund');
  assert.equal(refund.ownerId, USER);
  assert.equal(refund.accountLabel, '现金钱包');
  const settled = settleReimbursements(refunded, { expenseIds: [base.transactions[0].id], actualReceivedAmount: 4000, receiveAccountId: 'acc_debit', occurredAt: T0 + 4000 }, T0 + 4000);
  const settle = settled.transactions.find((t) => t.type === 'reimbursement_settle')!;
  assert.equal(settle.ownerId, USER);
  assert.equal(settle.accountLabel, '储蓄卡');
  assert.equal(settled.reimbursementItems.length, 1);
  assert.equal(settled.reimbursementItems[0].ownerId, USER);
  assert.ok(settled.reimbursementItems[0].updatedAt);
});

test('attributeSnapshotChanges：新实体盖当前操作者，他人数据与已有归属不被改写', () => {
  let snap = claimLocalSnapshotForUser(createInitialSnapshot(T0), USER, '小明');
  const partnerTx: Transaction = {
    ...snap.transactions[0],
    id: 'partner',
    type: 'expense',
    accountId: 'acc_wechat',
    amount: 1,
    ownerId: 'partner-id',
    createdBy: 'partner-id',
    createdByName: '伴侣',
  };
  const withPartner = { ...snap, transactions: [partnerTx, ...snap.transactions] };
  // 模拟引擎在未登录态新建（ownerId = local）
  const created = createExpenseOrIncome(withPartner, expenseInput(withPartner, 100), T0 + 1000);
  const stamped = attributeSnapshotChanges(withPartner, created, { userId: USER, displayName: '小明' });
  const mine = stamped.transactions.find((t) => t.id !== 'partner')!;
  assert.equal(mine.ownerId, USER);
  assert.equal(mine.createdBy, USER);
  assert.equal(mine.createdByName, '小明');
  const partner = stamped.transactions.find((t) => t.id === 'partner')!;
  assert.equal(partner.ownerId, 'partner-id');
  assert.equal(partner.createdByName, '伴侣');

  const withTag = saveTag(stamped, { name: '新标签', color: '#123456' }, T0 + 2000);
  const tagged = attributeSnapshotChanges(stamped, withTag, { userId: USER, displayName: '小明' });
  assert.equal(tagged.tags.find((t) => t.name === '新标签')!.ownerId, USER);
  // 已存在的实体不会被重复改写（updatedAt 保持）
  assert.equal(tagged.tags.find((t) => t.id === 'tag_trip')!.updatedAt, stamped.tags.find((t) => t.id === 'tag_trip')!.updatedAt);

  // 离线（local）操作者不做任何改写
  const localSnap = attributeSnapshotChanges(null, createInitialSnapshot(T0), { userId: LOCAL_OWNER_ID, displayName: '' });
  assert.equal(localSnap.accounts[0].ownerId, LOCAL_OWNER_ID);
});

test('queryFilteredTransactions 支持按记账人 createdBy 筛选', () => {
  let snap = claimLocalSnapshotForUser(createInitialSnapshot(T0), USER, '小明');
  snap = createExpenseOrIncome(snap, expenseInput(snap, 100), T0);
  const partnerTx: Transaction = {
    ...snap.transactions[0],
    id: 'partner',
    ownerId: 'partner-id',
    createdBy: 'partner-id',
    amount: 200,
  };
  snap = { ...snap, transactions: [partnerTx, ...snap.transactions] };
  assert.equal(queryFilteredTransactions(snap).length, 2);
  assert.deepEqual(queryFilteredTransactions(snap, { createdBy: USER }).map((t) => t.id), [snap.transactions[1].id]);
  assert.deepEqual(queryFilteredTransactions(snap, { createdBy: 'partner-id' }).map((t) => t.id), ['partner']);
  assert.equal(queryFilteredTransactions(snap, { createdBy: null }).length, 2);
});

test('updateTransaction：他人记的流水不能更换账户，本人流水修改后刷新快照', () => {
  let snap = claimLocalSnapshotForUser(createInitialSnapshot(T0), USER, '小明');
  snap = createExpenseOrIncome(snap, expenseInput(snap, 100), T0);
  const partnerTx: Transaction = { ...snap.transactions[0], id: 'partner', ownerId: 'partner-id', createdBy: 'partner-id' };
  snap = { ...snap, transactions: [partnerTx, ...snap.transactions] };
  assert.throws(
    () => updateTransaction(snap, { id: 'partner', accountId: 'acc_debit', actorUserId: USER }),
    /不能更改他人记录账单的账户/
  );
  // 不改账户、仅改备注是允许的
  const edited = updateTransaction(snap, { id: 'partner', note: '修正备注', actorUserId: USER }, T0 + 1000);
  assert.equal(edited.transactions[0].note, '修正备注');

  const ownId = snap.transactions[1].id;
  const ownEdited = updateTransaction(snap, { id: ownId, accountId: 'acc_debit' }, T0 + 2000);
  assert.equal(ownEdited.transactions[1].accountLabel, '储蓄卡');
});

test('账本访问级别：拥有者 / 共同记账 / 只读 / 非成员', () => {
  let snap = claimLocalSnapshotForUser(createInitialSnapshot(T0), USER, '小明');
  const ownId = snap.activeLedgerId!;
  assert.equal(getLedgerAccess(snap, ownId, USER), 'owner');
  assert.equal(getLedgerAccess(snap, ownId, null), 'none');
  assert.equal(canEditLedger(getLedgerAccess(snap, ownId, USER)), true);

  const shared = saveLedgerBook(snap, { name: '家庭账本', icon: '🏠', color: '#111111' }, T0);
  const sharedId = shared.ledgers!.find((l) => l.name === '家庭账本')!.id;
  const joined: LedgerSnapshot = {
    ...shared,
    ledgers: shared.ledgers!.map((l) => (l.id === sharedId ? { ...l, ownerId: 'partner-id', isShared: true, myRole: 'editor' as const } : l)),
    ledgerMembers: [
      { ledgerId: sharedId, userId: 'partner-id', role: 'owner', displayName: '伴侣', joinedAt: T0 },
      { ledgerId: sharedId, userId: USER, role: 'editor', displayName: '小明', joinedAt: T0 + 1 },
    ],
  };
  assert.equal(getLedgerAccess(joined, sharedId, USER), 'editor');
  assert.equal(canEditLedger(getLedgerAccess(joined, sharedId, USER)), true);
  assert.equal(getLedgerAccess(joined, sharedId, 'partner-id'), 'owner');
  assert.equal(getLedgerAccess(joined, sharedId, 'stranger'), 'none');
  assert.equal(isSharedLedger(joined, sharedId), true);
  assert.equal(isSharedLedger(joined, ownId), false);

  const viewer: LedgerSnapshot = {
    ...joined,
    ledgerMembers: joined.ledgerMembers!.map((m) => (m.userId === USER ? { ...m, role: 'viewer' as const } : m)),
  };
  assert.equal(getLedgerAccess(viewer, sharedId, USER), 'viewer');
  assert.equal(canEditLedger(getLedgerAccess(viewer, sharedId, USER)), false);
});

test('resolveAccountSwitchDecision：同账号 / 首次登录直接认领，不同账号需确认', () => {
  assert.equal(resolveAccountSwitchDecision(null, USER), 'claim');
  assert.equal(resolveAccountSwitchDecision(undefined, USER), 'claim');
  assert.equal(resolveAccountSwitchDecision(USER, USER), 'claim');
  assert.equal(resolveAccountSwitchDecision(USER, USER2), 'confirm');
});

test('记账人展示：本机记录（createdBy = local）与本人不显示徽章、不进筛选；他人按昵称快照 → 成员缓存 → 兜底', () => {
  const members: NonNullable<LedgerSnapshot['ledgerMembers']> = [
    { ledgerId: DEFAULT_LEDGER_ID, userId: 'partner-id', role: 'editor', displayName: '伴侣', joinedAt: T0 },
  ];
  // 未登录：本机流水 createdBy 为 local，不能被当成「他人」
  assert.equal(isOtherCreator(LOCAL_OWNER_ID, null), false);
  assert.equal(isOtherCreator(undefined, null), false);
  assert.equal(getOtherCreatorName({ createdBy: LOCAL_OWNER_ID, createdByName: undefined }, undefined, null), null);
  assert.equal(getOtherCreatorName({ createdBy: undefined, createdByName: undefined }, members, null), null);
  // 本人：已登录取会话 id；退出登录后本地数据归上一位账号，同样算本人
  assert.equal(getOtherCreatorName({ createdBy: USER, createdByName: '我' }, undefined, USER), null);
  assert.equal(isOtherCreator(USER, USER), false);
  // 他人：昵称快照 > 成员缓存 > 兜底「成员」
  assert.equal(isOtherCreator('partner-id', USER), true);
  assert.equal(getOtherCreatorName({ createdBy: 'partner-id', createdByName: ' 小伴 ' }, undefined, USER), '小伴');
  assert.equal(getOtherCreatorName({ createdBy: 'partner-id', createdByName: undefined }, members, USER), '伴侣');
  assert.equal(getOtherCreatorName({ createdBy: 'someone-else', createdByName: '  ' }, members, USER), '成员');
});
