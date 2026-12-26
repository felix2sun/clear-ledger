import { LedgerSnapshot } from '../types/ledger';
import { InMemoryStorageAdapter, LedgerStorageAdapter } from './types';

const STORAGE_KEY = 'jianzhang_ledger_snapshot_v1';

class WebLocalStorageAdapter implements LedgerStorageAdapter {
  private fallback = new InMemoryStorageAdapter();

  async loadSnapshot(): Promise<LedgerSnapshot | null> {
    try {
      if (typeof globalThis.localStorage === 'undefined') {
        return this.fallback.loadSnapshot();
      }
      const raw = globalThis.localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      return JSON.parse(raw) as LedgerSnapshot;
    } catch {
      return this.fallback.loadSnapshot();
    }
  }

  async saveSnapshot(snapshot: LedgerSnapshot): Promise<void> {
    try {
      if (typeof globalThis.localStorage === 'undefined') {
        await this.fallback.saveSnapshot(snapshot);
        return;
      }
      globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
    } catch {
      await this.fallback.saveSnapshot(snapshot);
    }
  }
}

export function createPlatformStorage(): LedgerStorageAdapter {
  return new WebLocalStorageAdapter();
}
