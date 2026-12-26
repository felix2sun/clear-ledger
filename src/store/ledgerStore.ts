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

export interface LedgerStoreState {
  ready: boolean;
  snapshot: LedgerSnapshot;
  error: string | null;
  autoRecurringNotice: string | null;
}

const storage = createPlatformStorage();

let state: LedgerStoreState = {
  ready: false,
  snapshot: createInitialSnapshot(),
  error: null,
  autoRecurringNotice: null,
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
            ready: true,
            snapshot: fresh,
            error: null,
            autoRecurringNotice: null,
          };
        }
      } catch (err: any) {
        state = {
          ready: true,
          snapshot: ensureV3Collections(createInitialSnapshot()),
          error: err?.message ?? '读取本地账本失败，已使用默认账本初始化',
          autoRecurringNotice: null,
        };
      }
      emitChange();
    })();
    return initPromise;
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
    commitSnapshot(merged);
  },

  resetAllData() {
    const fresh = ensureV3Collections(createInitialSnapshot());
    commitSnapshot(fresh);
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
