import { useSyncExternalStore } from 'react';
import {
  commitCsvImportCandidates,
  CsvImportCandidate,
  exportTransactionsToCsv,
} from '../csv/csvService';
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
import {
  extractSyncPayload,
  mergeSnapshots,
  SyncableLedgerPayload,
  tombstoneReplacedEntities,
} from '../engine/syncEngine';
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
import { normalizeMerchantKey, ParsedReceiptDraft } from '../ocr/receiptParser';
import { createSyncStateStorage } from '../sync/syncStorage';
import {
  createSupabaseClient,
  isSessionExpiring,
  resolveSupabaseConfig,
  SupabaseConfig,
  SupabaseSyncError,
} from '../sync/supabaseSync';
import { EMPTY_SYNC_STATE, SyncResult, SyncState } from '../sync/types';
import { createPlatformStorage } from '../storage/platformStorage';
import {
  AdjustBalanceInput,
  ALL_LEDGERS_VIEW_ID,
  CloudOcrConfig,
  CreateExpenseOrIncomeInput,
  CreateRefundInput,
  CreateTransferInput,
  LedgerSnapshot,
  SettleReimbursementInput,
  UpdateTransactionInput,
} from '../types/ledger';

export interface AuthOutcome {
  ok: boolean;
  error?: string;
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

function commitSnapshot(nextSnapshot: LedgerSnapshot) {
  const normalized = ensureV3Collections(nextSnapshot);
  state = {
    ...state,
    snapshot: normalized,
    error: null,
  };
  emitChange();
  void persistSnapshot(normalized);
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
    active = await client.refreshSession(active);
    await commitSyncState({ session: active });
  }
  try {
    return await run(active);
  } catch (err) {
    if (!(err instanceof SupabaseSyncError) || !err.unauthorized) throw err;
    const refreshed = await client.refreshSession(active);
    await commitSyncState({ session: refreshed });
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

export const ledgerActions = {
  async initialize(): Promise<void> {
    if (initPromise) return initPromise;
    initPromise = (async () => {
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
      void loadSyncState().then(() => {
        if (state.sync.session && state.sync.autoSyncOnLaunch) {
          void ledgerActions.syncNow();
        }
      });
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

  async signIn(email: string, password: string): Promise<AuthOutcome> {
    await loadSyncState();
    const client = createSupabaseClient(requireSupabaseConfig());
    try {
      const res = await client.signIn(email.trim(), password);
      if (!res.ok) {
        return { ok: false, error: res.error };
      }
      state = { ...state, syncError: null };
      await commitSyncState({
        session: res.session,
        lastSyncedRevision: null,
        lastSyncedAt: null,
      });
      return { ok: true };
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
      state = { ...state, syncError: null };
      await commitSyncState({
        session: res.session,
        lastSyncedRevision: null,
        lastSyncedAt: null,
      });
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message ?? '注册失败' };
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
    state = { ...state, syncError: null };
    await commitSyncState({
      session: null,
      lastSyncedRevision: null,
      lastSyncedAt: null,
    });
  },

  /**
   * 立即同步（乐观锁防覆盖）：
   * 1. 远端无记录 ➔ 以 revision = 1 插入本地数据；
   * 2. 远端有记录 ➔ mergeSnapshots(local, remote) 后 PATCH ...&revision=eq.{remoteRev}；
   * 3. PATCH 返回空数组（并发冲突）➔ 重新拉取、重新合并并重试一次。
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
    state = { ...state, syncing: true, syncError: null };
    emitChange();
    try {
      const client = createSupabaseClient(config);
      let retried = false;
      let outcome: SyncResult | null = null;

      for (let attempt = 0; attempt < 2 && !outcome; attempt += 1) {
        // 每一轮都用最新的本地快照，避免同步期间用户的新操作被旧数据覆盖
        const local = state.snapshot;
        const record = await withFreshSession(state.sync.session, (s) =>
          client.fetchSnapshot(s)
        );
        if (!record) {
          try {
            const inserted = await withFreshSession(state.sync.session, (s) =>
              client.insertSnapshot(s, extractSyncPayload(local))
            );
            outcome = { ok: true, revision: inserted.revision, action: 'created' };
            break;
          } catch (err) {
            // 两台设备同时首次同步触发 409：转为重试拉取合并
            if (err instanceof SupabaseSyncError && err.status === 409 && attempt === 0) {
              retried = true;
              continue;
            }
            throw err;
          }
        }
        const merged = mergeSnapshots(local, record.payload as Partial<SyncableLedgerPayload>);
        const updated = await withFreshSession(state.sync.session, (s) =>
          client.updateSnapshot(s, record.revision, extractSyncPayload(merged))
        );
        if (updated) {
          outcome = { ok: true, revision: updated.revision, action: retried ? 'retried' : 'updated' };
          // 网络往返期间本地可能有新改动：以当前最新快照再合并一次，避免丢失
          commitSnapshot(mergeSnapshots(state.snapshot, extractSyncPayload(merged)));
          break;
        }
        // 并发冲突：远端已被其他设备推进，重新拉取并重试一次
        retried = true;
        if (attempt === 1) {
          outcome = { ok: false, error: '云端数据正被其他设备更新，请稍后重试' };
        }
    }

      const result = outcome!;
      if (result.ok) {
        await commitSyncState({
          lastSyncedRevision: result.revision,
          lastSyncedAt: Date.now(),
        });
      }
      return result;
    } catch (err: any) {
      const message = err?.message ?? '同步失败';
      if (err instanceof SupabaseSyncError && err.unauthorized) {
        // 刷新也失败：登录态失效，需重新登录
        await commitSyncState({ session: null });
      }
      state = { ...state, syncError: message };
      emitChange();
      return { ok: false, error: message };
    } finally {
      syncing = false;
      state = { ...state, syncing: false };
      emitChange();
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
    commitSnapshot(createExpenseOrIncome(state.snapshot, input));
  },

  createTransfer(input: CreateTransferInput) {
    commitSnapshot(createTransfer(state.snapshot, input));
  },

  createRefund(input: CreateRefundInput) {
    commitSnapshot(createRefund(state.snapshot, input));
  },

  settleReimbursements(input: SettleReimbursementInput) {
    commitSnapshot(settleReimbursements(state.snapshot, input));
  },

  updateTransaction(input: UpdateTransactionInput) {
    commitSnapshot(updateTransaction(state.snapshot, input));
  },

  deleteTransaction(transactionId: string) {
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
    const merged: LedgerSnapshot = {
      ...normalized,
      cloudOcrConfig: normalized.cloudOcrConfig?.apiKey?.trim()
        ? normalized.cloudOcrConfig
        : existingCloudOcr,
    };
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
