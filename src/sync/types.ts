/** 当前登录的 Supabase 会话（仅保存在设备本地，不同步到云端） */
export interface SyncSession {
  userId: string;
  email: string;
  accessToken: string;
  refreshToken: string;
  /** accessToken 过期时间戳（毫秒） */
  expiresAt: number;
}

/** V2 关系表增量同步中按服务端 server_updated_at 游标拉取的表 */
export const SYNC_TABLE_NAMES = [
  'ledgers',
  'ledger_members',
  'accounts',
  'categories',
  'tags',
  'merchants',
  'recurring_rules',
  'budgets',
  'transactions',
  'reimbursement_items',
  'user_sync_meta',
] as const;

export type SyncTableName = (typeof SYNC_TABLE_NAMES)[number];

/** 设备本地的同步配置与状态 */
export interface SyncState {
  supabaseUrl: string;
  supabaseAnonKey: string;
  session: SyncSession | null;
  /** 最近一次成功同步后的云端快照版本号（仅 Phase 1 整包同步使用）；从未同步过为 null */
  lastSyncedRevision: number | null;
  /** 最近一次成功同步的本地时间戳（毫秒）；从未同步过为 null */
  lastSyncedAt: number | null;
  /** 启动时若已登录则自动同步一次 */
  autoSyncOnLaunch: boolean;
  /** 同步协议版本：1 = 旧整包快照，2 = 关系表增量同步（升级后默认启用 2） */
  syncProtocolVersion?: 1 | 2;
  /** 最近一次登录并认领本地数据的 userId，用于切换账号防串号；退出登录后仍保留 */
  lastOwnerUserId?: string | null;
  /** 本机昵称（用于共享账本展示记账人） */
  displayName?: string;
  /** 每张表的服务端增量游标（ISO timestamptz，取上次拉取到的最大 server_updated_at） */
  tableCursors?: Partial<Record<SyncTableName, string>>;
  /** 上次成功推送的本地时间戳（毫秒），用于筛出本次待推送的脏实体 */
  lastPushedAt?: number | null;
  /** 上次与云端达成一致的 user_sync_meta 摘要（account_types / merchantCategoryMap 等整行字段的 LWW 依据） */
  lastSyncedMetaHash?: string | null;
  /** 上次已同步到云端 profiles 的昵称，未变化时跳过冗余 Upsert */
  lastSyncedDisplayName?: string | null;
}

export const EMPTY_SYNC_STATE: SyncState = {
  supabaseUrl: '',
  supabaseAnonKey: '',
  session: null,
  lastSyncedRevision: null,
  lastSyncedAt: null,
  autoSyncOnLaunch: false,
  syncProtocolVersion: 2,
};

export interface RemoteSnapshotRecord {
  userId: string;
  revision: number;
  payload: unknown;
  updatedAt: string | null;
}

export interface SyncStats {
  /** 本次拉取到的远端行数 */
  pulled: number;
  /** 本次推送的行数 */
  pushed: number;
  /** 本次推送的软删除数 */
  deleted: number;
  /** 是否在本次同步中完成了 Phase 1 ➔ Phase 2 的一次性迁移 */
  migrated: boolean;
}

export type SyncResult =
  | {
      ok: true;
      /** Phase 1 整包同步的云端版本号；V2 关系表同步没有版本号，为 null */
      revision: number | null;
      action: 'created' | 'updated' | 'retried' | 'migrated' | 'incremental';
      stats?: SyncStats;
    }
  | { ok: false; error: string };
