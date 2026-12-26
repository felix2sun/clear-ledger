import { SyncState } from './types';
import { InMemorySyncStateStorage, SyncStateStorage } from './syncStorageMemory';

/** 独立于账本快照的 localStorage key，避免被整体覆盖或清除 */
const STORAGE_KEY = 'jianzhang_sync_state_v1';

class WebLocalStorageSyncStateStorage implements SyncStateStorage {
  private fallback = new InMemorySyncStateStorage();

  async load(): Promise<SyncState | null> {
    try {
      if (typeof globalThis.localStorage === 'undefined') {
        return this.fallback.load();
      }
      const raw = globalThis.localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      return JSON.parse(raw) as SyncState;
    } catch {
      return this.fallback.load();
    }
  }

  async save(state: SyncState): Promise<void> {
    try {
      if (typeof globalThis.localStorage === 'undefined') {
        await this.fallback.save(state);
        return;
      }
      globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      await this.fallback.save(state);
    }
  }
}

export function createSyncStateStorage(): SyncStateStorage {
  return new WebLocalStorageSyncStateStorage();
}
