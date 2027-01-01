import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createExpenseOrIncome,
  createInitialSnapshot,
  deleteTag,
  queryFilteredTransactions,
  recalculateAccounts,
} from '../src/engine/ledgerEngine';
import { attributeSnapshotChanges, claimLocalSnapshotForUser } from '../src/engine/claimEngine';
import { extractSyncPayload } from '../src/engine/syncEngine';
import { computePeriodReport } from '../src/engine/reportEngine';
import { saveLedgerBook, switchActiveLedger } from '../src/engine/v3Engine';
import { canUserEditTransaction, getLedgerAccess } from '../src/engine/ledgerAccess';
import {
  buildPushPlan,
  mergeRelationalPull,
  MergeOptions,
  RelationalRest,
  runRelationalSync,
} from '../src/sync/relationalSync';
import {
  createLedgerInvite,
  generateInviteCode,
  joinLedgerByInvite,
  leaveSharedLedger,
  normalizeInviteCode,
  removeLedgerMemberLocally,
  removeSharedLedgerLocally,
  SharedLedgerRest,
} from '../src/sync/sharedLedgerService';
import {
  memberToRow,
  reimbursementTombstoneFilter,
} from '../src/sync/rowMappers';
import {
  createPostgRestClient,
  createSupabaseClient,
  SupabaseSyncError,
} from '../src/sync/supabaseSync';
import { LedgerSnapshot } from '../src/types/ledger';
import { EMPTY_SYNC_STATE } from '../src/sync/types';

const T0 = new Date(2026, 0, 10, 9, 0).getTime();
const USER = '11111111-1111-4111-8111-111111111111';
const PARTNER = '22222222-2222-4222-8222-222222222222';
const SESSION = {
  userId: USER,
  email: 'me@example.com',
  accessToken: 'access-1',
  refreshToken: 'refresh-1',
  expiresAt: Date.now() + 3600_000,
};
const CONFIG = { supabaseUrl: 'https://proj.supabase.co', supabaseAnonKey: 'anon' };
/** accessToken ➔ 用户（模拟 JWT 解析出的 auth.uid()） */
const TOKEN_USER: Record<string, string> = { 'access-1': USER, 'access-2': PARTNER };

// ==================== 迷你 PostgREST（内存版） ====================

type Row = Record<string, unknown>;
type Statement = { method: string; path: string; params: Record<string, string>; body: unknown; headers: Record<string, string> };

function unquote(v: string): string {
  return v.replace(/^"(.*)"$/s, '$1');
}

/** 拆分顶层逗号（忽略括号 / 引号内的逗号） */
function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let current = '';
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    if (!quoted) {
      if (ch === '(') depth += 1;
      if (ch === ')') depth -= 1;
      if (ch === ',' && depth === 0) {
        parts.push(current);
        current = '';
        continue;
      }
    }
    current += ch;
  }
  if (current) parts.push(current);
  return parts;
}

function evalFilter(row: Row, key: string, value: string): boolean {
  const dot = value.indexOf('.');
  const op = value.slice(0, dot);
  const raw = unquote(value.slice(dot + 1));
  const cell = row[key];
  switch (op) {
    case 'eq':
      return String(cell ?? '') === raw;
    case 'gt':
      return String(cell ?? '') > raw;
    case 'gte':
      return String(cell ?? '') >= raw;
    case 'in': {
      const list = raw
        .replace(/^\(/, '')
        .replace(/\)$/, '')
        .split(',')
        .map(unquote);
      return list.includes(String(cell ?? ''));
    }
    default:
      throw new Error(`unsupported op: ${value}`);
  }
}

function evalExpr(row: Row, expr: string): boolean {
  const andMatch = expr.match(/^and\((.*)\)$/s);
  if (andMatch) {
    return splitTopLevel(andMatch[1]).every((part) => evalExpr(row, part));
  }
  const dot = expr.indexOf('.');
  return evalFilter(row, expr.slice(0, dot), expr.slice(dot + 1));
}

function matches(row: Row, params: Record<string, string>): boolean {
  for (const [key, value] of Object.entries(params)) {
    if (['select', 'order', 'limit', 'on_conflict', 'offset'].includes(key)) continue;
    if (key === 'or') {
      const inner = value.replace(/^\(/, '').replace(/\)$/, '');
      if (!splitTopLevel(inner).some((part) => evalExpr(row, part))) return false;
      continue;
    }
    if (!evalFilter(row, key, value)) return false;
  }
  return true;
}

interface FakeServer {
  tables: Record<string, Row[]>;
  statements: Statement[];
  legacySnapshotRows: Row[];
  /** 模拟的云端当前时间（邀请码有效期判断用） */
  serverNow: string;
  rpcHandler?: (fn: string, args: Record<string, unknown>) => { status: number; body: unknown };
}

function installFakeServer(initial: { tables?: Record<string, Row[]>; legacySnapshot?: unknown } = {}) {
  const server: FakeServer = {
    tables: { user_snapshots: [], user_sync_meta: [], profiles: [], ledgers: [], ledger_members: [], accounts: [], categories: [], tags: [], merchants: [], recurring_rules: [], budgets: [], transactions: [], reimbursement_items: [], ledger_invites: [], ...initial.tables },
    statements: [],
    serverNow: new Date(T0 + 10_000).toISOString(),
    legacySnapshotRows: initial.legacySnapshot
      ? [{ user_id: USER, revision: 3, payload: initial.legacySnapshot, updated_at: '2026-01-01T00:00:00+00:00' }]
      : [],
  };
  let micro = 0;
  const nextTs = () => {
    micro += 7;
    return `2026-12-27T10:00:00.${String(micro).padStart(6, '0')}+00:00`;
  };
  const pkOf = (table: string, params: Record<string, string>) =>
    (params.on_conflict ?? (table === 'ledger_members' ? 'ledger_id,user_id' : table === 'reimbursement_items' ? 'settlement_transaction_id,expense_transaction_id' : table.endsWith('s') && ['accounts', 'categories', 'tags', 'merchants', 'recurring_rules'].includes(table) ? 'owner_id,id' : table === 'profiles' || table === 'user_sync_meta' ? 'user_id' : 'id')).split(',');

  const original = globalThis.fetch;
  (globalThis as any).fetch = async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const params = Object.fromEntries(u.searchParams.entries());
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = Object.fromEntries(
      Object.entries((init.headers as Record<string, string>) ?? {}).map(([k, v]) => [k.toLowerCase(), v])
    );
    const body = init.body ? JSON.parse(String(init.body)) : null;
    server.statements.push({ method, path: u.pathname, params, body, headers });
    assert.equal(headers.apikey, 'anon');
    assert.ok(headers.authorization?.startsWith('Bearer '));
    const json = (status: number, payload: unknown) =>
      new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });

    if (u.pathname === '/rest/v1/user_snapshots') {
      return json(200, server.legacySnapshotRows);
    }
    if (u.pathname.startsWith('/rest/v1/rpc/')) {
      const fn = u.pathname.slice('/rest/v1/rpc/'.length);
      if (!server.rpcHandler) return json(404, { code: 'PGRST202', message: 'Could not find the function' });
      const res = server.rpcHandler(fn, body ?? {});
      return json(res.status, res.body);
    }
    const table = u.pathname.replace('/rest/v1/', '');
    if (!server.tables[table]) {
      return json(404, { code: 'PGRST205', message: 'Could not find the table' });
    }
    const rows = server.tables[table];
    // 模拟 RLS：私有表仅本人可读写；账本维度表仅账本拥有者 / 有效成员可读写
    const uid = TOKEN_USER[String(headers.authorization).replace('Bearer ', '')] ?? USER;
    const canRead = (row: Row): boolean => {
      if (['accounts', 'categories', 'tags', 'merchants', 'recurring_rules', 'profiles', 'user_sync_meta'].includes(table)) {
        return (row.owner_id ?? row.user_id) === uid;
      }
      if (['ledgers', 'ledger_members', 'transactions', 'budgets', 'reimbursement_items'].includes(table)) {
        const ledgerId = String(row.ledger_id ?? row.id);
        const ledger = server.tables.ledgers.find((l) => l.id === ledgerId);
        const member = server.tables.ledger_members.find((m) => m.ledger_id === ledgerId && m.user_id === uid && m.deleted_at == null);
        return ledger?.owner_id === uid || Boolean(member);
      }
      if (table === 'ledger_invites') {
        return server.tables.ledgers.find((l) => l.id === row.ledger_id)?.owner_id === uid;
      }
      return row.user_id === uid;
    };
    const writable = (row: Row): boolean => {
      if (['accounts', 'categories', 'tags', 'merchants', 'recurring_rules'].includes(table)) return row.owner_id === uid;
      if (table === 'ledgers') return row.owner_id === uid;
      if (table === 'transactions') {
        // 已存在的行走 UPDATE 策略（成员可编辑即可）；新行走 INSERT 策略（必须 owner_id = 本人）
        const exists = rows.some((r) => r.id === row.id);
        return exists ? canRead(row) : row.owner_id === uid && canRead(row);
      }
      if (table === 'ledger_members') return canRead(row) && (row.user_id === uid || server.tables.ledgers.find((l) => l.id === row.ledger_id)?.owner_id === uid);
      if (table === 'ledger_invites') return server.tables.ledgers.find((l) => l.id === row.ledger_id)?.owner_id === uid;
      return true;
    };

    if (method === 'GET') {
      let hits = rows.filter((r) => canRead(r) && matches(r, params));
      const order = (params.order ?? '').split(',').filter(Boolean);
      for (const spec of order.reverse()) {
        const [col, dir] = spec.split('.');
        hits = [...hits].sort((a, b) => {
          const cmp = String(a[col] ?? '') < String(b[col] ?? '') ? -1 : String(a[col] ?? '') > String(b[col] ?? '') ? 1 : 0;
          return dir === 'desc' ? -cmp : cmp;
        });
      }
      if (params.limit) hits = hits.slice(0, Number(params.limit));
      return json(200, hits);
    }

    if (method === 'POST') {
      const incoming = (Array.isArray(body) ? body : [body]) as Row[];
      const pk = pkOf(table, params);
      const ts = nextTs();
      const updated: Row[] = [];
      for (const row of incoming) {
        if (!writable(row)) return json(403, { code: '42501', message: 'permission denied for table' });
        const idx = rows.findIndex((r) => pk.every((k) => r[k] === row[k]));
        const next = { ...row, server_updated_at: ts };
        if (idx >= 0) rows[idx] = { ...rows[idx], ...next, server_updated_at: ts };
        else rows.push(next);
        updated.push(next);
      }
      return headers.prefer?.includes('return=minimal') ? new Response(null, { status: 201 }) : json(201, updated);
    }

    if (method === 'PATCH') {
      const ts = nextTs();
      const hits = rows.filter((r) => canRead(r) && matches(r, params));
      for (const hit of hits) Object.assign(hit, body, { server_updated_at: ts });
      return new Response(null, { status: 200 });
    }
    return json(405, {});
  };
  return {
    server,
    restore: () => {
      (globalThis as any).fetch = original;
    },
  };
}

const PARTNER_SESSION = { ...SESSION, userId: PARTNER, email: 'partner@example.com', accessToken: 'access-2' };

function restFromClient(session = SESSION): RelationalRest {
  const client = createPostgRestClient(CONFIG);
  return {
    select: (path, query) => client.select(session, path, query),
    upsert: (table, onConflict, rows) => client.upsert(session, table, onConflict, rows),
    patch: (table, query, body) => client.patch(session, table, query, body),
  };
}

function sharedRestFromClient(session = SESSION): SharedLedgerRest {
  const client = createPostgRestClient(CONFIG);
  return {
    ...restFromClient(session),
    rpc: (fn, args) => client.rpc(session, fn, args),
  };
}

function deps(overrides: Partial<Parameters<typeof runRelationalSync>[0]> = {}) {
  const client = createSupabaseClient(CONFIG);
  return {
    rest: restFromClient(),
    fetchLegacySnapshot: () => client.fetchSnapshot(SESSION),
    userId: USER,
    displayName: '小明',
    email: SESSION.email,
    snapshot: claimLocalSnapshotForUser(createInitialSnapshot(T0), USER, '小明'),
    syncState: { ...EMPTY_SYNC_STATE },
    now: () => T0 + 100_000,
    ...overrides,
  };
}

function spend(snap: LedgerSnapshot, cents: number, at = T0, accountId?: string) {
  return createExpenseOrIncome(
    snap,
    {
      accountId: accountId ?? snap.accounts.find((a) => !a.isArchived)!.id,
      categoryId: snap.categories.find((c) => c.type === 'expense' && !c.isArchived && c.parentId === null)!.id,
      type: 'expense',
      amount: cents,
      occurredAt: at,
    },
    at
  );
}

const tablesInPushOrder = (server: FakeServer) =>
  server.statements.filter((s) => s.method === 'POST').map((s) => s.path.replace('/rest/v1/', ''));

test('rowMappers：实体 ⇄ 表行往返保持关键字段，设备本地配置不会出现在任何行里', () => {
  // 记账人昵称由 store 在提交时补盖（引擎为纯函数）
  const snap = attributeSnapshotChanges(null, spend(claimLocalSnapshotForUser(createInitialSnapshot(T0), USER, '小明'), 1250), {
    userId: USER,
    displayName: '小明',
  });
  const plan = buildPushPlan(snap, { ...EMPTY_SYNC_STATE }, USER);
  assert.equal(plan.upserts[0].table, 'ledgers');
  const txRows = plan.upserts.find((u) => u.table === 'transactions')!.rows as Record<string, unknown>[];
  assert.equal(txRows.length, 1);
  assert.equal(txRows[0].amount, 1250);
  assert.equal(txRows[0].owner_id, USER);
  assert.equal(txRows[0].created_by, USER);
  assert.equal(txRows[0].created_by_name, '小明');
  assert.equal(txRows[0].account_label, '微信零钱');
  assert.equal(txRows[0].deleted_at, null);
  const serialized = JSON.stringify(plan);
  for (const secret of ['apiKey', 'activeLedgerId', 'lastUsedAccountId', 'cloudOcrConfig', 'local-key']) {
    assert.ok(!serialized.includes(secret), `推送内容不应包含 ${secret}`);
  }
});

test('PostgREST 客户端：查询 / Upsert / PATCH / RPC 的 URL 与 Header 形态', async () => {
  const http = installFakeServer();
  try {
    const client = createPostgRestClient(CONFIG);
    await client.select(SESSION, 'transactions', { server_updated_at: 'gt.2026-12-27T10:00:00.000001+00:00', select: '*', order: 'server_updated_at.asc,id.asc', limit: '500' });
    await client.upsert(SESSION, 'accounts', 'owner_id,id', [{ owner_id: USER, id: 'acc_cash' }]);
    await client.patch(SESSION, 'tags', { owner_id: `eq.${USER}`, id: 'in.("tag_trip")' }, { deleted_at: 1, updated_at: 1 });
    http.server.rpcHandler = () => ({ status: 200, body: { ledger_id: 'L1', role: 'editor' } });
    const joined = await client.rpc<{ ledger_id: string }>(SESSION, 'join_ledger_by_invite', { invite_code: 'ABC123' });
    assert.equal(joined.ledger_id, 'L1');

    const [get, upsert, patch, rpc] = http.server.statements;
    assert.equal(get.path, '/rest/v1/transactions');
    assert.equal(get.params.server_updated_at, 'gt.2026-12-27T10:00:00.000001+00:00');
    assert.equal(get.params.limit, '500');
    assert.equal(upsert.params.on_conflict, 'owner_id,id');
    assert.equal(upsert.headers.prefer, 'resolution=merge-duplicates,return=minimal');
    assert.equal(patch.method, 'PATCH');
    assert.equal(patch.params.id, 'in.("tag_trip")');
    assert.equal(rpc.path, '/rest/v1/rpc/join_ledger_by_invite');
    assert.equal((rpc.body as Record<string, unknown>).invite_code, 'ABC123');

    // 云端缺少 V2 表 ➔ 可操作提示
    await assert.rejects(
      () => client.select(SESSION, 'nonexistent_table', { select: '*' }),
      (err: unknown) => err instanceof SupabaseSyncError && err.message.includes('V2 关系表')
    );
    http.server.rpcHandler = () => ({ status: 400, body: { code: 'P0001', message: 'INVITE_NOT_FOUND' } });
    await assert.rejects(
      () => client.rpc(SESSION, 'join_ledger_by_invite', {}),
      (err: unknown) => err instanceof SupabaseSyncError && err.message.includes('邀请码不存在')
    );
  } finally {
    http.restore();
  }
});

test('首次同步（Phase 1 迁移）：拉取旧快照合并后写入关系表并标记 migrated_from_snapshot_at', async () => {
  // 另一台设备早已写入 Phase 1 整包快照：其中多了一笔 3300 的支出
  const legacySnap = spend(claimLocalSnapshotForUser(createInitialSnapshot(T0), USER, '小明'), 3300, T0 + 50);
  const http = installFakeServer({ legacySnapshot: extractSyncPayload(legacySnap) });
  try {
    const local = spend(claimLocalSnapshotForUser(createInitialSnapshot(T0), USER, '小明'), 1200, T0 + 10);
    const result = await runRelationalSync(deps({ snapshot: local }));
    assert.ok(result.ok, result.ok ? '' : result.error);
    if (!result.ok) return;
    assert.equal(result.stats.migrated, true);
    assert.equal(result.snapshot.transactions.length, 2);
    assert.ok(result.snapshot.transactions.some((t) => t.amount === 3300));
    assert.equal(result.syncState.lastSyncedRevision, null);
    assert.equal(result.syncState.syncProtocolVersion, 2);
    assert.ok(result.syncState.lastPushedAt);
    // 云端原本为空：没有拉到任何行，游标保持为空（下次同步做一次全量回声拉取）
    assert.equal(result.syncState.tableCursors?.transactions, undefined);

    const meta = http.server.tables.user_sync_meta[0];
    assert.equal(meta.user_id, USER);
    assert.equal(typeof meta.migrated_from_snapshot_at, 'string');
    assert.equal(meta.schema_version, 2);
    assert.equal(http.server.tables.profiles[0].display_name, '小明');
    assert.equal(http.server.tables.transactions.length, 2);
    assert.equal(http.server.tables.accounts.filter((a) => a.owner_id === USER).length, local.accounts.length);
    assert.ok(http.server.tables.ledgers.some((l) => l.id === `ledger_${USER}_default`));
    assert.ok(!http.server.tables.ledgers.some((l) => l.id === 'ledger_default'));

    // 推送顺序满足外键约束：profiles ➔ ledgers ➔ 个人表 ➔ budgets ➔ transactions
    const order = tablesInPushOrder(http.server);
    const idx = (t: string) => order.indexOf(t);
    assert.ok(idx('profiles') < idx('ledgers'));
    assert.ok(idx('ledgers') < idx('accounts'));
    assert.ok(idx('accounts') < idx('transactions'));
    assert.equal(order[order.length - 1], 'user_sync_meta');
    for (const s of http.server.statements.filter((x) => x.method === 'POST' && x.path !== '/rest/v1/rpc/x')) {
      if (Array.isArray(s.body)) assert.ok(s.body.length <= 200);
    }
  } finally {
    http.restore();
  }
});

test('增量同步：只推送脏记录与软删除，游标随之推进', async () => {
  const http = installFakeServer();
  try {
    let clock = T0 + 50_000;
    let local = spend(claimLocalSnapshotForUser(createInitialSnapshot(T0), USER, '小明'), 1200, T0 + 10);
    const first = await runRelationalSync(deps({ snapshot: local, now: () => clock }));
    assert.ok(first.ok, first.ok ? '' : first.error);
    if (!first.ok) return;
    const pushedFirst = http.server.statements.filter((s) => s.method === 'POST').length;
    assert.ok(pushedFirst > 0);

    // 本地新增一笔 + 删除一个标签（都发生在上次推送之后）
    local = spend(first.snapshot, 8800, T0 + 60_000);
    const tagId = local.tags[0].id;
    local = deleteTag(local, tagId, T0 + 61_000);
    clock = T0 + 100_000;

    http.server.statements.length = 0;
    const second = await runRelationalSync(
      deps({ snapshot: local, syncState: first.syncState, now: () => clock })
    );
    assert.ok(second.ok, second.ok ? '' : second.error);
    if (!second.ok) return;
    assert.equal(second.stats.migrated, false);
    assert.equal(second.stats.pushed, 1);
    assert.equal(http.server.tables.transactions.length, 2);
    assert.ok(http.server.tables.tags.some((t) => t.id === tagId && t.deleted_at === T0 + 61_000));

    const txPosts = http.server.statements.filter((s) => s.method === 'POST' && s.path === '/rest/v1/transactions');
    assert.equal(txPosts.length, 1);
    assert.equal((txPosts[0].body as unknown[]).length, 1);
    const patch = http.server.statements.find((s) => s.method === 'PATCH' && s.path === '/rest/v1/tags')!;
    assert.deepEqual(patch.body, { deleted_at: T0 + 61_000, updated_at: T0 + 61_000 });
    assert.equal(patch.params.owner_id, `eq.${USER}`);
    // 首次同步云端为空 ➔ 本次拉取仍不带游标（全量），拉到的是自己刚推送的回声，之后游标被推进
    const txGets = http.server.statements.filter((s) => s.method === 'GET' && s.path === '/rest/v1/transactions');
    assert.equal(txGets[0].params.server_updated_at, undefined);
    assert.ok(second.syncState.tableCursors!.transactions, '回声拉取后应记录游标');
    const mark = http.server.statements.length;
    const third = await runRelationalSync(deps({ snapshot: second.snapshot, syncState: second.syncState, now: () => clock }));
    assert.ok(third.ok, third.ok ? '' : third.error);
    if (!third.ok) return;
    const txGets3 = http.server.statements.slice(mark).filter((s) => s.method === 'GET' && s.path === '/rest/v1/transactions');
    assert.equal(txGets3[0].params.server_updated_at, `gt.${second.syncState.tableCursors!.transactions}`);
    assert.equal(third.stats.pushed, 0, '没有本地变更时不推送任何行');
  } finally {
    http.restore();
  }
});

test('增量拉取：远端新数据合并进本地，远端软删除剔除本地实体，本地删除后远端旧版本不复活', async () => {
  const http = installFakeServer();
  try {
    const local0 = spend(claimLocalSnapshotForUser(createInitialSnapshot(T0), USER, '小明'), 1200, T0 + 10);
    const first = await runRelationalSync(deps({ snapshot: local0 }));
    assert.ok(first.ok);
    if (!first.ok) return;
    // 另一台设备：新增一笔 + 修改了一笔备注 + 删除了一个标签
    const remoteTx = { ...http.server.tables.transactions[0], id: 'remote-tx', amount: 7700, note: '来自另一台设备', updated_at: T0 + 120_000, occurred_at: T0 + 119_000 };
    http.server.tables.transactions.push({ ...remoteTx, server_updated_at: '2026-12-27T11:00:00.000001+00:00' });
    http.server.tables.transactions[0] = { ...http.server.tables.transactions[0], note: '远端改了备注', updated_at: T0 + 121_000, server_updated_at: '2026-12-27T11:00:00.000002+00:00' };
    const tagId = String(http.server.tables.tags[0].id);
    http.server.tables.tags[0] = { ...http.server.tables.tags[0], deleted_at: T0 + 122_000, updated_at: T0 + 122_000, server_updated_at: '2026-12-27T11:00:00.000003+00:00' };
    // 同时本地删除了一个账户上没有的商户（制造一条本地 tombstone），远端仍有旧版本
    const merchantId = 'm-legacy';
    http.server.tables.merchants.push({ owner_id: USER, id: merchantId, name: '旧商户', is_archived: false, created_at: T0, updated_at: T0 + 5, deleted_at: null, server_updated_at: '2026-12-27T11:00:00.000004+00:00' });

    let local = first.snapshot;
    local = { ...local, tombstones: { ...local.tombstones, merchants: { ...(local.tombstones?.merchants ?? {}), [merchantId]: T0 + 200_000 } } };
    const second = await runRelationalSync(deps({ snapshot: local, syncState: first.syncState }));
    assert.ok(second.ok, second.ok ? '' : second.error);
    if (!second.ok) return;
    assert.ok(second.snapshot.transactions.some((t) => t.id === 'remote-tx' && t.amount === 7700));
    assert.equal(second.snapshot.transactions.find((t) => t.amount === 1200)!.note, '远端改了备注');
    assert.ok(!second.snapshot.tags.some((t) => t.id === tagId));
    assert.equal(second.snapshot.tombstones?.tags?.[tagId], T0 + 122_000);
    // 本地已删除的商户不被远端旧版本复活，并把软删除推到云端
    assert.ok(!second.snapshot.merchants?.some((m) => m.id === merchantId));
    assert.equal(http.server.tables.merchants.find((m) => m.id === merchantId)!.deleted_at, T0 + 200_000);
    // 余额按合并后的流水重算
    const acc = second.snapshot.accounts[0];
    assert.equal(acc.currentBalance, -1200 - 7700);
  } finally {
    http.restore();
  }
});

test('新加入共享账本：即使游标较新，也会对该账本全量补拉历史流水与预算', async () => {
  const sharedId = 'ledger-family';
  const http = installFakeServer({
    tables: {
      ledgers: [
        { id: sharedId, owner_id: PARTNER, name: '家庭账本', icon: '🏠', color: '#111111', is_default: false, is_archived: false, is_shared: true, sort_order: 2, created_at: T0 - 1000, updated_at: T0 - 1000, deleted_at: null, server_updated_at: '2026-12-27T09:00:00.000001+00:00' },
      ],
      ledger_members: [
        { ledger_id: sharedId, user_id: PARTNER, role: 'owner', display_name: '伴侣', joined_at: T0 - 1000, deleted_at: null, updated_at: T0 - 1000, server_updated_at: '2026-12-27T09:00:00.000002+00:00' },
        { ledger_id: sharedId, user_id: USER, role: 'editor', display_name: '小明', joined_at: T0, deleted_at: null, updated_at: T0, server_updated_at: '2026-12-27T12:00:00.000001+00:00' },
      ],
      transactions: [
        { id: 'partner-tx-1', ledger_id: sharedId, owner_id: PARTNER, created_by: PARTNER, created_by_name: '伴侣', type: 'expense', amount: 10000, fee_amount: 0, account_id: 'acc_wechat', to_account_id: null, account_label: '伴侣的微信', to_account_label: '', category_id: 'cat_food', category_label: '餐饮', parent_transaction_id: null, reimbursable_status: 'none', currency: 'CNY', occurred_at: T0 - 500, merchant: '', note: '', tag_ids: [], external_ref: null, created_at: T0 - 500, updated_at: T0 - 500, deleted_at: null, server_updated_at: '2026-12-27T09:00:00.000003+00:00' },
      ],
      budgets: [
        { id: 'budget-family', owner_id: PARTNER, ledger_id: sharedId, primary_category_id: null, monthly_limit: 500000, updated_at: T0 - 900, deleted_at: null, server_updated_at: '2026-12-27T09:00:00.000004+00:00' },
      ],
    },
  });
  try {
    const local = claimLocalSnapshotForUser(createInitialSnapshot(T0), USER, '小明');
    // 本机游标比共享账本的历史行更新：纯增量拉取会漏掉它们
    const staleCursors = { ledgers: '2026-12-27T11:00:00.000000+00:00', transactions: '2026-12-27T11:00:00.000000+00:00', budgets: '2026-12-27T11:00:00.000000+00:00' };
    const result = await runRelationalSync(
      deps({ snapshot: local, syncState: { ...EMPTY_SYNC_STATE, lastPushedAt: T0, tableCursors: staleCursors } })
    );
    assert.ok(result.ok, result.ok ? '' : result.error);
    if (!result.ok) return;
    assert.ok(result.snapshot.ledgers!.some((l) => l.id === sharedId && l.isShared && l.myRole === 'editor'));
    assert.ok(result.snapshot.transactions.some((t) => t.id === 'partner-tx-1' && t.ownerId === PARTNER));
    assert.ok(result.snapshot.budgets!.some((b) => b.id === 'budget-family'));
    assert.deepEqual([...result.snapshot.ledgerMembers!].map((m) => m.userId).sort(), [USER, PARTNER].sort());
    // 伴侣用 TA 的微信记的账不扣减我的微信余额
    assert.equal(result.snapshot.accounts.find((a) => a.id === 'acc_wechat')!.currentBalance, 0);
    const ledgerGet = http.server.statements.find((s) => s.method === 'GET' && s.path === '/rest/v1/ledgers' && s.params.id);
    assert.equal(ledgerGet!.params.id, `in.("${sharedId}")`);
    const txBackfill = http.server.statements.filter((s) => s.method === 'GET' && s.path === '/rest/v1/transactions' && s.params.ledger_id);
    assert.equal(txBackfill.length, 1);
    assert.equal(txBackfill[0].params.ledger_id, `eq.${sharedId}`);
    assert.ok(http.server.statements.some((s) => s.method === 'GET' && s.path === '/rest/v1/budgets' && s.params.ledger_id === `eq.${sharedId}`));
  } finally {
    http.restore();
  }
});

test('首次同步时未被修改的种子数据让位给云端版本（避免新设备默认值覆盖其他设备的改名）', async () => {
  const http = installFakeServer();
  try {
    // 设备 A 早已把「微信零钱」改名为「小明的微信」（updatedAt 很早）
    const deviceA = claimLocalSnapshotForUser(createInitialSnapshot(T0 - 10_000), USER, '小明');
    const renamed: LedgerSnapshot = {
      ...deviceA,
      accounts: deviceA.accounts.map((a) => (a.id === 'acc_wechat' ? { ...a, name: '小明的微信', updatedAt: T0 - 9000 } : a)),
    };
    const first = await runRelationalSync(deps({ snapshot: renamed, now: () => T0 - 8000 }));
    assert.ok(first.ok, first.ok ? '' : first.error);

    // 设备 B 全新安装（种子 updatedAt 更新），登录后首次同步
    const deviceB = claimLocalSnapshotForUser(createInitialSnapshot(T0), USER, '小明');
    assert.equal(deviceB.accounts.find((a) => a.id === 'acc_wechat')!.updatedAt, T0);
    const second = await runRelationalSync(deps({ snapshot: deviceB, now: () => T0 + 1000 }));
    assert.ok(second.ok, second.ok ? '' : second.error);
    if (!second.ok) return;
    assert.equal(second.snapshot.accounts.find((a) => a.id === 'acc_wechat')!.name, '小明的微信');
    assert.equal(http.server.tables.accounts.find((a) => a.id === 'acc_wechat')!.name, '小明的微信');

    // 设备 B 之后自己改名 ➔ 正常 LWW，设备 B 的版本胜出并推送
    const renamedB: LedgerSnapshot = {
      ...second.snapshot,
      accounts: second.snapshot.accounts.map((a) => (a.id === 'acc_wechat' ? { ...a, name: '零钱', updatedAt: T0 + 5000 } : a)),
    };
    const third = await runRelationalSync(
      deps({ snapshot: renamedB, syncState: second.syncState, now: () => T0 + 6000 })
    );
    assert.ok(third.ok, third.ok ? '' : third.error);
    assert.equal(http.server.tables.accounts.find((a) => a.id === 'acc_wechat')!.name, '零钱');
  } finally {
    http.restore();
  }
});

test('键集翻页：同一 server_updated_at 的行跨越页边界时不会丢行', async () => {
  const http = installFakeServer();
  try {
    // 预置 1200 行流水：每 200 行共享同一个 server_updated_at（模拟批量写入）
    const rows: Row[] = [];
    for (let i = 0; i < 1200; i += 1) {
      rows.push({
        id: `tx-${String(i).padStart(4, '0')}`, ledger_id: `ledger_${USER}_default`, owner_id: USER, created_by: USER, created_by_name: '',
        type: 'expense', amount: 1, fee_amount: 0, account_id: 'acc_cash', to_account_id: null, account_label: '现金钱包', to_account_label: '',
        category_id: 'cat_food', category_label: '餐饮', parent_transaction_id: null, reimbursable_status: 'none', currency: 'CNY',
        occurred_at: T0, merchant: '', note: '', tag_ids: [], external_ref: null, created_at: T0, updated_at: T0, deleted_at: null,
        server_updated_at: `2026-12-27T10:00:00.${String(Math.floor(i / 200) + 1).padStart(6, '0')}+00:00`,
      });
    }
    http.server.tables.transactions = rows;
    http.server.tables.ledgers = [
      { id: `ledger_${USER}_default`, owner_id: USER, name: '日常账本', icon: '📒', color: '#18181B', is_default: true, is_archived: false, is_shared: false, sort_order: 1, created_at: T0, updated_at: T0, deleted_at: null, server_updated_at: '2026-12-27T09:00:00.000001+00:00' },
    ];
    const result = await runRelationalSync(deps({ snapshot: claimLocalSnapshotForUser(createInitialSnapshot(T0), USER, '小明') }));
    assert.ok(result.ok, result.ok ? '' : result.error);
    if (!result.ok) return;
    assert.equal(result.snapshot.transactions.length, 1200);
    const gets = http.server.statements.filter((s) => s.method === 'GET' && s.path === '/rest/v1/transactions');
    assert.ok(gets.length >= 3, `应分多页拉取，实际 ${gets.length} 页`);
    assert.equal(gets[0].params.server_updated_at, undefined);
    assert.ok(gets[1].params.or!.includes('server_updated_at.gt."2026-12-27T10:00:00.000003+00:00"'));
    assert.ok(gets[1].params.or!.includes(',and(server_updated_at.eq.'));
    assert.equal(result.syncState.tableCursors!.transactions, '2026-12-27T10:00:00.000006+00:00');
  } finally {
    http.restore();
  }
});

test('buildPushPlan：只推自己有权写入的数据（个人表仅本人；共享表仅 owner / editor 账本）', () => {
  let snap = claimLocalSnapshotForUser(createInitialSnapshot(T0), USER, '小明');
  const shared = saveLedgerBook(snap, { name: '家庭账本', icon: '🏠', color: '#111111' }, T0);
  const sharedId = shared.ledgers!.find((l) => l.name === '家庭账本')!.id;
  const viewer: LedgerSnapshot = {
    ...shared,
    ledgers: shared.ledgers!.map((l) => (l.id === sharedId ? { ...l, ownerId: PARTNER, isShared: true, myRole: 'viewer' as const } : l)),
    ledgerMembers: [{ ledgerId: sharedId, userId: USER, role: 'viewer', displayName: '小明', joinedAt: T0 }],
    budgets: [{ id: 'b-shared', ledgerId: sharedId, primaryCategoryId: null, monthlyLimit: 1000, updatedAt: T0, ownerId: USER }],
    transactions: [
      { ...shared.transactions[0], id: 'tx-viewer', ledgerId: sharedId, amount: 1, updatedAt: T0 },
      { ...shared.transactions[0], id: 'tx-partner', ledgerId: sharedId, ownerId: PARTNER, createdBy: PARTNER, amount: 2, updatedAt: T0 },
    ],
  };
  const plan = buildPushPlan(viewer, { ...EMPTY_SYNC_STATE }, USER);
  const tables = plan.upserts.map((u) => u.table);
  assert.ok(!tables.includes('transactions'), 'viewer 不能推送流水');
  assert.ok(!tables.includes('budgets'), 'viewer 不能推送预算');
  assert.ok(!plan.upserts.some((u) => u.table === 'ledgers' && u.rows.some((r) => (r as Record<string, unknown>).id === sharedId)), 'viewer 不能推送他人账本');

  // editor 角色则可以推送该账本的流水与预算，但账本行仍不推（非 owner）
  const editor: LedgerSnapshot = {
    ...viewer,
    ledgers: viewer.ledgers!.map((l) => (l.id === sharedId ? { ...l, myRole: 'editor' as const } : l)),
    ledgerMembers: [{ ledgerId: sharedId, userId: USER, role: 'editor', displayName: '小明', joinedAt: T0 }],
  };
  const editorPlan = buildPushPlan(editor, { ...EMPTY_SYNC_STATE }, USER);
  const txRows = editorPlan.upserts.filter((u) => u.table === 'transactions').flatMap((u) => u.rows) as Record<string, unknown>[];
  assert.deepEqual(txRows.map((r) => r.id).sort(), ['tx-partner', 'tx-viewer']);
  assert.ok(editorPlan.upserts.some((u) => u.table === 'budgets'));
  assert.ok(!editorPlan.upserts.some((u) => u.table === 'ledgers' && u.rows.some((r) => (r as Record<string, unknown>).id === sharedId)));
});

test('合并纯函数：余额按合并后的流水重算且与任何一端单独计算一致', () => {
  const local = spend(claimLocalSnapshotForUser(createInitialSnapshot(T0), USER, '小明'), 10000, T0);
  const remoteRow = {
    id: 'remote-expense', ledger_id: `ledger_${USER}_default`, owner_id: USER, created_by: USER, created_by_name: '小明',
    type: 'expense' as const, amount: 25000, fee_amount: 0, account_id: local.accounts[0].id, to_account_id: null, account_label: '微信零钱', to_account_label: '',
    category_id: local.transactions[0].categoryId, category_label: '餐饮', parent_transaction_id: null, reimbursable_status: 'none' as const, currency: 'CNY',
    occurred_at: T0 + 1000, merchant: '', note: '', tag_ids: [], external_ref: null, created_at: T0 + 1000, updated_at: T0 + 1000, deleted_at: null,
    server_updated_at: '2026-12-27T10:00:00.000001+00:00',
  };
  const pulled = { ledgers: [], members: [], accounts: [], categories: [], tags: [], merchants: [], recurringRules: [], budgets: [], transactions: [remoteRow], reimbursementItems: [], meta: null };
  const options: MergeOptions = { userId: USER, preferRemoteForPristineSeeds: false, lastSyncedMetaHash: null };
  const merged = mergeRelationalPull(local, pulled, options);
  assert.equal(merged.transactions.length, 2);
  const expected = recalculateAccounts(local.accounts, [...local.transactions, merged.transactions.find((t) => t.id === 'remote-expense')!]);
  assert.equal(merged.accounts[0].currentBalance, expected[0].currentBalance);
  assert.equal(merged.accounts[0].currentBalance, -35000);
  // 没有任何远端变化时返回原引用
  assert.equal(mergeRelationalPull(local, { ...pulled, transactions: [] }, options), local);
});

// ==================== Milestone C：ledger_members 双人共享账本 ====================

/** 在 fake server 上模拟 join_ledger_by_invite RPC（对应云端 SQL 的行为） */
function installJoinRpc(server: FakeServer) {
  server.rpcHandler = (fn, args) => {
    if (fn !== 'join_ledger_by_invite') return { status: 404, body: { code: 'PGRST202', message: 'Could not find the function' } };
    const code = String(args.invite_code ?? '').toUpperCase();
    const invite = server.tables.ledger_invites.find((i) => i.code === code);
    if (!invite) return { status: 400, body: { code: 'P0001', message: 'INVITE_NOT_FOUND' } };
    if (String(invite.expires_at) < server.serverNow) {
      return { status: 400, body: { code: 'P0001', message: 'INVITE_EXPIRED' } };
    }
    if (Number(invite.used_count) >= Number(invite.max_uses)) {
      return { status: 400, body: { code: 'P0001', message: 'INVITE_LIMIT_REACHED' } };
    }
    const ledger = server.tables.ledgers.find((l) => l.id === invite.ledger_id)!;
    ledger.is_shared = true;
    const members = server.tables.ledger_members;
    if (!members.some((m) => m.ledger_id === ledger.id && m.user_id === ledger.owner_id)) {
      members.push({ ledger_id: ledger.id, user_id: ledger.owner_id, role: 'owner', display_name: '', joined_at: Date.now(), deleted_at: null, updated_at: Date.now(), server_updated_at: '2026-12-27T13:00:00.000001+00:00' });
    }
    // 调用方身份由 Authorization 决定，这里由测试通过 args 注入 __uid 模拟
    const uid = String(args.__uid);
    const idx = members.findIndex((m) => m.ledger_id === ledger.id && m.user_id === uid);
    const row = { ledger_id: ledger.id, user_id: uid, role: invite.role, display_name: String(args.member_display_name || '协作成员'), joined_at: Date.now(), deleted_at: null, updated_at: Date.now(), server_updated_at: '2026-12-27T13:00:00.000002+00:00' };
    if (idx >= 0) members[idx] = row;
    else members.push(row);
    invite.used_count = Number(invite.used_count) + 1;
    return { status: 200, body: { ledger_id: ledger.id, role: invite.role } };
  };
}

test('邀请码：客户端生成 6 位大写字母数字码，创建邀请时写入账本 / 拥有者成员行 / 邀请记录', async () => {
  const http = installFakeServer();
  try {
    http.server.tables.ledger_invites = [];
    assert.equal(generateInviteCode(() => 0).length, 6);
    assert.ok(/^[A-Z0-9]{6}$/.test(generateInviteCode()));
    assert.ok(!/[01IO]/.test(generateInviteCode()), '不含易混淆字符');
    assert.equal(normalizeInviteCode('  k8m 3p9 '), 'K8M3P9');

    const base = claimLocalSnapshotForUser(createInitialSnapshot(T0), USER, '小明');
    const snap = attributeSnapshotChanges(base, saveLedgerBook(base, { name: '家庭账本', icon: '🏠', color: '#111111' }, T0), {
      userId: USER,
      displayName: '小明',
    });
    const ledger = snap.ledgers!.find((l) => l.name === '家庭账本')!;
    const res = await createLedgerInvite(sharedRestFromClient(), { ledger, displayName: '小明', now: T0, random: () => 0 });
    assert.ok(res.ok, res.ok ? '' : res.error);
    if (!res.ok) return;
    assert.equal(res.value.code, 'AAAAAA');
    assert.equal(res.value.expiresAt, T0 + 24 * 3600 * 1000);
    assert.ok(res.value.message.includes(res.value.code));
    assert.ok(res.value.message.includes('家庭账本'));
    const row = http.server.tables.ledger_invites[0];
    assert.equal(row.ledger_id, ledger.id);
    assert.equal(row.created_by, USER);
    assert.equal(row.role, 'editor');
    assert.equal(row.max_uses, 5);
    assert.equal(row.expires_at, new Date(T0 + 24 * 3600 * 1000).toISOString());
    assert.equal(http.server.tables.ledgers.find((l) => l.id === ledger.id)!.is_shared, true);
    const ownerRow = http.server.tables.ledger_members.find((m) => m.ledger_id === ledger.id)!;
    assert.equal(ownerRow.user_id, USER);
    assert.equal(ownerRow.role, 'owner');
    assert.equal(ownerRow.display_name, '小明');

    // 邀请码不合法 / 不存在时的可读错误
    const bad = await joinLedgerByInvite(sharedRestFromClient(PARTNER_SESSION), { code: 'abc', displayName: '伴侣' });
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.ok(bad.error.includes('邀请码'));
    installJoinRpc(http.server);
    const missing = await joinLedgerByInvite(sharedRestFromClient(PARTNER_SESSION), { code: 'ZZZZZZ', displayName: '伴侣' });
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.error, '邀请码不存在，请核对后重试');
  } finally {
    http.restore();
  }
});

test('双人共享账本：伴侣加入后各记各的账，账户余额独立、报表汇总双人总额、按记账人筛选准确', async () => {
  const http = installFakeServer();
  try {
    http.server.tables.ledger_invites = [];
    installJoinRpc(http.server);
    const restA = sharedRestFromClient(SESSION);
    const partnerRest = sharedRestFromClient(PARTNER_SESSION);
    // 伴侣的 RPC 调用需要带上身份（真实环境由 JWT 解析 auth.uid()）
    const restB: SharedLedgerRest = {
      ...partnerRest,
      rpc: (fn, args) => partnerRest.rpc(fn, { ...args, __uid: PARTNER }),
    };

    // ---- A（拥有者）：新建家庭账本并同步上云，生成邀请码 ----
    let snapA = saveLedgerBook(claimLocalSnapshotForUser(createInitialSnapshot(T0), USER, '小明'), { name: '家庭账本', icon: '🏠', color: '#111111' }, T0);
    const familyId = snapA.ledgers!.find((l) => l.name === '家庭账本')!.id;
    const syncA1 = await runRelationalSync(deps({ snapshot: snapA, now: () => T0 + 1000 }));
    assert.ok(syncA1.ok, syncA1.ok ? '' : syncA1.error);
    if (!syncA1.ok) return;
    const family = syncA1.snapshot.ledgers!.find((l) => l.id === familyId)!;
    const invite = await createLedgerInvite(restA, { ledger: family, displayName: '小明', now: T0 + 2000 });
    assert.ok(invite.ok, invite.ok ? '' : invite.error);
    if (!invite.ok) return;

    // ---- B（伴侣）：输入邀请码加入 ----
    const joined = await joinLedgerByInvite(restB, { code: invite.value.code, displayName: '伴侣' });
    assert.ok(joined.ok, joined.ok ? '' : joined.error);
    if (!joined.ok) return;
    assert.equal(joined.value.ledgerId, familyId);
    assert.equal(joined.value.role, 'editor');

    // ---- B 的设备：同步拉取共享账本，切到家庭账本，用自己的微信（seed id 同为 acc_wechat）花 100 ----
    let snapB = claimLocalSnapshotForUser(createInitialSnapshot(T0), PARTNER, '伴侣');
    const syncB1 = await runRelationalSync(
      deps({ rest: restB, userId: PARTNER, displayName: '伴侣', email: PARTNER_SESSION.email, snapshot: snapB, now: () => T0 + 3000 })
    );
    assert.ok(syncB1.ok, syncB1.ok ? '' : syncB1.error);
    if (!syncB1.ok) return;
    snapB = syncB1.snapshot;
    assert.ok(snapB.ledgers!.some((l) => l.id === familyId && l.myRole === 'editor' && l.isShared));
    assert.equal(getLedgerAccess(snapB, familyId, PARTNER), 'editor');
    snapB = switchActiveLedger(snapB, familyId);
    snapB = spend(snapB, 10000, T0 + 4000, 'acc_wechat');
    snapB = attributeSnapshotChanges(null, snapB, { userId: PARTNER, displayName: '伴侣' });
    const syncB2 = await runRelationalSync(
      deps({ rest: restB, userId: PARTNER, displayName: '伴侣', email: PARTNER_SESSION.email, snapshot: snapB, syncState: syncB1.syncState, now: () => T0 + 5000 })
    );
    assert.ok(syncB2.ok, syncB2.ok ? '' : syncB2.error);
    if (!syncB2.ok) return;
    snapB = syncB2.snapshot;

    // ---- A 的设备：同步拉取伴侣的流水，自己也用自己的微信花 200、招行卡入账工资 1000 ----
    snapA = syncA1.snapshot;
    const syncA2 = await runRelationalSync(deps({ snapshot: snapA, syncState: syncA1.syncState, now: () => T0 + 6000 }));
    assert.ok(syncA2.ok, syncA2.ok ? '' : syncA2.error);
    if (!syncA2.ok) return;
    snapA = syncA2.snapshot;
    assert.ok(snapA.ledgerMembers!.some((m) => m.userId === PARTNER && m.displayName === '伴侣'), 'A 应看到伴侣的成员行');
    assert.equal(getLedgerAccess(snapA, familyId, USER), 'owner');
    snapA = switchActiveLedger(snapA, familyId);
    snapA = spend(snapA, 20000, T0 + 7000, 'acc_wechat');
    snapA = createExpenseOrIncome(
      snapA,
      {
        ledgerId: familyId,
        accountId: 'acc_debit',
        categoryId: snapA.categories.find((c) => c.type === 'income' && c.parentId === null)!.id,
        type: 'income',
        amount: 100000,
        occurredAt: T0 + 7100,
      },
      T0 + 7100
    );
    snapA = attributeSnapshotChanges(null, snapA, { userId: USER, displayName: '小明' });
    const syncA3 = await runRelationalSync(deps({ snapshot: snapA, syncState: syncA2.syncState, now: () => T0 + 8000 }));
    assert.ok(syncA3.ok, syncA3.ok ? '' : syncA3.error);
    if (!syncA3.ok) return;
    snapA = syncA3.snapshot;

    // ---- B 再同步：拿到 A 的流水 ----
    const syncB3 = await runRelationalSync(
      deps({ rest: restB, userId: PARTNER, displayName: '伴侣', email: PARTNER_SESSION.email, snapshot: snapB, syncState: syncB2.syncState, now: () => T0 + 9000 })
    );
    assert.ok(syncB3.ok, syncB3.ok ? '' : syncB3.error);
    if (!syncB3.ok) return;
    snapB = syncB3.snapshot;

    // A（拥有者）拉到伴侣的流水后不会把它当作本地脏数据回推（内容与云端一致）
    // 只看 A 设备（access-1）发起的流水推送：B 推送自己的流水是正常的
    const aTxPushes = http.server.statements
      .filter((st) => st.method === 'POST' && st.path === '/rest/v1/transactions' && st.headers.authorization === 'Bearer access-1')
      .flatMap((st) => (Array.isArray(st.body) ? st.body : []) as Row[]);
    assert.ok(!aTxPushes.some((r) => r.owner_id === PARTNER), 'A 不应回推伴侣的流水');
    assert.ok(aTxPushes.some((r) => r.owner_id === USER), 'A 自己的流水应被推送');

    // 两台设备都持有家庭账本的全部 3 笔流水
    const familyTxs = (snap: LedgerSnapshot) => snap.transactions.filter((tx) => tx.ledgerId === familyId);
    assert.equal(familyTxs(snapA).length, 3);
    assert.equal(familyTxs(snapB).length, 3);

    // 账户余额隔离：各自只算自己的流水（同名默认账户 acc_wechat 互不干扰）
    assert.equal(snapA.accounts.find((a) => a.id === 'acc_wechat')!.currentBalance, -20000);
    assert.equal(snapA.accounts.find((a) => a.id === 'acc_debit')!.currentBalance, 100000);
    assert.equal(snapB.accounts.find((a) => a.id === 'acc_wechat')!.currentBalance, -10000);
    assert.equal(snapB.accounts.find((a) => a.id === 'acc_debit')!.currentBalance, 0);

    // 共享账本报表：汇总双人总额
    const period = { mode: 'month' as const, year: 2026, month: 1 };
    const reportA = computePeriodReport(snapA, period, T0 + 10_000, familyId);
    assert.equal(reportA.totalExpense, 30000);
    assert.equal(reportA.totalIncome, 100000);
    const reportB = computePeriodReport(snapB, period, T0 + 10_000, familyId);
    assert.equal(reportB.totalExpense, 30000);
    assert.equal(reportB.totalIncome, 100000);
    // 按记账人筛选后的报表只统计该成员
    const onlyB = computePeriodReport(
      { ...snapA, transactions: snapA.transactions.filter((tx) => tx.createdBy === PARTNER) },
      period,
      T0 + 10_000,
      familyId
    );
    assert.equal(onlyB.totalExpense, 10000);
    assert.equal(onlyB.totalIncome, 0);

    // 按记账人筛选准确
    const mine = queryFilteredTransactions(snapA, { ledgerId: familyId, createdBy: USER });
    const theirs = queryFilteredTransactions(snapA, { ledgerId: familyId, createdBy: PARTNER });
    assert.equal(mine.length, 2);
    assert.ok(mine.every((tx) => tx.createdBy === USER && tx.createdByName === '小明'));
    assert.equal(theirs.length, 1);
    assert.equal(theirs[0].createdByName, '伴侣');
    assert.equal(theirs[0].accountLabel, '微信零钱');

    // 编辑权限：拥有者可编辑伴侣的流水；普通成员只能编辑自己记的流水
    const partnerTx = theirs[0];
    assert.equal(canUserEditTransaction(snapA, partnerTx, USER), true);
    assert.equal(canUserEditTransaction(snapB, partnerTx, PARTNER), true);
    assert.equal(canUserEditTransaction(snapB, mine[0], PARTNER), false);

    // ---- 成员管理：移除成员 / 退出的本地清理不写 tombstone ----
    const afterRemove = removeLedgerMemberLocally(snapA, familyId, PARTNER);
    assert.ok(!afterRemove.ledgerMembers!.some((m) => m.userId === PARTNER));
    assert.equal(afterRemove.ledgers!.find((l) => l.id === familyId)!.isShared, false);
    const left = removeSharedLedgerLocally({ ...snapB, activeLedgerId: familyId }, familyId);
    assert.ok(!left.ledgers!.some((l) => l.id === familyId));
    assert.equal(familyTxs(left).length, 0);
    assert.ok(!left.activeLedgerId || left.activeLedgerId !== familyId);
    assert.deepEqual(left.tombstones?.transactions ?? {}, {});

    // 退出 / 移除的云端调用形态（ledger_members 表无 updated_at 列，PATCH 不得携带 updated_at）
    const leave = await leaveSharedLedger(restB, { ledgerId: familyId, userId: PARTNER, now: T0 + 20_000 });
    assert.ok(leave.ok);
    const memberRow = http.server.tables.ledger_members.find((m) => m.ledger_id === familyId && m.user_id === PARTNER)!;
    assert.equal(memberRow.deleted_at, T0 + 20_000);
    const leavePatch = http.server.statements.filter((s) => s.method === 'PATCH' && s.path === '/rest/v1/ledger_members').slice(-1)[0];
    assert.equal('updated_at' in (leavePatch.body as Record<string, unknown>), false);
  } finally {
    http.restore();
  }
});

test('PostgREST 兼容性：memberToRow 不含 updated_at，reimbursementTombstoneFilter 使用合法 or=(and(...))，且旧表 404 时首次 V2 同步不中断', async () => {
  const memberRow = memberToRow({
    ledgerId: 'ledger-1',
    userId: USER,
    role: 'owner',
    displayName: '小明',
    joinedAt: T0,
  });
  assert.equal('updated_at' in memberRow, false);
  assert.equal(memberRow.deleted_at, null);

  const filter = reimbursementTombstoneFilter(['s1:e1', 's2:e2']);
  assert.equal(
    filter.or,
    '(and(settlement_transaction_id.eq."s1",expense_transaction_id.eq."e1"),and(settlement_transaction_id.eq."s2",expense_transaction_id.eq."e2"))'
  );

  const http = installFakeServer();
  try {
    const result = await runRelationalSync(
      deps({
        fetchLegacySnapshot: async () => {
          throw new SupabaseSyncError('表不存在', 404);
        },
        snapshot: spend(claimLocalSnapshotForUser(createInitialSnapshot(T0), USER, '小明'), 500),
      })
    );
    assert.ok(result.ok, result.ok ? '' : result.error);
    if (!result.ok) return;
    assert.equal(result.stats.migrated, true);
    assert.equal(http.server.tables.transactions.length, 1);
    assert.ok(http.server.tables.user_sync_meta[0]?.migrated_from_snapshot_at);
  } finally {
    http.restore();
  }
});

test('remerge 使用 getLatestSnapshot 时不绕过认领与 Phase 1 迁移，且多账号默认账本互不撞主键', async () => {
  const legacySnap = spend(createInitialSnapshot(T0), 8888, T0);
  const http = installFakeServer({
    legacySnapshot: extractSyncPayload(legacySnap),
  });
  try {
    // 模拟真实 ledgerStore.ts：传入未认领的 createInitialSnapshot（含 ledger_default）与 getLatestSnapshot
    const unclaimedA = createInitialSnapshot(T0);
    const resA = await runRelationalSync(
      deps({
        userId: USER,
        snapshot: unclaimedA,
        getLatestSnapshot: () => unclaimedA,
      })
    );
    assert.ok(resA.ok, resA.ok ? '' : resA.error);
    if (!resA.ok) return;
    // 1. 推送到云端 ledgers 的 ID 必须是认领后的 ledger_${USER}_default，绝不包含 'ledger_default'
    assert.ok(http.server.tables.ledgers.some((l) => l.id === `ledger_${USER}_default` && l.owner_id === USER));
    assert.ok(!http.server.tables.ledgers.some((l) => l.id === 'ledger_default'));
    // 2. 旧快照里的流水不能因 getLatestSnapshot 丢失
    assert.equal(resA.snapshot.transactions.length, 1);
    assert.equal(resA.snapshot.transactions[0].amount, 8888);
    assert.equal(resA.snapshot.transactions[0].ledgerId, `ledger_${USER}_default`);

    // 3. 第二个账号 PARTNER 用自己未认领的默认账本同步时，不会撞主键触发 42501 RLS 拒绝
    const unclaimedB = spend(createInitialSnapshot(T0 + 1000), 6666, T0 + 1000);
    const clientB = createPostgRestClient(CONFIG);
    const sessionB = { ...SESSION, userId: PARTNER, email: 'partner@example.com', accessToken: 'access-2' };
    const restB: RelationalRest = {
      select: (path, query) => clientB.select(sessionB, path, query),
      upsert: (table, onConflict, rows) => clientB.upsert(sessionB, table, onConflict, rows),
      patch: (table, query, body) => clientB.patch(sessionB, table, query, body),
    };
    const resB = await runRelationalSync({
      rest: restB,
      fetchLegacySnapshot: async () => null,
      userId: PARTNER,
      displayName: '伴侣',
      email: sessionB.email,
      snapshot: unclaimedB,
      syncState: { ...EMPTY_SYNC_STATE },
      getLatestSnapshot: () => unclaimedB,
      now: () => T0 + 200_000,
    });
    assert.ok(resB.ok, resB.ok ? '' : resB.error);
    if (!resB.ok) return;
    assert.ok(http.server.tables.ledgers.some((l) => l.id === `ledger_${PARTNER}_default` && l.owner_id === PARTNER));
    assert.ok(!http.server.tables.ledgers.some((l) => l.id === 'ledger_default'));
    assert.equal(resB.snapshot.transactions[0].ledgerId, `ledger_${PARTNER}_default`);
  } finally {
    http.restore();
  }
});
