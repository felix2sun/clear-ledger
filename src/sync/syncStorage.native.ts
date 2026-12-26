import * as SQLite from 'expo-sqlite';
import { SyncState } from './types';
import { SyncStateStorage } from './syncStorageMemory';

/** 与账本共用同一数据库文件，但使用独立表，不会被 saveSnapshotSerial 的 DELETE 清空 */
const DB_NAME = 'jianzhang_v1.db';
const STATE_KEY = 'sync_state_v1';

/**
 * Native：SQLite 独立表 `device_sync_state`（key/value）。
 * 该表不在 saveSnapshotSerial 的事务删除范围内，因此账本重写、重置数据都不会丢失登录态与同步状态。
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

  async load(): Promise<SyncState | null> {
    const db = await this.getDb();
    const row = await db.getFirstAsync<{ value: string | null }>(
      'SELECT value FROM device_sync_state WHERE key = ?',
      STATE_KEY
    );
    if (!row?.value) return null;
    try {
      return JSON.parse(row.value) as SyncState;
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
