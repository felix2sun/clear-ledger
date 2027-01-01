/**
 * Supabase 同步客户端：不依赖 supabase-js，直接用 fetch 调用 GoTrue Auth REST 与 PostgREST。
 * 全端（Expo Go / iOS / Android / Web / node:test）零原生依赖。
 */
import { SyncableLedgerPayload } from '../engine/syncEngine';
import { RemoteSnapshotRecord, SyncSession } from './types';

export interface SupabaseConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
}

/** 统一的同步接口错误：status 为 HTTP 状态码，0 表示网络错误 */
export class SupabaseSyncError extends Error {
  status: number;
  /** 401：会话失效，需要刷新 token 或重新登录 */
  unauthorized: boolean;

  constructor(message: string, status = 0) {
    super(message);
    this.name = 'SupabaseSyncError';
    this.status = status;
    this.unauthorized = status === 401;
  }
}

export type AuthResult =
  | { ok: true; session: SyncSession }
  | { ok: false; error: string };

function normalizeProjectUrl(url: string): string {
  return url
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/rest\/v1$/i, '');
}

/** 解析有效配置：优先 App 内配置，其次环境变量；两者皆无时返回 null */
export function resolveSupabaseConfig(overrides?: Partial<SupabaseConfig> | null): SupabaseConfig | null {
  const url = (
    overrides?.supabaseUrl ||
    process.env.EXPO_PUBLIC_SUPABASE_URL ||
    ''
  ).trim();
  const anonKey = (
    overrides?.supabaseAnonKey ||
    process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ||
    ''
  ).trim();
  if (!url || !anonKey) return null;
  return { supabaseUrl: url, supabaseAnonKey: anonKey };
}

/** 把 GoTrue / PostgREST 的错误体转成中文可读信息 */
function describeDataError(action: string, status: number, body: any): string {
  if (status === 401) return '登录已过期，请重新登录';
  if (status === 409) return '云端数据已存在，请重新同步';
  const detail: string = body?.message || body?.error_description || body?.error || '';
  return detail ? `${action}（HTTP ${status}：${detail}）` : `${action}（HTTP ${status}）`;
}
function describeAuthError(status: number, body: any): string {
  const rawMsg: string = body?.error_description || body?.msg || body?.message || body?.error || '';
  const lower = rawMsg.toLowerCase();
  if (status === 400) {
    if (lower.includes('invalid') || lower.includes('credentials')) return '邮箱或密码不正确';
    if (lower.includes('refresh') && lower.includes('not found')) return '登录已过期，请重新登录';
    return '请求参数无效，请检查邮箱与密码格式';
  }
  if (status === 422) return '该邮箱已注册，请直接登录';
  if (status === 429) return '操作过于频繁，请稍后再试';
  if (status === 401) return '登录已过期，请重新登录';
  if (status >= 500) return '云端服务暂时不可用，请稍后再试';
  return rawMsg ? `云端返回错误：${rawMsg}` : `请求失败（HTTP ${status}）`;
}

async function parseJson(res: Response): Promise<any> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function toSession(raw: any): SyncSession {
  const accessToken: string = raw?.access_token;
  const refreshToken: string = raw?.refresh_token;
  const userId: string = raw?.user?.id;
  if (!accessToken || !refreshToken || !userId) {
    throw new SupabaseSyncError('云端返回的会话数据不完整');
  }
  const expiresIn = Number(raw?.expires_in);
  return {
    userId,
    email: raw?.user?.email ?? '',
    accessToken,
    refreshToken,
    expiresAt: Date.now() + (Number.isFinite(expiresIn) ? expiresIn : 3600) * 1000,
  };
}

/** 单次 HTTP 请求超时时间（毫秒），防止弱网/跨境请求无限卡在「同步中」 */
export const REQUEST_TIMEOUT_MS = 20_000;

async function safeFetch(url: string, init: RequestInit): Promise<Response> {
  const ownController =
    !init.signal && typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ownController
    ? setTimeout(() => ownController.abort(), REQUEST_TIMEOUT_MS)
    : null;
  try {
    return await fetch(url, ownController ? { ...init, signal: ownController.signal } : init);
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new SupabaseSyncError('网络请求超时，请检查网络后重试');
    }
    throw new SupabaseSyncError(
      err?.message?.includes('network') || err?.name === 'TypeError'
        ? '网络连接失败，请检查网络后重试'
        : err?.message || '网络请求失败'
    );
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function request<T>(
  url: string,
  init: RequestInit,
  mapError: (status: number, body: any) => string
): Promise<{ status: number; body: T }> {
  const res = await safeFetch(url, init);
  const body = await parseJson(res);
  if (!res.ok) {
    throw new SupabaseSyncError(mapError(res.status, body), res.status);
  }
  return { status: res.status, body: body as T };
}

/** PostgREST 业务表读写的统一错误文案；常见云端配置问题给出可操作提示 */
function describeRestError(status: number, body: any, target?: string): string {
  const code: string = body?.code ?? '';
  const detail: string = body?.message || body?.hint || '';
  if (code === 'PGRST205' || status === 404) {
    return target
      ? `云端尚未创建 V2 关系表（${target}），请先在 Supabase SQL Editor 执行建表脚本（user_sync_meta / ledgers / transactions 等）`
      : '云端尚未创建 V2 关系表，请先在 Supabase SQL Editor 执行建表脚本（user_sync_meta / ledgers / transactions 等）';
  }
  if (code === '42501' || /permission denied/i.test(detail)) {
    const scope = [target, detail ? `RLS/权限不足：${detail}` : 'RLS/权限不足']
      .filter(Boolean)
      .join('，');
    return `云端拒绝访问（${scope}），请检查 Supabase 的 GRANT 与 RLS 策略`;
  }
  if (status === 401) return '登录已过期，请重新登录';
  if (status === 409) return '云端数据已存在，请重新同步';
  const suffix = [target, detail].filter(Boolean).join('：');
  return suffix ? `云端请求失败（HTTP ${status}，${suffix}）` : `云端请求失败（HTTP ${status}）`;
}

/** 把 PostgREST 查询参数拼到 URL 上（值做 URL 编码；表名来自代码常量不做编码） */
function buildRestUrl(baseUrl: string, path: string, query?: Record<string, string>): string {
  const url = `${baseUrl}/rest/v1/${path}`;
  if (!query) return url;
  const pairs = Object.entries(query).map(
    ([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`
  );
  return pairs.length > 0 ? `${url}?${pairs.join('&')}` : url;
}

/**
 * V2 关系表同步使用的通用 PostgREST 客户端（与 SupabaseClient 共用纯 fetch、Publishable Key 兼容鉴权与错误映射）。
 * 不依赖 supabase-js；每个方法显式传入会话，便于上层统一做 token 刷新与 401 重试。
 */
export interface PostgRestClient {
  /** GET 行（数组）；query 为 PostgREST 过滤 / 排序 / 分页参数 */
  select<T = Record<string, unknown>>(session: SyncSession, path: string, query: Record<string, string>): Promise<T[]>;
  /** 批量 Upsert：POST + Prefer: resolution=merge-duplicates,return=minimal */
  upsert(session: SyncSession, table: string, onConflict: string, rows: unknown[]): Promise<void>;
  /** 按过滤条件部分更新（用于推送软删除 deleted_at） */
  patch(session: SyncSession, table: string, query: Record<string, string>, body: Record<string, unknown>): Promise<void>;
  /** 调用 Postgres 函数（如 join_ledger_by_invite） */
  rpc<T = unknown>(session: SyncSession, fn: string, args: Record<string, unknown>): Promise<T>;
}

export function createPostgRestClient(config: SupabaseConfig): PostgRestClient {
  const baseUrl = normalizeProjectUrl(config.supabaseUrl);

  const headers = (session: SyncSession, prefer: string) => ({
    apikey: config.supabaseAnonKey,
    Authorization: `Bearer ${session.accessToken}`,
    'Content-Type': 'application/json',
    Prefer: prefer,
  });

  return {
    select: async <T>(session: SyncSession, path: string, query: Record<string, string>): Promise<T[]> => {
      const { body } = await request<unknown[]>(
        buildRestUrl(baseUrl, path, query),
        { method: 'GET', headers: headers(session, 'return=representation') },
        (status, errBody) => describeRestError(status, errBody, path)
      );
      return (Array.isArray(body) ? body : []) as T[];
    },

    async upsert(session, table, onConflict, rows) {
      await request<unknown>(
        buildRestUrl(baseUrl, table, { on_conflict: onConflict }),
        {
          method: 'POST',
          headers: headers(session, 'resolution=merge-duplicates,return=minimal'),
          body: JSON.stringify(rows),
        },
        (status, errBody) => describeRestError(status, errBody, table)
      );
    },

    async patch(session, table, query, body) {
      await request<unknown>(
        buildRestUrl(baseUrl, table, query),
        {
          method: 'PATCH',
          headers: headers(session, 'return=minimal'),
          body: JSON.stringify(body),
        },
        (status, errBody) => describeRestError(status, errBody, table)
      );
    },

    rpc: async <T>(session: SyncSession, fn: string, args: Record<string, unknown>): Promise<T> => {
      const { body } = await request<T>(
        buildRestUrl(baseUrl, `rpc/${fn}`),
        {
          method: 'POST',
          headers: headers(session, 'return=representation'),
          body: JSON.stringify(args),
        },
        (status, errBody) => describeRpcError(status, errBody, `rpc/${fn}`)
      );
      return body;
    },
  };
}

/** Postgres 函数 RAISE EXCEPTION 的 message 转为可读提示（如邀请码失效） */
function describeRpcError(status: number, body: any, target?: string): string {
  const raw: string = body?.message ?? '';
  if (raw === 'INVITE_NOT_FOUND') return '邀请码不存在，请核对后重试';
  if (raw === 'INVITE_EXPIRED') return '邀请码已过期，请让对方重新生成';
  if (raw === 'INVITE_LIMIT_REACHED') return '该邀请码的使用次数已达上限';
  if (raw === 'UNAUTHORIZED' || status === 401) return '登录已过期，请重新登录';
  return describeRestError(status, body, target);
}

/** accessToken 剩余有效期不足 60 秒即视为即将过期 */
export function isSessionExpiring(session: SyncSession, now = Date.now()): boolean {
  return !session.expiresAt || session.expiresAt - now < 60_000;
}

export interface SupabaseClient {
  signUp(email: string, password: string): Promise<AuthResult>;
  signIn(email: string, password: string): Promise<AuthResult>;
  refreshSession(session: SyncSession): Promise<SyncSession>;
  /** 登出：仅使当前会话失效，不影响其他设备 */
  signOut(session: SyncSession): Promise<void>;
  fetchSnapshot(session: SyncSession): Promise<RemoteSnapshotRecord | null>;
  /** 远端无记录时插入 revision = 1 */
  insertSnapshot(session: SyncSession, payload: SyncableLedgerPayload): Promise<RemoteSnapshotRecord>;
  /**
   * 乐观锁更新：仅当远端 revision 仍等于 expectedRevision 时写入 revision + 1。
   * 返回 null 表示并发冲突（写入数 0），调用方需重新拉取合并。
   */
  updateSnapshot(
    session: SyncSession,
    expectedRevision: number,
    payload: SyncableLedgerPayload
  ): Promise<RemoteSnapshotRecord | null>;
}

export function createSupabaseClient(config: SupabaseConfig): SupabaseClient {
  const baseUrl = normalizeProjectUrl(config.supabaseUrl);
  const authUrl = `${baseUrl}/auth/v1`;
  const restUrl = `${baseUrl}/rest/v1/user_snapshots`;

  /**
   * 仅传 apikey，不把公钥放进 Authorization: Bearer：
   * 兼容 Supabase 新版 Publishable key（sb_publishable_...，非 JWT）与旧版 Legacy anon key。
   */
  const authHeaders = () => ({
    apikey: config.supabaseAnonKey,
    'Content-Type': 'application/json',
  });

  const dataHeaders = (session: SyncSession) => ({
    apikey: config.supabaseAnonKey,
    Authorization: `Bearer ${session.accessToken}`,
    'Content-Type': 'application/json',
    Prefer: 'return=representation',
  });

  async function tokenRequest(path: string, body: Record<string, unknown>): Promise<SyncSession> {
    const { body: raw } = await request<any>(
      `${authUrl}${path}`,
      { method: 'POST', headers: authHeaders(), body: JSON.stringify(body) },
      describeAuthError
    );
    return toSession(raw);
  }

  return {
    async signUp(email, password) {
      // 邮箱需确认时不会返回 access_token，需用户确认后再登录
      let res: Response;
      try {
        res = await safeFetch(`${authUrl}/signup`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ email, password }),
        });
      } catch (err: any) {
        return { ok: false, error: err?.message || '网络连接失败，请检查网络后重试' };
      }
      const body = await parseJson(res);
      if (!res.ok) {
        return { ok: false, error: describeAuthError(res.status, body) };
      }
      if (!body?.access_token) {
        return {
          ok: false,
          error: '注册成功，请先到邮箱完成验证后再登录',
        };
      }
      try {
        return { ok: true, session: toSession(body) };
      } catch (err: any) {
        return { ok: false, error: err?.message || '注册失败' };
      }
    },

    async signIn(email, password) {
      let res: Response;
      try {
        res = await safeFetch(`${authUrl}/token?grant_type=password`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ email, password }),
        });
      } catch (err: any) {
        return { ok: false, error: err?.message || '网络连接失败，请检查网络后重试' };
      }
      const body = await parseJson(res);
      if (!res.ok) {
        return { ok: false, error: describeAuthError(res.status, body) };
      }
      try {
        return { ok: true, session: toSession(body) };
      } catch (err: any) {
        return { ok: false, error: err?.message || '登录失败' };
      }
    },

    async refreshSession(session) {
      return tokenRequest('/token?grant_type=refresh_token', {
        refresh_token: session.refreshToken,
      });
    },

    async signOut(session) {
      // 仅使当前设备会话失效（scope=local），不影响其他设备；失败也不阻塞本地清理
      try {
        await fetch(`${authUrl}/logout?scope=local`, {
          method: 'POST',
          headers: {
            apikey: config.supabaseAnonKey,
            Authorization: `Bearer ${session.accessToken}`,
          },
        });
      } catch {
        // ignore
      }
    },

    async fetchSnapshot(session) {
      const { body } = await request<any[]>(
        `${restUrl}?select=user_id,revision,payload,updated_at&user_id=eq.${encodeURIComponent(session.userId)}`,
        { method: 'GET', headers: dataHeaders(session) },
        (status, errBody) => describeDataError('读取云端数据失败', status, errBody)
      );
      const row = Array.isArray(body) ? body[0] : null;
      if (!row) return null;
      return {
        userId: row.user_id,
        revision: Number(row.revision) || 0,
        payload: row.payload ?? null,
        updatedAt: row.updated_at ?? null,
      };
    },

    async insertSnapshot(session, payload) {
      const { body } = await request<any[]>(
        restUrl,
        {
          method: 'POST',
          headers: dataHeaders(session),
          body: JSON.stringify({ user_id: session.userId, revision: 1, payload }),
        },
        (status, errBody) => describeDataError('上传云端数据失败', status, errBody)
      );
      const row = Array.isArray(body) ? body[0] : body;
      return {
        userId: session.userId,
        revision: Number(row?.revision) || 1,
        payload: row?.payload ?? payload,
        updatedAt: row?.updated_at ?? null,
      };
    },

    async updateSnapshot(session, expectedRevision, payload) {
      const { body } = await request<any[]>(
        `${restUrl}?user_id=eq.${encodeURIComponent(session.userId)}&revision=eq.${expectedRevision}`,
        {
          method: 'PATCH',
          headers: dataHeaders(session),
          body: JSON.stringify({
            revision: expectedRevision + 1,
            payload,
            updated_at: new Date().toISOString(),
          }),
        },
        (status, errBody) => describeDataError('更新云端数据失败', status, errBody)
      );
      const row = Array.isArray(body) ? body[0] : null;
      if (!row) return null;
      return {
        userId: session.userId,
        revision: Number(row.revision) || expectedRevision + 1,
        payload: row.payload ?? payload,
        updatedAt: row.updated_at ?? null,
      };
    },
  };
}
