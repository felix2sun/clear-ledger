/**
 * 同步凭证与状态（Supabase 地址、Anon Key、会话、最近同步版本等）的持久化。
 * 按平台解析到 syncStorage.native.ts（SQLite 独立表）或 syncStorage.web.ts（独立 localStorage key）；
 * 无存储环境（如 node:test）回退到内存实现。
 */
import { InMemorySyncStateStorage } from './syncStorageMemory';

export * from './syncStorageMemory';

export function createSyncStateStorage(): InMemorySyncStateStorage {
  return new InMemorySyncStateStorage();
}
