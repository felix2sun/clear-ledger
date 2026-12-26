import { InMemoryStorageAdapter, LedgerStorageAdapter } from './types';

export function createPlatformStorage(): LedgerStorageAdapter {
  return new InMemoryStorageAdapter();
}
