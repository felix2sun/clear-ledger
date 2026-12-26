import assert from 'node:assert/strict';
import test from 'node:test';
import {
  archiveOrDeleteCategory,
  createExpenseOrIncome,
  createInitialSnapshot,
  deleteMerchant,
  deleteOrArchiveAccount,
  deleteTag,
  deleteTransaction,
  saveMerchant,
  saveTag,
  settleReimbursements,
  updateTransaction,
} from '../src/engine/ledgerEngine';
import {
  extractSyncPayload,
  mergeSnapshots,
  tombstoneReplacedEntities,
} from '../src/engine/syncEngine';
import {
  deleteOrArchiveLedgerBook,
  deleteRecurringRule,
  saveLedgerBook,
  saveRecurringRule,
} from '../src/engine/v3Engine';
import {
  createSupabaseClient,
  isSessionExpiring,
  resolveSupabaseConfig,
  SupabaseSyncError,
} from '../src/sync/supabaseSync';
import { LedgerSnapshot } from '../src/types/ledger';

const T0 = new Date(2026, 0, 10, 9, 0).getTime(); // 2026-01-10 09:00
const LATER = T0 + 60_000;

function spend(snap: LedgerSnapshot, cents: number, at = T0) {
  const account = snap.accounts.find((a) => !a.isArchived)!;
  const category = snap.categories.find((c) => c.type === 'expense' && !c.isArchived && c.parentId === null)!;
  return createExpenseOrIncome(snap, {
    accountId: account.id,
    categoryId: category.id,
    type: 'expense',
    amount: cents,
    occurredAt: at,
  }, at);
}

test('extractSyncPayload 剥离设备本地字段，其余业务数据完整保留', () => {
  const snap = spend(createInitialSnapshot(T0), 1250);
  const payload = extractSyncPayload(snap);
  assert.ok(!('cloudOcrConfig' in payload));
  assert.ok(!('activeLedgerId' in payload));
  assert.ok(!('lastUsedAccountId' in payload));
  assert.equal(payload.transactions.length, 1);
  assert.equal(payload.accounts.length, snap.accounts.length);
  // JSON 序列化后也不会泄露 API Key
  assert.ok(!JSON.stringify(payload).includes('apiKey'));
});

test('引擎硬删除时记录 Tombstone', () => {
  let snap = createInitialSnapshot(T0);
  const accountId = snap.accounts.find((a) => !a.isArchived)!.id;
  const expenseCat = snap.categories.find((c) => c.type === 'expense' && c.parentId === null && !c.isSystem)!;

  snap = spend(snap, 1000);
  const txId = snap.transactions[0].id;
  snap = deleteTransaction(snap, txId, LATER);
  assert.equal(snap.tombstones?.transactions?.[txId], LATER);

  snap = saveTag(snap, { name: '测试标签', color: '#2563EB' }, LATER);
  const tagId = snap.tags[snap.tags.length - 1].id;
  snap = deleteTag(snap, tagId, LATER + 1);
  assert.equal(snap.tombstones?.tags?.[tagId], LATER + 1);

  snap = saveMerchant(snap, { name: '测试商户' }, LATER);
  const merchantId = snap.merchants![snap.merchants!.length - 1].id;
  snap = deleteMerchant(snap, merchantId);
  assert.equal(typeof snap.tombstones?.merchants?.[merchantId], 'number');

  snap = deleteOrArchiveAccount(snap, accountId, LATER + 2);
  assert.equal(snap.tombstones?.accounts?.[accountId], LATER + 2);

  snap = archiveOrDeleteCategory(snap, expenseCat.id, LATER + 3);
  assert.equal(snap.tombstones?.categories?.[expenseCat.id], LATER + 3);

  snap = saveLedgerBook(snap, { name: '装修账本', icon: '🏠', color: '#111111' });
  const ledgerId = snap.ledgers!.find((l) => l.name === '装修账本')!.id;
  snap = deleteOrArchiveLedgerBook(snap, ledgerId, LATER + 4);
  assert.equal(snap.tombstones?.ledgers?.[ledgerId], LATER + 4);

  const ruleAccount = snap.accounts.find((a) => !a.isArchived)!.id;
  snap = saveRecurringRule(snap, {
    name: '房租',
    ledgerId: snap.activeLedgerId!,
    type: 'expense',
    amount: 300000,
    accountId: ruleAccount,
    categoryId: snap.categories.find((c) => c.type === 'expense' && c.parentId === null)!.id,
    frequency: 'monthly',
  } as any);
  const ruleId = snap.recurringRules![snap.recurringRules!.length - 1].id;
  snap = deleteRecurringRule(snap, ruleId, LATER + 5);
  assert.equal(snap.tombstones?.recurringRules?.[ruleId], LATER + 5);
});

test('删除支出单级联删除退款单时，退款单同样写入 Tombstone', () => {
  let snap = spend(createInitialSnapshot(T0), 20000);
  const parentId = snap.transactions[0].id;
  // 直接构造一笔退款单挂在原支出单上
  snap = {
    ...snap,
    transactions: [
      ...snap.transactions,
      {
        ...snap.transactions[0],
        id: 'refund-1',
        type: 'refund',
        amount: 5000,
        parentTransactionId: parentId,
        updatedAt: T0 + 1,
      },
    ],
  };
  snap = deleteTransaction(snap, parentId, LATER);
  assert.equal(snap.tombstones?.transactions?.[parentId], LATER);
  assert.equal(snap.tombstones?.transactions?.['refund-1'], LATER);
});

test('mergeSnapshots：同 id 按 updatedAt LWW，远端独有实体被合并进来', () => {
  const base = spend(createInitialSnapshot(T0), 1000);
  const base2 = spend(base, 2000);
  const editedId = base2.transactions[0].id;

  // 本地：改了第一笔的备注
  const local = updateTransaction(base2, { id: editedId, note: '本地修改' }, LATER);
  // 远端：改了同一笔的备注（时间更早）+ 新增一笔
  let remoteSnap = updateTransaction(base2, { id: editedId, note: '远端修改' }, T0 + 1000);
  remoteSnap = spend(remoteSnap, 3000, T0 + 2000);
  const remote = extractSyncPayload(remoteSnap);

  const merged = mergeSnapshots(local, remote);
  assert.equal(merged.transactions.length, 3);
  assert.equal(merged.transactions.find((t) => t.id === editedId)!.note, '本地修改');
  assert.ok(merged.transactions.some((t) => t.amount === 3000));
});

test('mergeSnapshots：Tombstone 剔除其他设备上的已删除实体，删除后重新编辑的实体保留', () => {
  const base = spend(createInitialSnapshot(T0), 1000);
  const txId = base.transactions[0].id;

  // 本地删除了该笔（LATER），远端仍是旧数据
  const local = deleteTransaction(base, txId, LATER);
  const merged = mergeSnapshots(local, extractSyncPayload(base));
  assert.ok(!merged.transactions.some((t) => t.id === txId));
  assert.equal(merged.tombstones?.transactions?.[txId], LATER);

  // 远端在删除之后又编辑了这笔（updatedAt > deletedAt）➔ 远端版本胜出
  const remoteEdited = updateTransaction(base, { id: txId, note: '删除后又改' }, LATER + 5000);
  const revived = mergeSnapshots(local, extractSyncPayload(remoteEdited));
  assert.equal(revived.transactions.find((t) => t.id === txId)!.note, '删除后又改');

  // 同一实体两边都删除：取较大的 deletedAt
  const remoteDeleted = deleteTransaction(base, txId, LATER + 999);
  const both = mergeSnapshots(local, extractSyncPayload(remoteDeleted));
  assert.equal(both.tombstones?.transactions?.[txId], LATER + 999);
  assert.equal(both.transactions.length, 0);
});

test('mergeSnapshots：余额按合并后的流水重算，与任何一端单独计算一致', () => {
  const base = createInitialSnapshot(T0);
  const local = spend(base, 10000, T0);
  const remoteSnap = spend(base, 25000, T0 + 1000);
  const accountId = base.accounts.find((a) => !a.isArchived)!.id;

  const merged = mergeSnapshots(local, extractSyncPayload(remoteSnap));
  assert.equal(merged.transactions.length, 2);
  assert.equal(
    merged.accounts.find((a) => a.id === accountId)!.currentBalance,
    base.accounts.find((a) => a.id === accountId)!.currentBalance - 35000
  );
});

test('mergeSnapshots：reimbursementItems 按键并集去重并剔除引用已删除流水的孤立项', () => {
  let base = createInitialSnapshot(T0);
  const account = base.accounts.find((a) => !a.isArchived)!.id;
  base = createExpenseOrIncome(base, {
    accountId: account,
    categoryId: base.categories.find((c) => c.type === 'expense' && c.parentId === null)!.id,
    type: 'expense',
    amount: 10000,
    occurredAt: T0,
    reimbursable: true,
  }, T0);
  const expenseId = base.transactions[0].id;
  const settled = settleReimbursements(base, {
    expenseIds: [expenseId],
    actualReceivedAmount: 9000,
    receiveAccountId: account,
    occurredAt: T0,
  }, T0 + 1000);
  assert.equal(settled.reimbursementItems.length, 1);

  // 本地删除了核销单 ➔ 关联明细成为孤立项，不应从远端合并回来
  const settleId = settled.transactions.find((t) => t.type === 'reimbursement_settle')!.id;
  const local = deleteTransaction(settled, settleId, LATER);
  const merged = mergeSnapshots(local, extractSyncPayload(settled));
  assert.equal(merged.reimbursementItems.length, 0);
  assert.ok(!merged.transactions.some((t) => t.id === settleId));
  assert.equal(merged.transactions.find((t) => t.id === expenseId)!.reimbursableStatus, 'pending');
});

test('mergeSnapshots：保留本地设备配置，merchantCategoryMap 取并集（同 key 本地优先）', () => {
  // activeLedgerId 必须指向真实存在的账本，否则 ensureV3Collections 会把它重置为默认账本
  const base = saveLedgerBook(createInitialSnapshot(T0), {
    name: '装修账本',
    icon: '🏠',
    color: '#111111',
  });
  const otherLedgerId = base.ledgers!.find((l) => l.id !== base.activeLedgerId)!.id;
  const local: LedgerSnapshot = {
    ...base,
    lastUsedAccountId: base.accounts[0].id,
    cloudOcrConfig: { enabled: true, baseUrl: 'https://local', apiKey: 'local-key', model: 'm' },
    merchantCategoryMap: { 星巴克: 'cat_local', 全家: 'cat_shared' },
  };
  // 故意带上设备字段，验证它们不会覆盖本地
  const remote: any = {
    ...extractSyncPayload(base),
    activeLedgerId: otherLedgerId,
    lastUsedAccountId: base.accounts[base.accounts.length - 1].id,
    cloudOcrConfig: { enabled: true, baseUrl: 'https://remote', apiKey: 'remote-key', model: 'm' },
    merchantCategoryMap: { 瑞幸: 'cat_remote', 全家: 'cat_remote' },
  };

  const merged = mergeSnapshots(local, remote);
  assert.equal(merged.activeLedgerId, base.activeLedgerId);
  assert.equal(merged.lastUsedAccountId, base.accounts[0].id);
  assert.equal(merged.cloudOcrConfig?.apiKey, 'local-key');
  assert.deepEqual(merged.merchantCategoryMap, {
    星巴克: 'cat_local',
    瑞幸: 'cat_remote',
    全家: 'cat_shared',
  });
});

test('mergeSnapshots：远端 payload 缺字段或类型异常时不会抛错', () => {
  const local = createInitialSnapshot(T0);
  const merged = mergeSnapshots(local, null);
  assert.equal(merged.transactions.length, local.transactions.length);

  const messy = mergeSnapshots(local, {
    transactions: 'not-an-array',
    tombstones: { transactions: { bad: 'x', good: 123 }, accounts: null },
    merchantCategoryMap: 42,
  } as any);
  assert.equal(messy.transactions.length, local.transactions.length);
  assert.equal(messy.tombstones?.transactions?.good, 123);
  assert.equal(messy.tombstones?.transactions?.bad, undefined);
  assert.equal(messy.tombstones?.accounts, undefined);
});

test('tombstoneReplacedEntities：整体替换数据时为被移除的旧实体补 Tombstone', () => {
  const prev = createInitialSnapshot(T0);
  const withTx = spend(prev, 1000);
  const txId = withTx.transactions[0].id;
  const withTag = saveTag(withTx, { name: '待删标签', color: '#2563EB' });
  const tagId = withTag.tags.slice(-1)[0].id;

  // 新快照里既有流水与标签都不存在，但默认账户/分类仍在
  const next = tombstoneReplacedEntities(withTag, prev, LATER);
  assert.equal(next.tombstones?.transactions?.[txId], LATER);
  assert.equal(next.tombstones?.tags?.[tagId], LATER);
  for (const account of prev.accounts) {
    assert.equal(next.tombstones?.accounts?.[account.id], undefined);
  }
});

test('resolveSupabaseConfig：App 内配置优先，其次环境变量，都没有返回 null', () => {
  assert.equal(resolveSupabaseConfig({ supabaseUrl: '', supabaseAnonKey: '' }), null);
  const prevUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const prevKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  try {
    process.env.EXPO_PUBLIC_SUPABASE_URL = 'https://env.supabase.co/';
    process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = 'env-key';
    assert.deepEqual(resolveSupabaseConfig({ supabaseUrl: '', supabaseAnonKey: '' }), {
      supabaseUrl: 'https://env.supabase.co/',
      supabaseAnonKey: 'env-key',
    });
    assert.deepEqual(
      resolveSupabaseConfig({ supabaseUrl: ' https://app.supabase.co ', supabaseAnonKey: ' app-key ' }),
      { supabaseUrl: 'https://app.supabase.co', supabaseAnonKey: 'app-key' }
    );
  } finally {
    if (prevUrl === undefined) delete process.env.EXPO_PUBLIC_SUPABASE_URL;
    else process.env.EXPO_PUBLIC_SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
    else process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = prevKey;
  }
});

test('isSessionExpiring：剩余不足 60 秒视为即将过期', () => {
  const session = {
    userId: 'u1',
    email: 'a@b.c',
    accessToken: 'a',
    refreshToken: 'r',
    expiresAt: T0 + 3600_000,
  };
  assert.equal(isSessionExpiring(session, T0), false);
  assert.equal(isSessionExpiring(session, T0 + 3600_000 - 59_000), true);
  assert.equal(isSessionExpiring({ ...session, expiresAt: 0 }, T0), true);
});

function mockFetch() {
  const calls: { url: string; init: RequestInit }[] = [];
  const queue: { status: number; body: unknown }[] = [];
  const original = globalThis.fetch;
  (globalThis as any).fetch = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = queue.shift();
    if (!next) throw new Error(`unexpected fetch ${url}`);
    return new Response(JSON.stringify(next.body), {
      status: next.status,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  return {
    calls,
    queue,
    restore: () => {
      (globalThis as any).fetch = original;
    },
  };
}

const SESSION = {
  userId: 'user-1',
  email: 'me@example.com',
  accessToken: 'access-1',
  refreshToken: 'refresh-1',
  expiresAt: Date.now() + 3600_000,
};

test('Supabase 客户端：拉取 / 插入 / 乐观锁更新与冲突空结果', async () => {
  const http = mockFetch();
  try {
    const client = createSupabaseClient({
      supabaseUrl: 'https://proj.supabase.co/',
      supabaseAnonKey: 'anon',
    });

    http.queue.push({ status: 200, body: [] });
    assert.equal(await client.fetchSnapshot(SESSION), null);
    assert.equal(
      http.calls[0].url,
      'https://proj.supabase.co/rest/v1/user_snapshots?select=user_id,revision,payload,updated_at&user_id=eq.user-1'
    );
    assert.equal((http.calls[0].init.headers as any).Authorization, 'Bearer access-1');

    const payload = extractSyncPayload(createInitialSnapshot(T0));
    http.queue.push({ status: 201, body: [{ user_id: 'user-1', revision: 1, payload, updated_at: 't' }] });
    const inserted = await client.insertSnapshot(SESSION, payload);
    assert.equal(inserted.revision, 1);
    assert.equal(http.calls[1].init.method, 'POST');

    http.queue.push({
      status: 200,
      body: [{ user_id: 'user-1', revision: 4, payload, updated_at: 't2' }],
    });
    const updated = await client.updateSnapshot(SESSION, 3, payload);
    assert.equal(updated!.revision, 4);
    assert.equal(http.calls[2].init.method, 'PATCH');
    assert.ok(http.calls[2].url.endsWith('?user_id=eq.user-1&revision=eq.3'));
    const patchBody = JSON.parse(http.calls[2].init.body as string);
    assert.equal(patchBody.revision, 4);
    assert.equal(typeof patchBody.updated_at, 'string');

    // 并发冲突：PATCH 返回空数组
    http.queue.push({ status: 200, body: [] });
    assert.equal(await client.updateSnapshot(SESSION, 3, payload), null);

    // 登出仅使当前设备会话失效（scope=local），不踢掉其他设备
    http.queue.push({ status: 204, body: null });
    await client.signOut(SESSION);
    assert.ok(http.calls[http.calls.length - 1].url.endsWith('/auth/v1/logout?scope=local'));

    // 401 ➔ 抛出 unauthorized 错误，供上层刷新会话后重试
    http.queue.push({ status: 401, body: { message: 'JWT expired' } });
    await assert.rejects(
      () => client.fetchSnapshot(SESSION),
      (err: unknown) => err instanceof SupabaseSyncError && err.unauthorized && err.status === 401
    );
  } finally {
    http.restore();
  }
});

test('Supabase 客户端：登录失败返回可读错误，刷新会话返回新 token', async () => {
  const http = mockFetch();
  try {
    const client = createSupabaseClient({ supabaseUrl: 'https://proj.supabase.co', supabaseAnonKey: 'anon' });

    http.queue.push({ status: 400, body: { error_description: 'Invalid login credentials' } });
    const failed = await client.signIn('me@example.com', 'wrong');
    assert.equal(failed.ok, false);
    if (failed.ok) throw new Error('应当登录失败');
    assert.ok(failed.error.includes('邮箱或密码'));

    http.queue.push({
      status: 200,
      body: { access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600, user: { id: 'user-1', email: 'me@example.com' } },
    });
    const refreshed = await client.refreshSession(SESSION);
    assert.equal(refreshed.accessToken, 'access-2');
    assert.equal(refreshed.refreshToken, 'refresh-2');
    assert.ok(http.calls[http.calls.length - 1].url.endsWith('/auth/v1/token?grant_type=refresh_token'));
    assert.equal(JSON.parse(http.calls[http.calls.length - 1].init.body as string).refresh_token, 'refresh-1');
  } finally {
    http.restore();
  }
});

test('Supabase 客户端：网络异常时 signIn / signUp 返回可读错误而非抛异常', async () => {
  const original = globalThis.fetch;
  (globalThis as any).fetch = async () => {
    throw new TypeError('Network request failed');
  };
  try {
    const client = createSupabaseClient({ supabaseUrl: 'https://proj.supabase.co', supabaseAnonKey: 'anon' });
    const res1 = await client.signIn('me@example.com', '123456');
    assert.equal(res1.ok, false);
    if (!res1.ok) assert.ok(res1.error.includes('网络'));

    const res2 = await client.signUp('me@example.com', '123456');
    assert.equal(res2.ok, false);
    if (!res2.ok) assert.ok(res2.error.includes('网络'));
  } finally {
    (globalThis as any).fetch = original;
  }
});
