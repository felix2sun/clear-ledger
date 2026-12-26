/** 当前登录的 Supabase 会话（仅保存在设备本地，不同步到云端） */
export interface SyncSession {
  userId: string;
  email: string;
  accessToken: string;
  refreshToken: string;
  /** accessToken 过期时间戳（毫秒） */
  expiresAt: number;
}

/** 设备本地的同步配置与状态 */
export interface SyncState {
  supabaseUrl: string;
  supabaseAnonKey: string;
  session: SyncSession | null;
  /** 最近一次成功同步后的云端快照版本号；从未同步过为 null */
  lastSyncedRevision: number | null;
  /** 最近一次成功同步的本地时间戳（毫秒）；从未同步过为 null */
  lastSyncedAt: number | null;
  /** 启动时若已登录则自动同步一次 */
  autoSyncOnLaunch: boolean;
}

export const EMPTY_SYNC_STATE: SyncState = {
  supabaseUrl: '',
  supabaseAnonKey: '',
  session: null,
  lastSyncedRevision: null,
  lastSyncedAt: null,
  autoSyncOnLaunch: false,
};

export interface RemoteSnapshotRecord {
  userId: string;
  revision: number;
  payload: unknown;
  updatedAt: string | null;
}

export type SyncResult =
  | { ok: true; revision: number; action: 'created' | 'updated' | 'retried' }
  | { ok: false; error: string };
