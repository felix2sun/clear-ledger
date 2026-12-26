import { LedgerSnapshot } from '../types/ledger';

export interface LedgerStorageAdapter {
  loadSnapshot(): Promise<LedgerSnapshot | null>;
  saveSnapshot(snapshot: LedgerSnapshot): Promise<void>;
}

export class InMemoryStorageAdapter implements LedgerStorageAdapter {
  private snapshot: LedgerSnapshot | null = null;

  async loadSnapshot(): Promise<LedgerSnapshot | null> {
    return this.snapshot ? JSON.parse(JSON.stringify(this.snapshot)) : null;
  }

  async saveSnapshot(snapshot: LedgerSnapshot): Promise<void> {
    this.snapshot = JSON.parse(JSON.stringify(snapshot));
  }
}
