import { useSyncExternalStore } from 'react';
import {
  commitCsvImportCandidates,
  CsvImportCandidate,
  exportTransactionsToCsv,
} from '../csv/csvService';
import {
  attributeSnapshotChanges,
  claimLocalSnapshotForUser,
  resolveAccountSwitchDecision,
  SyncActor,
} from '../engine/claimEngine';
import {
  addAccount,
  adjustAccountBalance,
  archiveOrDeleteCategory,
  createExpenseOrIncome,
  createInitialSnapshot,
  createRefund,
  createTransfer,
  CreateAccountInput,
  deleteMerchant,
  deleteOrArchiveAccount,
  deleteTag,
  deleteTransaction,
  recalculateAccounts,
  reorderCategories,
  resolveWritableLedgerId,
  saveCategory,
  SaveCategoryInput,
  saveMerchant,
  saveTag,
  settleReimbursements,
  updateAccount,
  UpdateAccountInput,
  updateTransaction,
  validateAndNormalizeBackup,
} from '../engine/ledgerEngine';
import { tombstoneReplacedEntities } from '../engine/syncEngine';
import {
  deleteAccountType,
  deleteOrArchiveLedgerBook,
  deleteRecurringRule,
  ensureV3Collections,
  processDueRecurringRules,
  runRecurringRuleNow,
  saveAccountType,
  SaveAccountTypeInput,
  saveLedgerBook,
  saveRecurringRule,
  SaveRecurringRuleInput,
  switchActiveLedger,
  toggleRecurringRule,
  upsertBudgetRule,
} from '../engine/v3Engine';
import { getLedgerAccess } from '../engine/ledgerAccess';
import { normalizeMerchantKey, ParsedReceiptDraft } from '../ocr/receiptParser';
import { RelationalRest, runRelationalSync } from '../sync/relationalSync';
import {
  createLedgerInvite as requestLedgerInvite,
  joinLedgerByInvite as requestJoinLedger,
  leaveSharedLedger as requestLeaveSharedLedger,
  markLedgerSharedLocally,
  removeLedgerMember as requestRemoveMember,
  removeLedgerMemberLocally,
  removeSharedLedgerLocally,
  SharedLedgerRest,
} from '../sync/sharedLedgerService';
import { createSyncStateStorage } from '../sync/syncStorage';
import {
  createPostgRestClient,
  createSupabaseClient,
  isSessionExpiring,
  resolveSupabaseConfig,
  SupabaseConfig,
  SupabaseSyncError,
} from '../sync/supabaseSync';
import { EMPTY_SYNC_STATE, SyncResult, SyncSession, SyncState } from '../sync/types';
import { createPlatformStorage } from '../storage/platformStorage';
import {
  AdjustBalanceInput,
  ALL_LEDGERS_VIEW_ID,
  CloudOcrConfig,
  CreateExpenseOrIncomeInput,
  CreateRefundInput,
  CreateTransferInput,
  LedgerSnapshot,
  LOCAL_OWNER_ID,
  SettleReimbursementInput,
  UpdateTransactionInput,
} from '../types/ledger';

export interface AuthOutcome {
  ok: boolean;
  error?: string;
  /** 本机已认领给另一个账号：需要用户确认「清空本机旧账号缓存并拉取新账号数据」后才能继续 */
  needsAccountSwitch?: boolean;
}

/** 昵称缺省取邮箱 @ 前缀 */
function defaultDisplayName(email: string): string {
  return email.split('@')[0]?.trim() || '我';
}

export interface LedgerStoreState {
  ready: boolean;
  snapshot: LedgerSnapshot;
  error: string | null;
  autoRecurringNotice: string | null;
  /** 设备本地的同步配置与状态（含登录会话） */
  sync: SyncState;
  /** 是否正在执行云同步 */
  syncing: boolean;
  /** 当前同步阶段提示文案 */
  syncProgress: string | null;
  syncError: string | null;
}

const storage = createPlatformStorage();
const syncStateStorage = createSyncStateStorage();

let state: LedgerStoreState = {
  ready: false,
  snapshot: createInitialSnapshot(),
  error: null,
  autoRecurringNotice: null,
  sync: EMPTY_SYNC_STATE,
  syncing: false,
  syncProgress: null,
  syncError: null,
};

const listeners = new Set<() => void>();

function emitChange() {
  for (const listener of listeners) {
    listener();
  }
}

let isPersisting = false;
let pendingSnapshot: LedgerSnapshot | null = null;

async function persistSnapshot(nextSnapshot: LedgerSnapshot) {
  pendingSnapshot = nextSnapshot;
  if (isPersisting) {
    return;
  }
  isPersisting = true;
  try {
    while (pendingSnapshot) {
      const toSave = pendingSnapshot;
      pendingSnapshot = null;
      await storage.saveSnapshot(toSave);
    }
  } catch (err: any) {
    state = {
      ...state,
      error: err?.message ?? '保存数据到本地数据库失败',
    };
    emitChange();
  } finally {
    isPersisting = false;
    // 若异常退出时期间又有新状态进来，继续刷盘
    if (pendingSnapshot) {
      const retrySnap = pendingSnapshot;
      pendingSnapshot = null;
      void persistSnapshot(retrySnap);
    }
  }
}

/** 当前操作者：登录后为真实 userId；离线沿用上次认领账号；从未登录则为 'local' */
function currentActor(): SyncActor {
  const sync = state.sync;
  return {
    userId: sync.session?.userId ?? sync.lastOwnerUserId ?? LOCAL_OWNER_ID,
    displayName: sync.displayName ?? '',
  };
}

function commitSnapshot(nextSnapshot: LedgerSnapshot) {
  // 先补齐内置集合，再为新实体盖归属人（引擎是纯函数，新建实体默认 ownerId = 'local'）
  const normalized = attributeSnapshotChanges(
    state.snapshot,
    ensureV3Collections(nextSnapshot),
    currentActor()
  );
  state = {
    ...state,
    snapshot: normalized,
    error: null,
  };
  emitChange();
  void persistSnapshot(normalized);
}

/** 切换账号时等待用户确认的登录会话（未写入 SyncState，取消即丢弃） */
let pendingSwitchSession: SyncSession | null = null;

/** 登录成功：把本机数据认领到该账号名下（同账号重新登录幂等） */
async function claimSession(session: SyncSession): Promise<void> {
  const displayName = state.sync.displayName?.trim() || defaultDisplayName(session.email);
  commitSnapshot(claimLocalSnapshotForUser(state.snapshot, session.userId, displayName));
  state = { ...state, syncError: null };
  await commitSyncState({
    session,
    displayName,
    lastOwnerUserId: session.userId,
    lastSyncedRevision: null,
    lastSyncedAt: null,
  });
}

/** 登录 / 注册成功后的账号切换判断：同账号或首次登录直接认领，不同账号需用户确认 */
async function adoptSession(session: SyncSession): Promise<AuthOutcome> {
  if (resolveAccountSwitchDecision(state.sync.lastOwnerUserId, session.userId) === 'confirm') {
    pendingSwitchSession = session;
    return {
      ok: false,
      error: '本机数据已属于另一个账号，请先确认是否清空本机旧账号缓存',
      needsAccountSwitch: true,
    };
  }
  await claimSession(session);
  return { ok: true };
}

let initPromise: Promise<void> | null = null;
let syncInitialized: Promise<void> | null = null;
let syncing = false;

/** 更新同步状态并落盘；存储失败只记录为同步错误，不影响本地记账 */
function commitSyncState(patch: Partial<SyncState>): Promise<void> {
  state = { ...state, sync: { ...state.sync, ...patch } };
  emitChange();
  return syncStateStorage.save(state.sync).catch((err: any) => {
    state = { ...state, syncError: err?.message ?? '保存同步状态失败' };
    emitChange();
  });
}

async function loadSyncState(): Promise<void> {
  if (!syncInitialized) {
    syncInitialized = (async () => {
      try {
        const saved = await syncStateStorage.load();
        if (saved) {
          state = { ...state, sync: { ...EMPTY_SYNC_STATE, ...saved } };
          emitChange();
        }
      } catch {
        // 读取失败时保持默认（未登录）状态
      }
    })();
  }
  return syncInitialized;
}

/** 并发请求同时发现 token 临期 / 401 时复用同一次 refreshSession，避免 Refresh Token 轮换冲突 */
let refreshInFlight: Promise<SyncSession> | null = null;

async function refreshSessionExclusive(
  client: ReturnType<typeof createSupabaseClient>,
  stale: SyncSession
): Promise<SyncSession> {
  const current = state.sync.session;
  if (current && current.accessToken !== stale.accessToken && !isSessionExpiring(current)) {
    return current;
  }
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      const refreshed = await client.refreshSession(current ?? stale);
      await commitSyncState({ session: refreshed });
      return refreshed;
    })().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

/**
 * 保证使用有效的 accessToken 执行请求：即将过期或返回 401 时自动用 refreshToken 刷新后重试一次。
 */
async function withFreshSession<T>(
  session: SyncState['session'],
  run: (session: NonNullable<SyncState['session']>) => Promise<T>
): Promise<T> {
  if (!session) throw new SupabaseSyncError('请先登录云同步账号');
  const client = createSupabaseClient(requireSupabaseConfig());
  let active = session;
  if (isSessionExpiring(active)) {
    active = await refreshSessionExclusive(client, active);
  }
  try {
    return await run(active);
  } catch (err) {
    if (!(err instanceof SupabaseSyncError) || !err.unauthorized) throw err;
    const refreshed = await refreshSessionExclusive(client, active);
    return run(refreshed);
  }
}

function requireSupabaseConfig(): SupabaseConfig {
  const config = resolveSupabaseConfig({
    supabaseUrl: state.sync.supabaseUrl,
    supabaseAnonKey: state.sync.supabaseAnonKey,
  });
  if (!config) {
    throw new Error('请先配置 Supabase 服务地址与 Anon Key');
  }
  return config;
}

/** 共享账本写保护：只读成员不能修改该账本的流水 / 预算（云端 RLS 同样会拒绝，这里提前给出友好提示） */
function assertLedgerWritable(ledgerId: string | null | undefined) {
  const userId = state.sync.session?.userId;
  if (!userId || !ledgerId) return;
  if (getLedgerAccess(state.snapshot, ledgerId, userId) === 'viewer') {
    throw new Error('你是该共享账本的只读成员，不能修改账本数据');
  }
}

/** 当前登录会话（未登录时抛出可读错误） */
function requireSession(): SyncSession {
  const session = state.sync.session;
  if (!session) throw new Error('请先登录云同步账号');
  return session;
}

/** 共享账本服务用的 REST（每个请求自动刷新 token 并在 401 时重试） */
function createSharedLedgerRest(config: SupabaseConfig): SharedLedgerRest {
  const rest = createPostgRestClient(config);
  const run = <T>(fn: (session: SyncSession) => Promise<T>): Promise<T> =>
    withFreshSession(state.sync.session, fn);
  return {
    select: (path, query) => run((s) => rest.select(s, path, query)),
    upsert: (table, onConflict, rows) => run((s) => rest.upsert(s, table, onConflict, rows)),
    patch: (table, query, body) => run((s) => rest.patch(s, table, query, body)),
    rpc: (fn, args) => run((s) => rest.rpc(s, fn, args)),
  };
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

export const ledgerActions = {
  async initialize(): Promise<void> {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      // 先读取同步状态：登录态 / 上次认领账号决定新记账数据的归属人
      await loadSyncState();
      try {
        const loaded = await storage.loadSnapshot();
        if (loaded) {
          const base = ensureV3Collections({
            ...loaded,
            accounts: recalculateAccounts(loaded.accounts, loaded.transactions),
          });
          const needsMigrationSave =
            !loaded.expenseCategoriesV2Synced ||
            !loaded.transferCategoriesSeeded ||
            !loaded.accountTypes?.length;
          // 启动时自动扫描并补齐到期的周期记账规则
          const dueRes = processDueRecurringRules(base);
          if (dueRes.generatedCount > 0 || needsMigrationSave) {
            await storage.saveSnapshot(dueRes.snapshot);
          }
          state = {
            ...state,
            ready: true,
            snapshot: dueRes.snapshot,
            error: null,
            autoRecurringNotice:
              dueRes.generatedCount > 0
                ? `⏰ 已自动补齐 ${dueRes.generatedCount} 笔到期周期账单`
                : null,
          };
        } else {
          const fresh = ensureV3Collections(createInitialSnapshot());
          await storage.saveSnapshot(fresh);
          state = {
            ...state,
            ready: true,
            snapshot: fresh,
            error: null,
            autoRecurringNotice: null,
          };
        }
      } catch (err: any) {
        state = {
          ...state,
          ready: true,
          snapshot: ensureV3Collections(createInitialSnapshot()),
          error: err?.message ?? '读取本地账本失败，已使用默认账本初始化',
          autoRecurringNotice: null,
        };
      }
      emitChange();
      // 启动可选自动同步：已登录且开启开关时在后台同步一次，失败不打扰用户记账
      if (state.sync.session && state.sync.autoSyncOnLaunch) {
        void ledgerActions.syncNow();
      }
    })();
    return initPromise;
  },

  // ==================== 云同步（Supabase Free） ====================
  async saveSyncConfig(input: { supabaseUrl: string; supabaseAnonKey: string }) {
    await loadSyncState();
    await commitSyncState({
      supabaseUrl: input.supabaseUrl.trim(),
      supabaseAnonKey: input.supabaseAnonKey.trim(),
    });
  },

  async setAutoSyncOnLaunch(enabled: boolean) {
    await loadSyncState();
    await commitSyncState({ autoSyncOnLaunch: enabled });
  },

  /** 本机昵称：展示在共享账本的记账人徽章与成员列表中 */
  async setDisplayName(name: string) {
    await loadSyncState();
    const displayName = name.trim();
    const userId = state.sync.session?.userId;
    state = {
      ...state,
      snapshot: {
        ...state.snapshot,
        ledgerMembers: (state.snapshot.ledgerMembers ?? []).map((m) =>
          userId && m.userId === userId ? { ...m, displayName: displayName || m.displayName } : m
        ),
      },
    };
    emitChange();
    void persistSnapshot(state.snapshot);
    await commitSyncState({ displayName });
  },

  async signIn(email: string, password: string): Promise<AuthOutcome> {
    await loadSyncState();
    const client = createSupabaseClient(requireSupabaseConfig());
    try {
      const res = await client.signIn(email.trim(), password);
      if (!res.ok) {
        return { ok: false, error: res.error };
      }
      return await adoptSession(res.session);
    } catch (err: any) {
      return { ok: false, error: err?.message ?? '登录失败' };
    }
  },

  async signUp(email: string, password: string): Promise<AuthOutcome> {
    await loadSyncState();
    const client = createSupabaseClient(requireSupabaseConfig());
    try {
      const res = await client.signUp(email.trim(), password);
      if (!res.ok) {
        return { ok: false, error: res.error };
      }
      return await adoptSession(res.session);
    } catch (err: any) {
      return { ok: false, error: err?.message ?? '注册失败' };
    }
  },

  /**
   * 用户确认切换到另一个账号：清空本机旧账号缓存，以全新种子数据认领给新账号，
   * 随后的 syncNow 会全量拉取新账号数据。旧账号数据仍保留在其云端，不受影响。
   */
  async confirmAccountSwitch(): Promise<AuthOutcome> {
    const session = pendingSwitchSession;
    pendingSwitchSession = null;
    if (!session) {
      return { ok: false, error: '没有待确认的账号切换' };
    }
    const displayName = state.sync.displayName?.trim() || defaultDisplayName(session.email);
    // 不沿用旧账号的 tombstone（否则会把旧账号的删除记录推到新账号名下）
    const fresh = claimLocalSnapshotForUser(
      ensureV3Collections(createInitialSnapshot()),
      session.userId,
      displayName
    );
    state = {
      ...state,
      snapshot: attributeSnapshotChanges(null, fresh, {
        userId: session.userId,
        displayName,
      }),
      syncError: null,
      autoRecurringNotice: null,
    };
    emitChange();
    void persistSnapshot(state.snapshot);
    await commitSyncState({
      session,
      displayName,
      lastOwnerUserId: session.userId,
      lastSyncedRevision: null,
      lastSyncedAt: null,
      tableCursors: {},
      lastPushedAt: null,
      lastSyncedMetaHash: null,
    });
    return { ok: true };
  },

  /** 取消切换账号：丢弃待确认的登录会话，本机仍保持退出登录状态 */
  async cancelAccountSwitch() {
    const session = pendingSwitchSession;
    pendingSwitchSession = null;
    if (!session) return;
    try {
      await createSupabaseClient(requireSupabaseConfig()).signOut(session);
    } catch {
      // 远端登出失败也直接丢弃本地待确认会话
    }
  },

  async signOut() {
    await loadSyncState();
    const session = state.sync.session;
    if (session) {
      try {
        await createSupabaseClient(requireSupabaseConfig()).signOut(session);
      } catch {
        // 远端登出失败也继续清理本地会话
      }
    }
    pendingSwitchSession = null;
    state = { ...state, syncError: null };
    // 保留本地数据继续离线可用；清空会话与同步游标，但保留 lastOwnerUserId 供下次登录判断是否串号
    await commitSyncState({
      session: null,
      lastSyncedRevision: null,
      lastSyncedAt: null,
      tableCursors: {},
      lastPushedAt: null,
      lastSyncedMetaHash: null,
    });
  },

  /**
   * 立即同步（V2 关系表增量同步：迁移检查 ➔ Pull ➔ Merge ➔ Push）。
   * 首次执行自动完成 Phase 1（user_snapshots 整包）➔ Phase 2 的一次性无损迁移；
   * 每个请求都经由 withFreshSession，token 临期 / 401 自动刷新并重试一次。
   */
  async syncNow(): Promise<SyncResult> {
    await loadSyncState();
    if (syncing) {
      return { ok: false, error: '正在同步中，请稍候' };
    }
    const startSession = state.sync.session;
    if (!startSession) {
      return { ok: false, error: '请先登录云同步账号' };
    }
    let config: SupabaseConfig;
    try {
      config = requireSupabaseConfig();
    } catch (err: any) {
      return { ok: false, error: err?.message ?? '同步配置缺失' };
    }
    syncing = true;
    state = { ...state, syncing: true, syncProgress: '准备同步...', syncError: null };
    emitChange();
    try {
      const client = createSupabaseClient(config);
      const rest = createPostgRestClient(config);
      const sessionRest: RelationalRest = {
        select: (path, query) =>
          withFreshSession(state.sync.session, (s) => rest.select(s, path, query)),
        upsert: (table, onConflict, rows) =>
          withFreshSession(state.sync.session, (s) => rest.upsert(s, table, onConflict, rows)),
        patch: (table, query, body) =>
          withFreshSession(state.sync.session, (s) => rest.patch(s, table, query, body)),
      };
      const result = await runRelationalSync({
        rest: sessionRest,
        fetchLegacySnapshot: () => withFreshSession(state.sync.session, (s) => client.fetchSnapshot(s)),
        userId: startSession.userId,
        displayName: state.sync.displayName?.trim() || defaultDisplayName(startSession.email),
        email: startSession.email,
        snapshot: state.snapshot,
        syncState: state.sync,
        getLatestSnapshot: () => state.snapshot,
        onMerged: (merged) => commitSnapshot(merged),
        onProgress: (stage) => {
          state = { ...state, syncProgress: stage };
          emitChange();
        },
      });
      if (!result.ok) {
        if (result.unauthorized) {
          // 刷新也失败：登录态失效，需重新登录
          await commitSyncState({ session: null });
        }
        state = { ...state, syncError: result.error };
        emitChange();
        return { ok: false, error: result.error };
      }
      // 以最新本地快照重新套用本次拉取结果，避免覆盖同步期间的用户改动
      commitSnapshot(result.remerge());
      // 只回写同步相关字段，保留同步期间可能变化的昵称 / 开关等本机配置
      await commitSyncState({
        syncProtocolVersion: result.syncState.syncProtocolVersion,
        tableCursors: result.syncState.tableCursors,
        lastPushedAt: result.syncState.lastPushedAt,
        lastSyncedAt: result.syncState.lastSyncedAt,
        lastSyncedRevision: result.syncState.lastSyncedRevision,
        lastSyncedMetaHash: result.syncState.lastSyncedMetaHash,
        lastSyncedDisplayName: result.syncState.lastSyncedDisplayName,
      });
      return {
        ok: true,
        revision: null,
        action: result.stats.migrated ? 'migrated' : 'incremental',
        stats: result.stats,
      };
    } catch (err: any) {
      const message = err?.message ?? '同步失败';
      if (err instanceof SupabaseSyncError && err.unauthorized) {
        await commitSyncState({ session: null });
      }
      state = { ...state, syncError: message };
      emitChange();
      return { ok: false, error: message };
    } finally {
      syncing = false;
      state = { ...state, syncing: false, syncProgress: null };
      emitChange();
    }
  },

  // ==================== 共享账本（ledger_members） ====================

  /** 发起邀请：返回 6 位邀请码与一键复制文案（仅账本拥有者） */
  async createLedgerInvite(ledgerId: string): Promise<
    | { ok: true; code: string; message: string; expiresAt: number }
    | { ok: false; error: string }
  > {
    try {
      const session = requireSession();
      const ledger = (state.snapshot.ledgers ?? []).find((l) => l.id === ledgerId);
      if (!ledger) throw new Error('未找到要共享的账本');
      if (getLedgerAccess(state.snapshot, ledgerId, session.userId) !== 'owner') {
        throw new Error('只有账本拥有者可以生成邀请码');
      }
      const displayName = state.sync.displayName?.trim() || defaultDisplayName(session.email);
      const res = await requestLedgerInvite(createSharedLedgerRest(requireSupabaseConfig()), {
        ledger,
        displayName,
      });
      if (!res.ok) return res;
      commitSnapshot(
        markLedgerSharedLocally(state.snapshot, {
          ledgerId,
          userId: session.userId,
          role: 'owner',
          displayName,
          joinedAt: ledger.createdAt,
        })
      );
      return { ok: true, ...res.value };
    } catch (err: any) {
      return { ok: false, error: errorMessage(err, '生成邀请码失败') };
    }
  },

  /**
   * 输入邀请码加入共享账本：成功后立即同步一次（自动补拉该账本与全部历史流水）并切换到该账本。
   */
  async joinSharedLedger(code: string, nickname?: string): Promise<AuthOutcome & { ledgerId?: string }> {
    try {
      const session = requireSession();
      const displayName =
        nickname?.trim() || state.sync.displayName?.trim() || defaultDisplayName(session.email);
      const res = await requestJoinLedger(createSharedLedgerRest(requireSupabaseConfig()), {
        code,
        displayName,
      });
      if (!res.ok) return { ok: false, error: res.error };
      const { ledgerId, role } = res.value;
      // 先登记 provisional 成员行，便于同步前就能识别该账本的访问级别
      commitSnapshot(
        markLedgerSharedLocally(state.snapshot, {
          ledgerId,
          userId: session.userId,
          role,
          displayName,
          joinedAt: Date.now(),
        })
      );
      const syncRes = await ledgerActions.syncNow();
      if (!syncRes.ok) {
        return { ok: false, error: `已加入共享账本，但拉取数据失败：${syncRes.error}` };
      }
      if ((state.snapshot.ledgers ?? []).some((l) => l.id === ledgerId)) {
        ledgerActions.switchActiveLedger(ledgerId);
      }
      return { ok: true, ledgerId };
    } catch (err: any) {
      return { ok: false, error: errorMessage(err, '加入共享账本失败') };
    }
  },

  /** 退出共享账本（成员本人）：本地移除该账本及仅属于该账本的数据，切回个人默认账本 */
  async leaveSharedLedger(ledgerId: string): Promise<AuthOutcome> {
    try {
      const session = requireSession();
      const access = getLedgerAccess(state.snapshot, ledgerId, session.userId);
      if (access === 'owner') throw new Error('账本拥有者不能退出，请直接删除或归档账本');
      if (access === 'none') throw new Error('你不是该账本的成员');
      const res = await requestLeaveSharedLedger(createSharedLedgerRest(requireSupabaseConfig()), {
        ledgerId,
        userId: session.userId,
      });
      if (!res.ok) return { ok: false, error: res.error };
      commitSnapshot(removeSharedLedgerLocally(state.snapshot, ledgerId));
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: errorMessage(err, '退出共享账本失败') };
    }
  },

  /** 移除成员（仅账本拥有者） */
  async removeLedgerMember(ledgerId: string, userId: string): Promise<AuthOutcome> {
    try {
      const session = requireSession();
      if (getLedgerAccess(state.snapshot, ledgerId, session.userId) !== 'owner') {
        throw new Error('只有账本拥有者可以移除成员');
      }
      const activeMembers = (state.snapshot.ledgerMembers ?? []).filter((m) => m.ledgerId === ledgerId);
      const ledger = (state.snapshot.ledgers ?? []).find((l) => l.id === ledgerId);
      if (!ledger) throw new Error('未找到该账本');
      const res = await requestRemoveMember(createSharedLedgerRest(requireSupabaseConfig()), {
        ledger,
        targetUserId: userId,
        remainingActiveMembers: activeMembers.length - 1,
      });
      if (!res.ok) return { ok: false, error: res.error };
      commitSnapshot(removeLedgerMemberLocally(state.snapshot, ledgerId, userId));
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: errorMessage(err, '移除成员失败') };
    }
  },

  clearSyncError() {
    if (state.syncError) {
      state = { ...state, syncError: null };
      emitChange();
    }
  },

  clearAutoRecurringNotice() {
    if (state.autoRecurringNotice) {
      state = { ...state, autoRecurringNotice: null };
      emitChange();
    }
  },

  // 多账本管理
  switchActiveLedger(ledgerIdOrAll: string) {
    commitSnapshot(switchActiveLedger(state.snapshot, ledgerIdOrAll));
  },

  saveLedgerBook(input: { id?: string; name: string; icon: string; color: string }) {
    commitSnapshot(saveLedgerBook(state.snapshot, input));
  },

  deleteOrArchiveLedgerBook(ledgerId: string) {
    commitSnapshot(deleteOrArchiveLedgerBook(state.snapshot, ledgerId));
  },

  // 预算管理
  upsertBudgetRule(input: {
    ledgerId?: string;
    primaryCategoryId: string | null;
    monthlyLimit: number;
  }) {
    assertLedgerWritable(resolveWritableLedgerId(state.snapshot, input.ledgerId));
    commitSnapshot(upsertBudgetRule(state.snapshot, input));
  },

  // 周期记账管理
  saveRecurringRule(input: SaveRecurringRuleInput) {
    const afterSave = saveRecurringRule(state.snapshot, input);
    const dueRes = processDueRecurringRules(afterSave);
    commitSnapshot(dueRes.snapshot);
    return dueRes.generatedCount;
  },

  toggleRecurringRule(ruleId: string, enabled: boolean) {
    const afterToggle = toggleRecurringRule(state.snapshot, ruleId, enabled);
    const dueRes = enabled
      ? processDueRecurringRules(afterToggle)
      : { snapshot: afterToggle, generatedCount: 0 };
    commitSnapshot(dueRes.snapshot);
  },

  deleteRecurringRule(ruleId: string) {
    commitSnapshot(deleteRecurringRule(state.snapshot, ruleId));
  },

  runRecurringRuleNow(ruleId: string) {
    commitSnapshot(runRecurringRuleNow(state.snapshot, ruleId));
  },

  // 账户与流水操作
  addAccount(input: CreateAccountInput) {
    commitSnapshot(addAccount(state.snapshot, input));
  },

  updateAccount(input: UpdateAccountInput) {
    commitSnapshot(updateAccount(state.snapshot, input));
  },

  deleteOrArchiveAccount(accountId: string) {
    commitSnapshot(deleteOrArchiveAccount(state.snapshot, accountId));
  },

  adjustBalance(input: AdjustBalanceInput) {
    commitSnapshot(adjustAccountBalance(state.snapshot, input));
  },

  createExpenseOrIncome(input: CreateExpenseOrIncomeInput) {
    assertLedgerWritable(resolveWritableLedgerId(state.snapshot, input.ledgerId));
    commitSnapshot(createExpenseOrIncome(state.snapshot, input));
  },

  createTransfer(input: CreateTransferInput) {
    assertLedgerWritable(resolveWritableLedgerId(state.snapshot, input.ledgerId));
    commitSnapshot(createTransfer(state.snapshot, input));
  },

  createRefund(input: CreateRefundInput) {
    const parent = state.snapshot.transactions.find((t) => t.id === input.parentExpenseId);
    assertLedgerWritable(parent?.ledgerId);
    commitSnapshot(createRefund(state.snapshot, input));
  },

  settleReimbursements(input: SettleReimbursementInput) {
    assertLedgerWritable(resolveWritableLedgerId(state.snapshot, input.ledgerId));
    commitSnapshot(settleReimbursements(state.snapshot, input));
  },

  updateTransaction(input: UpdateTransactionInput) {
    const existing = state.snapshot.transactions.find((t) => t.id === input.id);
    assertLedgerWritable(existing?.ledgerId);
    commitSnapshot(
      updateTransaction(state.snapshot, { ...input, actorUserId: currentActor().userId })
    );
  },

  deleteTransaction(transactionId: string) {
    const existing = state.snapshot.transactions.find((t) => t.id === transactionId);
    assertLedgerWritable(existing?.ledgerId);
    commitSnapshot(deleteTransaction(state.snapshot, transactionId));
  },

  saveCategory(input: SaveCategoryInput) {
    commitSnapshot(saveCategory(state.snapshot, input));
  },

  saveAccountType(input: SaveAccountTypeInput) {
    commitSnapshot(saveAccountType(state.snapshot, input));
  },

  deleteAccountType(typeId: string) {
    commitSnapshot(deleteAccountType(state.snapshot, typeId));
  },

  archiveOrDeleteCategory(categoryId: string) {
    commitSnapshot(archiveOrDeleteCategory(state.snapshot, categoryId));
  },

  reorderCategories(orderedIds: string[]) {
    commitSnapshot(reorderCategories(state.snapshot, orderedIds));
  },

  saveTag(input: { id?: string; name: string; color: string }) {
    commitSnapshot(saveTag(state.snapshot, input));
  },

  deleteTag(tagId: string) {
    commitSnapshot(deleteTag(state.snapshot, tagId));
  },

  saveMerchant(input: { id?: string; name: string }) {
    commitSnapshot(saveMerchant(state.snapshot, input));
  },

  deleteMerchant(merchantId: string) {
    commitSnapshot(deleteMerchant(state.snapshot, merchantId));
  },

  saveCloudOcrConfig(config: CloudOcrConfig) {
    commitSnapshot({
      ...state.snapshot,
      cloudOcrConfig: config,
    });
  },

  learnMerchantCategory(merchant: string, categoryId: string | null) {
    const key = normalizeMerchantKey(merchant).toLowerCase();
    if (!key || !categoryId) return;
    const prevMap = state.snapshot.merchantCategoryMap ?? {};
    if (prevMap[key] === categoryId) return;
    commitSnapshot({
      ...state.snapshot,
      merchantCategoryMap: {
        ...prevMap,
        [key]: categoryId,
      },
    });
  },

  commitBatchReceiptDrafts(drafts: ParsedReceiptDraft[], explicitLedgerId?: string) {
    let next = state.snapshot;
    const targetLedger = resolveWritableLedgerId(next, explicitLedgerId);
    const learnedMap: Record<string, string> = { ...(next.merchantCategoryMap ?? {}) };

    for (const d of drafts) {
      if (d.amount <= 0) continue;
      if (d.type === 'transfer' && d.toAccountId && d.toAccountId !== d.accountId) {
        next = createTransfer(next, {
          ledgerId: targetLedger,
          amount: d.amount,
          feeAmount: d.feeAmount,
          fromAccountId: d.accountId,
          toAccountId: d.toAccountId,
          occurredAt: d.occurredAt,
          merchant: d.merchant,
          note: d.note,
        });
      } else if (d.type === 'expense' || d.type === 'income') {
        const fallbackCat =
          d.categoryId ??
          next.categories.find((c) => !c.isArchived && c.type === d.type && c.parentId === null)
            ?.id ??
          '';
        if (fallbackCat) {
          next = createExpenseOrIncome(next, {
            ledgerId: targetLedger,
            type: d.type,
            amount: d.amount,
            accountId: d.accountId,
            categoryId: fallbackCat,
            occurredAt: d.occurredAt,
            merchant: d.merchant,
            note: d.note,
          });
          const mKey = normalizeMerchantKey(d.merchant).toLowerCase();
          if (mKey) {
            learnedMap[mKey] = fallbackCat;
          }
        }
      }
    }

    commitSnapshot({
      ...next,
      merchantCategoryMap: learnedMap,
    });
  },

  exportCsv(scopeLedgerId: string = ALL_LEDGERS_VIEW_ID): string {
    return exportTransactionsToCsv(state.snapshot, scopeLedgerId);
  },

  commitCsvImport(candidates: CsvImportCandidate[], targetLedgerId?: string): number {
    const res = commitCsvImportCandidates(state.snapshot, candidates, targetLedgerId);
    commitSnapshot(res.snapshot);
    return res.importedCount;
  },

  exportBackupJson(): string {
    const sanitizedCloudOcr = state.snapshot.cloudOcrConfig
      ? {
          ...state.snapshot.cloudOcrConfig,
          enabled: false,
          apiKey: '',
        }
      : undefined;
    const payload: LedgerSnapshot = {
      ...state.snapshot,
      cloudOcrConfig: sanitizedCloudOcr,
      exportedAt: Date.now(),
    };
    return JSON.stringify(payload, null, 2);
  },

  importBackupJson(rawJson: string) {
    const normalized = ensureV3Collections(validateAndNormalizeBackup(rawJson));
    const existingCloudOcr = state.snapshot.cloudOcrConfig;
    let merged: LedgerSnapshot = {
      ...normalized,
      cloudOcrConfig: normalized.cloudOcrConfig?.apiKey?.trim()
        ? normalized.cloudOcrConfig
        : existingCloudOcr,
    };
    // 已登录时把导入的（可能是旧版本 / 未认领的）备份认领到当前账号名下
    const actor = currentActor();
    if (actor.userId !== LOCAL_OWNER_ID) {
      merged = claimLocalSnapshotForUser(merged, actor.userId, actor.displayName);
    }
    // 导入是整体替换：为被替换掉的旧实体补 Tombstone，避免它们在下次同步时从云端复活
    commitSnapshot({
      ...merged,
      tombstones: tombstoneReplacedEntities(state.snapshot, merged).tombstones,
    });
  },

  resetAllData() {
    const fresh = ensureV3Collections(createInitialSnapshot());
    commitSnapshot({
      ...fresh,
      tombstones: tombstoneReplacedEntities(state.snapshot, fresh).tombstones,
    });
  },
};

export function useLedgerStore(): LedgerStoreState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => state
  );
}
