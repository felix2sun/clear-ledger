import { SyncState } from './types';

export interface SyncStateStorage {
  load(): Promise<SyncState | null>;
  save(state: SyncState): Promise<void>;
}

/** 内存实现：node:test 与无持久化存储环境的回退 */
export class InMemorySyncStateStorage implements SyncStateStorage {
  private state: SyncState | null = null;

  async load(): Promise<SyncState | null> {
    return this.state ? { ...this.state } : null;
  }

  async save(state: SyncState): Promise<void> {
    this.state = { ...state };
  }
}
