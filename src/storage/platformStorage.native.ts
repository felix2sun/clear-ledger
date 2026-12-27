import * as SQLite from 'expo-sqlite';
import { buildDefaultLedgers } from '../constants/seed';
import {
  Account,
  BudgetRule,
  Category,
  DEFAULT_LEDGER_ID,
  LedgerBook,
  LedgerSnapshot,
  RecurringRule,
  ReimbursementItem,
  Tag,
  Transaction,
} from '../types/ledger';
import { LedgerStorageAdapter } from './types';

const DB_NAME = 'jianzhang_v1.db';

class ExpoSQLiteStorageAdapter implements LedgerStorageAdapter {
  private dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;
  /** 串行化所有 SQLite 写入，避免并发 saveSnapshot 互相穿插进同一个 withTransactionAsync 触发 UNIQUE 冲突 */
  private writeQueue: Promise<void> = Promise.resolve();

  private async getDb(): Promise<SQLite.SQLiteDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = this.initDb();
    }
    return this.dbPromise;
  }

  private async initDb(): Promise<SQLite.SQLiteDatabase> {
    const db = await SQLite.openDatabaseAsync(DB_NAME);
    await db.execAsync(`
      PRAGMA journal_mode = WAL;

      CREATE TABLE IF NOT EXISTS app_meta (
        key TEXT PRIMARY KEY NOT NULL,
        value TEXT
      );

      CREATE TABLE IF NOT EXISTS ledgers (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        icon TEXT NOT NULL,
        color TEXT NOT NULL,
        is_default INTEGER NOT NULL,
        is_archived INTEGER NOT NULL,
        sort_order INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        owner_id TEXT,
        is_shared INTEGER NOT NULL DEFAULT 0,
        my_role TEXT
      );

      CREATE TABLE IF NOT EXISTS budgets (
        id TEXT PRIMARY KEY NOT NULL,
        ledger_id TEXT NOT NULL,
        primary_category_id TEXT,
        monthly_limit INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        owner_id TEXT
      );

      CREATE TABLE IF NOT EXISTS recurring_rules (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        ledger_id TEXT NOT NULL,
        type TEXT NOT NULL,
        amount INTEGER NOT NULL,
        fee_amount INTEGER NOT NULL,
        account_id TEXT NOT NULL,
        to_account_id TEXT,
        category_id TEXT,
        tag_ids_json TEXT NOT NULL,
        note TEXT NOT NULL,
        frequency TEXT NOT NULL,
        next_run_at INTEGER NOT NULL,
        last_run_at INTEGER,
        enabled INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        owner_id TEXT
      );

      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        sub_type TEXT NOT NULL,
        initial_balance INTEGER NOT NULL,
        current_balance INTEGER NOT NULL,
        currency TEXT NOT NULL,
        icon TEXT NOT NULL,
        color TEXT NOT NULL,
        include_in_net_worth INTEGER NOT NULL,
        is_archived INTEGER NOT NULL,
        is_hidden INTEGER NOT NULL DEFAULT 0,
        billing_day INTEGER,
        repayment_day INTEGER,
        sort_order INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        owner_id TEXT
      );

      CREATE TABLE IF NOT EXISTS categories (
        id TEXT PRIMARY KEY NOT NULL,
        parent_id TEXT,
        type TEXT NOT NULL,
        name TEXT NOT NULL,
        icon TEXT NOT NULL,
        color TEXT NOT NULL,
        is_system INTEGER NOT NULL,
        system_key TEXT,
        is_archived INTEGER NOT NULL,
        sort_order INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        owner_id TEXT
      );

      CREATE TABLE IF NOT EXISTS tags (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        color TEXT NOT NULL,
        is_archived INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        owner_id TEXT
      );

      CREATE TABLE IF NOT EXISTS transactions (
        id TEXT PRIMARY KEY NOT NULL,
        ledger_id TEXT NOT NULL DEFAULT 'ledger_default',
        type TEXT NOT NULL,
        amount INTEGER NOT NULL,
        fee_amount INTEGER NOT NULL,
        account_id TEXT NOT NULL,
        to_account_id TEXT,
        category_id TEXT,
        parent_transaction_id TEXT,
        reimbursable_status TEXT NOT NULL,
        currency TEXT NOT NULL,
        occurred_at INTEGER NOT NULL,
        merchant TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL,
        external_ref TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        owner_id TEXT,
        created_by TEXT,
        created_by_name TEXT NOT NULL DEFAULT '',
        account_label TEXT NOT NULL DEFAULT '',
        to_account_label TEXT NOT NULL DEFAULT '',
        category_label TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS transaction_tags (
        transaction_id TEXT NOT NULL,
        tag_id TEXT NOT NULL,
        PRIMARY KEY (transaction_id, tag_id)
      );

      CREATE TABLE IF NOT EXISTS reimbursement_items (
        settlement_transaction_id TEXT NOT NULL,
        expense_transaction_id TEXT NOT NULL,
        allocated_amount INTEGER NOT NULL,
        PRIMARY KEY (settlement_transaction_id, expense_transaction_id)
      );

      CREATE INDEX IF NOT EXISTS idx_tx_occurred_at ON transactions(occurred_at DESC);
      CREATE INDEX IF NOT EXISTS idx_tx_account_id ON transactions(account_id);
      CREATE INDEX IF NOT EXISTS idx_tx_parent_id ON transactions(parent_transaction_id);
    `);

    // V1/V2 存量表平滑补列（列已存在时忽略异常）
    try {
      await db.execAsync(
        "ALTER TABLE transactions ADD COLUMN ledger_id TEXT NOT NULL DEFAULT 'ledger_default';"
      );
    } catch {
      // already migrated
    }
    try {
      await db.execAsync('ALTER TABLE transactions ADD COLUMN external_ref TEXT;');
    } catch {
      // already migrated
    }
    try {
      await db.execAsync('ALTER TABLE accounts ADD COLUMN is_hidden INTEGER NOT NULL DEFAULT 0;');
    } catch {
      // already migrated
    }
    try {
      await db.execAsync('ALTER TABLE accounts ADD COLUMN billing_day INTEGER;');
    } catch {
      // already migrated
    }
    try {
      await db.execAsync('ALTER TABLE accounts ADD COLUMN repayment_day INTEGER;');
    } catch {
      // already migrated
    }
    try {
      await db.execAsync("ALTER TABLE transactions ADD COLUMN merchant TEXT NOT NULL DEFAULT '';");
    } catch {
      // already migrated
    }

    // V2 云同步（登录认领 / 共享账本）：归属人、记账人与展示快照列，旧数据无损升级
    const addColumn = async (sql: string) => {
      try {
        await db.execAsync(sql);
      } catch {
        // already migrated
      }
    };
    await addColumn('ALTER TABLE ledgers ADD COLUMN owner_id TEXT;');
    await addColumn('ALTER TABLE ledgers ADD COLUMN is_shared INTEGER NOT NULL DEFAULT 0;');
    await addColumn('ALTER TABLE ledgers ADD COLUMN my_role TEXT;');
    await addColumn('ALTER TABLE accounts ADD COLUMN owner_id TEXT;');
    await addColumn('ALTER TABLE categories ADD COLUMN owner_id TEXT;');
    await addColumn('ALTER TABLE tags ADD COLUMN owner_id TEXT;');
    await addColumn('ALTER TABLE budgets ADD COLUMN owner_id TEXT;');
    await addColumn('ALTER TABLE recurring_rules ADD COLUMN owner_id TEXT;');
    await addColumn('ALTER TABLE transactions ADD COLUMN owner_id TEXT;');
    await addColumn('ALTER TABLE transactions ADD COLUMN created_by TEXT;');
    await addColumn("ALTER TABLE transactions ADD COLUMN created_by_name TEXT NOT NULL DEFAULT '';");
    await addColumn("ALTER TABLE transactions ADD COLUMN account_label TEXT NOT NULL DEFAULT '';");
    await addColumn("ALTER TABLE transactions ADD COLUMN to_account_label TEXT NOT NULL DEFAULT '';");
    await addColumn("ALTER TABLE transactions ADD COLUMN category_label TEXT NOT NULL DEFAULT '';");

    return db;
  }

  async loadSnapshot(): Promise<LedgerSnapshot | null> {
    const db = await this.getDb();
    const countRow = await db.getFirstAsync<{ cnt: number }>('SELECT COUNT(*) as cnt FROM accounts');
    const catCountRow = await db.getFirstAsync<{ cnt: number }>(
      'SELECT COUNT(*) as cnt FROM categories'
    );
    if ((!countRow || countRow.cnt === 0) && (!catCountRow || catCountRow.cnt === 0)) {
      return null;
    }

    const metaRows = await db.getAllAsync<{ key: string; value: string | null }>(
      'SELECT key, value FROM app_meta'
    );
    const metaMap = new Map<string, string | null>();
    for (const r of metaRows) {
      metaMap.set(r.key, r.value);
    }

    let merchantCategoryMap: Record<string, string> = {};
    const rawMerchantMap = metaMap.get('merchant_category_map');
    if (rawMerchantMap) {
      try {
        merchantCategoryMap = JSON.parse(rawMerchantMap);
      } catch {
        merchantCategoryMap = {};
      }
    }

    let accountTypes: LedgerSnapshot['accountTypes'] = undefined;
    const rawAccountTypes = metaMap.get('account_types');
    if (rawAccountTypes) {
      try {
        accountTypes = JSON.parse(rawAccountTypes);
      } catch {
        accountTypes = undefined;
      }
    }
    const transferCategoriesSeeded = metaMap.get('transfer_categories_seeded') === '1';
    const expenseCategoriesV2Synced = metaMap.get('expense_categories_v2_synced') === '1';

    let merchants: LedgerSnapshot['merchants'] = [];
    const rawMerchants = metaMap.get('merchants');
    if (rawMerchants) {
      try {
        merchants = JSON.parse(rawMerchants);
      } catch {
        merchants = [];
      }
    }

    let tombstones: LedgerSnapshot['tombstones'] = {};
    const rawTombstones = metaMap.get('tombstones');
    if (rawTombstones) {
      try {
        tombstones = JSON.parse(rawTombstones);
      } catch {
        tombstones = {};
      }
    }

    let cloudOcrConfig: LedgerSnapshot['cloudOcrConfig'] = undefined;
    const rawCloudCfg = metaMap.get('cloud_ocr_config');
    if (rawCloudCfg) {
      try {
        cloudOcrConfig = JSON.parse(rawCloudCfg);
      } catch {
        cloudOcrConfig = undefined;
      }
    }

    let ledgerMembers: LedgerSnapshot['ledgerMembers'] = undefined;
    const rawLedgerMembers = metaMap.get('ledger_members');
    if (rawLedgerMembers) {
      try {
        const parsedMembers = JSON.parse(rawLedgerMembers);
        ledgerMembers = Array.isArray(parsedMembers) ? parsedMembers : undefined;
      } catch {
        ledgerMembers = undefined;
      }
    }

    const ledgerRows = await db.getAllAsync<any>(
      'SELECT * FROM ledgers ORDER BY sort_order ASC, created_at ASC'
    );
    const budgetRows = await db.getAllAsync<any>('SELECT * FROM budgets');
    const recurringRows = await db.getAllAsync<any>(
      'SELECT * FROM recurring_rules ORDER BY created_at ASC'
    );

    const accountRows = await db.getAllAsync<any>(
      'SELECT * FROM accounts ORDER BY sort_order ASC, created_at ASC'
    );
    const categoryRows = await db.getAllAsync<any>(
      'SELECT * FROM categories ORDER BY sort_order ASC, created_at ASC'
    );
    const tagRows = await db.getAllAsync<any>('SELECT * FROM tags ORDER BY created_at ASC');
    const txRows = await db.getAllAsync<any>(
      'SELECT * FROM transactions ORDER BY occurred_at DESC, created_at DESC'
    );
    const txTagRows = await db.getAllAsync<{ transaction_id: string; tag_id: string }>(
      'SELECT transaction_id, tag_id FROM transaction_tags'
    );
    const reimbRows = await db.getAllAsync<any>('SELECT * FROM reimbursement_items');

    const tagMap = new Map<string, string[]>();
    for (const row of txTagRows) {
      const list = tagMap.get(row.transaction_id) ?? [];
      list.push(row.tag_id);
      tagMap.set(row.transaction_id, list);
    }

    const ledgers: LedgerBook[] =
      ledgerRows.length > 0
        ? ledgerRows.map((r) => ({
            id: r.id,
            name: r.name,
            icon: r.icon,
            color: r.color,
            isDefault: Boolean(r.is_default),
            isArchived: Boolean(r.is_archived),
            sortOrder: r.sort_order,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
            ownerId: r.owner_id ?? undefined,
            isShared: Boolean(r.is_shared),
            myRole: r.my_role ?? undefined,
          }))
        : buildDefaultLedgers();

    const budgets: BudgetRule[] = budgetRows.map((r) => ({
      id: r.id,
      ledgerId: r.ledger_id,
      primaryCategoryId: r.primary_category_id ?? null,
      monthlyLimit: r.monthly_limit,
      updatedAt: r.updated_at,
      ownerId: r.owner_id ?? undefined,
    }));

    const recurringRules: RecurringRule[] = recurringRows.map((r) => {
      let tagIds: string[] = [];
      try {
        tagIds = JSON.parse(r.tag_ids_json || '[]');
      } catch {
        tagIds = [];
      }
      return {
        id: r.id,
        name: r.name,
        ledgerId: r.ledger_id,
        type: r.type,
        amount: r.amount,
        feeAmount: r.fee_amount,
        accountId: r.account_id,
        toAccountId: r.to_account_id ?? null,
        categoryId: r.category_id ?? null,
        tagIds,
        note: r.note,
        frequency: r.frequency,
        nextRunAt: r.next_run_at,
        lastRunAt: r.last_run_at ?? null,
        enabled: Boolean(r.enabled),
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        ownerId: r.owner_id ?? undefined,
      };
    });

    const accounts: Account[] = accountRows.map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      subType: r.sub_type,
      initialBalance: r.initial_balance,
      currentBalance: r.current_balance,
      currency: r.currency,
      icon: r.icon,
      color: r.color,
      includeInNetWorth: Boolean(r.include_in_net_worth),
      isArchived: Boolean(r.is_archived),
      isHidden: Boolean(r.is_hidden),
      billingDay: r.billing_day ?? null,
      repaymentDay: r.repayment_day ?? null,
      sortOrder: r.sort_order,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      ownerId: r.owner_id ?? undefined,
    }));

    const categories: Category[] = categoryRows.map((r) => ({
      id: r.id,
      parentId: r.parent_id ?? null,
      type: r.type,
      name: r.name,
      icon: r.icon,
      color: r.color,
      isSystem: Boolean(r.is_system),
      systemKey: r.system_key ?? null,
      isArchived: Boolean(r.is_archived),
      sortOrder: r.sort_order,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      ownerId: r.owner_id ?? undefined,
    }));

    const tags: Tag[] = tagRows.map((r) => ({
      id: r.id,
      name: r.name,
      color: r.color,
      isArchived: Boolean(r.is_archived),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      ownerId: r.owner_id ?? undefined,
    }));

    const transactions: Transaction[] = txRows.map((r) => ({
      id: r.id,
      ledgerId: r.ledger_id || DEFAULT_LEDGER_ID,
      type: r.type,
      amount: r.amount,
      feeAmount: r.fee_amount,
      accountId: r.account_id,
      toAccountId: r.to_account_id ?? null,
      categoryId: r.category_id ?? null,
      parentTransactionId: r.parent_transaction_id ?? null,
      reimbursableStatus: r.reimbursable_status,
      currency: r.currency,
      occurredAt: r.occurred_at,
      merchant: r.merchant ?? '',
      note: r.note,
      tagIds: tagMap.get(r.id) ?? [],
      externalRef: r.external_ref ?? null,
      ownerId: r.owner_id ?? undefined,
      createdBy: r.created_by ?? undefined,
      createdByName: r.created_by_name ?? '',
      accountLabel: r.account_label ?? '',
      toAccountLabel: r.to_account_label ?? '',
      categoryLabel: r.category_label ?? '',
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));

    const reimbursementItems: ReimbursementItem[] = reimbRows.map((r) => ({
      settlementTransactionId: r.settlement_transaction_id,
      expenseTransactionId: r.expense_transaction_id,
      allocatedAmount: r.allocated_amount,
    }));

    return {
      version: 3,
      exportedAt: Date.now(),
      lastUsedAccountId: metaMap.get('last_used_account_id') ?? null,
      activeLedgerId: metaMap.get('active_ledger_id') ?? DEFAULT_LEDGER_ID,
      ledgers,
      budgets,
      recurringRules,
      accounts,
      categories,
      tags,
      merchants,
      transactions,
      reimbursementItems,
      ledgerMembers,
      tombstones,
      merchantCategoryMap,
      cloudOcrConfig,
      accountTypes,
      transferCategoriesSeeded,
      expenseCategoriesV2Synced,
    };
  }

  async saveSnapshot(snapshot: LedgerSnapshot): Promise<void> {
    const run = this.writeQueue.then(() => this.saveSnapshotSerial(snapshot));
    // 无论成功或失败都推进队列，避免某次失败永久卡死后续写入
    this.writeQueue = run.catch(() => {});
    return run;
  }

  private async saveSnapshotSerial(snapshot: LedgerSnapshot): Promise<void> {
    const db = await this.getDb();
    await db.withTransactionAsync(async () => {
      await db.runAsync('DELETE FROM app_meta');
      await db.runAsync('DELETE FROM ledgers');
      await db.runAsync('DELETE FROM budgets');
      await db.runAsync('DELETE FROM recurring_rules');
      await db.runAsync('DELETE FROM accounts');
      await db.runAsync('DELETE FROM categories');
      await db.runAsync('DELETE FROM tags');
      await db.runAsync('DELETE FROM transaction_tags');
      await db.runAsync('DELETE FROM reimbursement_items');
      await db.runAsync('DELETE FROM transactions');

      if (snapshot.lastUsedAccountId) {
        await db.runAsync(
          'INSERT INTO app_meta (key, value) VALUES (?, ?)',
          'last_used_account_id',
          snapshot.lastUsedAccountId
        );
      }
      if (snapshot.activeLedgerId) {
        await db.runAsync(
          'INSERT INTO app_meta (key, value) VALUES (?, ?)',
          'active_ledger_id',
          snapshot.activeLedgerId
        );
      }
      if (snapshot.merchantCategoryMap && Object.keys(snapshot.merchantCategoryMap).length > 0) {
        await db.runAsync(
          'INSERT INTO app_meta (key, value) VALUES (?, ?)',
          'merchant_category_map',
          JSON.stringify(snapshot.merchantCategoryMap)
        );
      }
      if (snapshot.accountTypes && snapshot.accountTypes.length > 0) {
        await db.runAsync(
          'INSERT INTO app_meta (key, value) VALUES (?, ?)',
          'account_types',
          JSON.stringify(snapshot.accountTypes)
        );
      }
      if (snapshot.transferCategoriesSeeded) {
        await db.runAsync(
          'INSERT INTO app_meta (key, value) VALUES (?, ?)',
          'transfer_categories_seeded',
          '1'
        );
      }
      if (snapshot.expenseCategoriesV2Synced) {
        await db.runAsync(
          'INSERT INTO app_meta (key, value) VALUES (?, ?)',
          'expense_categories_v2_synced',
          '1'
        );
      }
      if (snapshot.merchants && snapshot.merchants.length > 0) {
        await db.runAsync(
          'INSERT INTO app_meta (key, value) VALUES (?, ?)',
          'merchants',
          JSON.stringify(snapshot.merchants)
        );
      }
      if (snapshot.tombstones && Object.keys(snapshot.tombstones).length > 0) {
        await db.runAsync(
          'INSERT INTO app_meta (key, value) VALUES (?, ?)',
          'tombstones',
          JSON.stringify(snapshot.tombstones)
        );
      }
      if (snapshot.cloudOcrConfig) {
        await db.runAsync(
          'INSERT INTO app_meta (key, value) VALUES (?, ?)',
          'cloud_ocr_config',
          JSON.stringify(snapshot.cloudOcrConfig)
        );
      }
      if (snapshot.ledgerMembers && snapshot.ledgerMembers.length > 0) {
        await db.runAsync(
          'INSERT INTO app_meta (key, value) VALUES (?, ?)',
          'ledger_members',
          JSON.stringify(snapshot.ledgerMembers)
        );
      }

      for (const l of snapshot.ledgers ?? buildDefaultLedgers()) {
        await db.runAsync(
          `INSERT INTO ledgers (
            id, name, icon, color, is_default, is_archived, sort_order, created_at, updated_at,
            owner_id, is_shared, my_role
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          l.id,
          l.name,
          l.icon,
          l.color,
          l.isDefault ? 1 : 0,
          l.isArchived ? 1 : 0,
          l.sortOrder,
          l.createdAt,
          l.updatedAt,
          l.ownerId ?? null,
          l.isShared ? 1 : 0,
          l.myRole ?? null
        );
      }

      for (const b of snapshot.budgets ?? []) {
        await db.runAsync(
          `INSERT INTO budgets (id, ledger_id, primary_category_id, monthly_limit, updated_at, owner_id)
           VALUES (?, ?, ?, ?, ?, ?)`,
          b.id,
          b.ledgerId,
          b.primaryCategoryId,
          b.monthlyLimit,
          b.updatedAt,
          b.ownerId ?? null
        );
      }

      for (const r of snapshot.recurringRules ?? []) {
        await db.runAsync(
          `INSERT INTO recurring_rules (
            id, name, ledger_id, type, amount, fee_amount, account_id, to_account_id,
            category_id, tag_ids_json, note, frequency, next_run_at, last_run_at, enabled, created_at, updated_at,
            owner_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          r.id,
          r.name,
          r.ledgerId,
          r.type,
          r.amount,
          r.feeAmount,
          r.accountId,
          r.toAccountId,
          r.categoryId,
          JSON.stringify(r.tagIds ?? []),
          r.note,
          r.frequency,
          r.nextRunAt,
          r.lastRunAt,
          r.enabled ? 1 : 0,
          r.createdAt,
          r.updatedAt,
          r.ownerId ?? null
        );
      }

      for (const a of snapshot.accounts) {
        await db.runAsync(
          `INSERT INTO accounts (
            id, name, kind, sub_type, initial_balance, current_balance,
            currency, icon, color, include_in_net_worth, is_archived,
            is_hidden, billing_day, repayment_day, sort_order, created_at, updated_at, owner_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          a.id,
          a.name,
          a.kind,
          a.subType,
          a.initialBalance,
          a.currentBalance,
          a.currency,
          a.icon,
          a.color,
          a.includeInNetWorth ? 1 : 0,
          a.isArchived ? 1 : 0,
          a.isHidden ? 1 : 0,
          a.billingDay ?? null,
          a.repaymentDay ?? null,
          a.sortOrder,
          a.createdAt,
          a.updatedAt,
          a.ownerId ?? null
        );
      }

      for (const c of snapshot.categories) {
        await db.runAsync(
          `INSERT OR REPLACE INTO categories (
            id, parent_id, type, name, icon, color, is_system, system_key, is_archived, sort_order, created_at, updated_at,
            owner_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          c.id,
          c.parentId,
          c.type,
          c.name,
          c.icon,
          c.color,
          c.isSystem ? 1 : 0,
          c.systemKey ?? null,
          c.isArchived ? 1 : 0,
          c.sortOrder,
          c.createdAt,
          c.updatedAt,
          c.ownerId ?? null
        );
      }

      for (const t of snapshot.tags) {
        await db.runAsync(
          `INSERT INTO tags (id, name, color, is_archived, created_at, updated_at, owner_id)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          t.id,
          t.name,
          t.color,
          t.isArchived ? 1 : 0,
          t.createdAt,
          t.updatedAt,
          t.ownerId ?? null
        );
      }

      for (const tx of snapshot.transactions) {
        await db.runAsync(
          `INSERT INTO transactions (
            id, ledger_id, type, amount, fee_amount, account_id, to_account_id, category_id,
            parent_transaction_id, reimbursable_status, currency, occurred_at, merchant, note, external_ref, created_at, updated_at,
            owner_id, created_by, created_by_name, account_label, to_account_label, category_label
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          tx.id,
          tx.ledgerId || DEFAULT_LEDGER_ID,
          tx.type,
          tx.amount,
          tx.feeAmount,
          tx.accountId,
          tx.toAccountId,
          tx.categoryId,
          tx.parentTransactionId,
          tx.reimbursableStatus,
          tx.currency,
          tx.occurredAt,
          tx.merchant ?? '',
          tx.note,
          tx.externalRef ?? null,
          tx.createdAt,
          tx.updatedAt,
          tx.ownerId ?? null,
          tx.createdBy ?? null,
          tx.createdByName ?? '',
          tx.accountLabel ?? '',
          tx.toAccountLabel ?? '',
          tx.categoryLabel ?? ''
        );

        for (const tagId of tx.tagIds) {
          await db.runAsync(
            'INSERT INTO transaction_tags (transaction_id, tag_id) VALUES (?, ?)',
            tx.id,
            tagId
          );
        }
      }

      for (const item of snapshot.reimbursementItems) {
        await db.runAsync(
          `INSERT INTO reimbursement_items (settlement_transaction_id, expense_transaction_id, allocated_amount)
           VALUES (?, ?, ?)`,
          item.settlementTransactionId,
          item.expenseTransactionId,
          item.allocatedAmount
        );
      }
    });
  }
}

export function createPlatformStorage(): LedgerStorageAdapter {
  return new ExpoSQLiteStorageAdapter();
}
