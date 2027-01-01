import * as SQLite from 'expo-sqlite';
import { SyncState } from './types';
import { SyncStateStorage } from './syncStorageMemory';

/** 独立 SQLite 文件，彻底消除与主账本库 jianzhang_v1.db 的写锁竞争 */
const DB_NAME = 'jianzhang_sync_v1.db';
/** 旧版存放在主账本库的 device_sync_state 表中，首次读取时平滑迁移 */
const LEGACY_DB_NAME = 'jianzhang_v1.db';
const STATE_KEY = 'sync_state_v1';

/**
 * Native：独立 SQLite 文件 `jianzhang_sync_v1.db` 内的 `device_sync_state` 表（key/value）。
 * 与账本库物理隔离：既不会被 saveSnapshotSerial 清空，也不会与大事务写入竞争 SQLite 锁。
 */
class ExpoSQLiteSyncStateStorage implements SyncStateStorage {
  private dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  private getDb(): Promise<SQLite.SQLiteDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = (async () => {
        const db = await SQLite.openDatabaseAsync(DB_NAME);
        await db.execAsync(`
          PRAGMA journal_mode = WAL;
          PRAGMA busy_timeout = 5000;
          CREATE TABLE IF NOT EXISTS device_sync_state (
            key TEXT PRIMARY KEY NOT NULL,
            value TEXT
          );
        `);
        return db;
      })().catch((err) => {
        this.dbPromise = null;
        throw err;
      });
    }
    return this.dbPromise;
  }

  private async readLegacyValue(): Promise<string | null> {
    try {
      const legacyDb = await SQLite.openDatabaseAsync(LEGACY_DB_NAME);
      const row = await legacyDb.getFirstAsync<{ value: string | null }>(
        'SELECT value FROM device_sync_state WHERE key = ?',
        STATE_KEY
      );
      return row?.value ?? null;
    } catch {
      // 旧库不存在或无 device_sync_state 表时静默忽略
      return null;
    }
  }

  async load(): Promise<SyncState | null> {
    const db = await this.getDb();
    const row = await db.getFirstAsync<{ value: string | null }>(
      'SELECT value FROM device_sync_state WHERE key = ?',
      STATE_KEY
    );
    let raw = row?.value ?? null;
    if (!raw) {
      raw = await this.readLegacyValue();
      if (raw) {
        await db.runAsync(
          'INSERT OR REPLACE INTO device_sync_state (key, value) VALUES (?, ?)',
          STATE_KEY,
          raw
        );
      }
    }
    if (!raw) return null;
    try {
      return JSON.parse(raw) as SyncState;
    } catch {
      return null;
    }
  }

  async save(state: SyncState): Promise<void> {
    const run = this.writeQueue.then(async () => {
      const db = await this.getDb();
      await db.runAsync(
        'INSERT OR REPLACE INTO device_sync_state (key, value) VALUES (?, ?)',
        STATE_KEY,
        JSON.stringify(state)
      );
    });
    this.writeQueue = run.catch(() => {});
    await run;
  }
}

export function createSyncStateStorage(): SyncStateStorage {
  return new ExpoSQLiteSyncStateStorage();
}
