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
  deleteOrArchiveAccount,
  deleteTag,
  deleteTransaction,
  recalculateAccounts,
  resolveWritableLedgerId,
  saveCategory,
  SaveCategoryInput,
  saveTag,
  settleReimbursements,
  updateAccount,
  UpdateAccountInput,
  updateTransaction,
  validateAndNormalizeBackup,
} from '../engine/ledgerEngine';
import {
  deleteOrArchiveLedgerBook,
  deleteRecurringRule,
  ensureV3Collections,
  processDueRecurringRules,
  runRecurringRuleNow,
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

async function persistSnapshot(nextSnapshot: LedgerSnapshot) {
  try {
    await storage.saveSnapshot(nextSnapshot);
  } catch (err: any) {
    state = {
      ...state,
      error: err?.message ?? '保存数据到本地数据库失败',
    };
    emitChange();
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
          // 启动时自动扫描并补齐到期的周期记账规则
          const dueRes = processDueRecurringRules(base);
          if (dueRes.generatedCount > 0) {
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
          const fresh = createInitialSnapshot();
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
          snapshot: createInitialSnapshot(),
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

  archiveOrDeleteCategory(categoryId: string) {
    commitSnapshot(archiveOrDeleteCategory(state.snapshot, categoryId));
  },

  saveTag(input: { id?: string; name: string; color: string }) {
    commitSnapshot(saveTag(state.snapshot, input));
  },

  deleteTag(tagId: string) {
    commitSnapshot(deleteTag(state.snapshot, tagId));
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
    const payload: LedgerSnapshot = {
      ...state.snapshot,
      exportedAt: Date.now(),
    };
    return JSON.stringify(payload, null, 2);
  },

  importBackupJson(rawJson: string) {
    const normalized = validateAndNormalizeBackup(rawJson);
    commitSnapshot(normalized);
  },

  resetAllData() {
    const fresh = createInitialSnapshot();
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
