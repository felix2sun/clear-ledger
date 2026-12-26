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

  async function safeFetch(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, init);
    } catch (err: any) {
      throw new SupabaseSyncError(
        err?.message?.includes('network') || err?.name === 'TypeError'
          ? '网络连接失败，请检查网络后重试'
          : err?.message || '网络请求失败'
      );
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
