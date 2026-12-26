import React, { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { COLORS } from '../constants/theme';
import { resolveSupabaseConfig } from '../sync/supabaseSync';
import { ledgerActions, useLedgerStore } from '../store/ledgerStore';

function formatSyncTime(ts: number | null): string {
  if (!ts) return '从未同步';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 云同步卡片（扁平紧凑风格）：Supabase 配置（可折叠）、邮箱登录/注册/退出、同步状态与「立即同步」。
 */
export function CloudSyncCard({ onNotify }: { onNotify: (text: string, type?: 'info' | 'error' | 'success') => void }) {
  const { sync, syncing } = useLedgerStore();
  const [showConfig, setShowConfig] = useState(false);
  const [showLogin, setShowLogin] = useState(false);
  const [urlInput, setUrlInput] = useState(sync.supabaseUrl);
  const [keyInput, setKeyInput] = useState(sync.supabaseAnonKey);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authBusy, setAuthBusy] = useState(false);

  const toggleConfigPanel = () => {
    setShowConfig((prev) => {
      const next = !prev;
      if (next) {
        setUrlInput(sync.supabaseUrl);
        setKeyInput(sync.supabaseAnonKey);
      }
      return next;
    });
  };

  // 未在 App 内配置时仍可使用环境变量，界面提示「已内置」
  const effectiveConfig = resolveSupabaseConfig({
    supabaseUrl: sync.supabaseUrl,
    supabaseAnonKey: sync.supabaseAnonKey,
  });
  const usingEnvConfig = effectiveConfig !== null && !sync.supabaseUrl;

  const handleSaveConfig = async () => {
    await ledgerActions.saveSyncConfig({ supabaseUrl: urlInput, supabaseAnonKey: keyInput });
    setShowConfig(false);
    setShowLogin(true);
    onNotify('Supabase 配置已保存', 'success');
  };

  const handleAuth = async (mode: 'signin' | 'signup') => {
    if (!email.trim() || !password) {
      onNotify('请输入邮箱与密码', 'error');
      return;
    }
    setAuthBusy(true);
    try {
      const res =
        mode === 'signup'
          ? await ledgerActions.signUp(email, password)
          : await ledgerActions.signIn(email, password);
      if (!res.ok) {
        onNotify(res.error ?? '操作失败', 'error');
        return;
      }
      setPassword('');
      setShowLogin(false);
      onNotify(mode === 'signup' ? '注册成功，已登录' : '登录成功', 'success');
      // 登录后立即同步一次，尽早完成本机与云端数据合并
      const syncRes = await ledgerActions.syncNow();
      if (syncRes.ok) {
        onNotify('云同步完成', 'success');
      } else {
        onNotify(syncRes.error, 'error');
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    await ledgerActions.signOut();
    setShowLogin(false);
    onNotify('已退出登录（本地数据保留）', 'info');
  };

  const handleSyncNow = async () => {
    const res = await ledgerActions.syncNow();
    if (res.ok) {
      onNotify('云同步完成', 'success');
    } else {
      onNotify(res.error, 'error');
    }
  };

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <View style={styles.headerTextWrap}>
          <Text style={styles.title}>☁️ 云同步（Supabase）</Text>
          <Text style={styles.desc}>
            登录同一账号即可在多台设备间同步账本；合并按「最后修改时间」为准，删除不会复活。
          </Text>
        </View>
        <Pressable style={styles.collapseBtn} onPress={toggleConfigPanel}>
          <Text style={styles.collapseText}>{showConfig ? '收起配置' : '服务配置'}</Text>
        </Pressable>
      </View>

      {showConfig && (
        <View style={styles.configBox}>
          <Text style={styles.fieldLabel}>Supabase 服务地址（Project URL）</Text>
          <TextInput
            style={styles.input}
            value={urlInput}
            onChangeText={setUrlInput}
            placeholder="https://xxxx.supabase.co"
            placeholderTextColor={COLORS.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
          />
          <Text style={styles.fieldLabel}>Publishable Key / Anon Key（公钥）</Text>
          <TextInput
            style={styles.input}
            value={keyInput}
            onChangeText={setKeyInput}
            placeholder="sb_publishable_... 或 eyJhbGciOi..."
            placeholderTextColor={COLORS.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
          />
          {usingEnvConfig && (
            <Text style={styles.hint}>未在 App 内配置，当前使用构建时内置的服务配置。</Text>
          )}
          <Pressable style={styles.primaryBtn} onPress={handleSaveConfig}>
            <Text style={styles.primaryBtnText}>保存配置</Text>
          </Pressable>
        </View>
      )}

      {sync.session ? (
        <>
          <View style={styles.statusGrid}>
            <View style={styles.statusItem}>
              <Text style={styles.statusLabel}>当前账号</Text>
              <Text style={styles.statusValue} numberOfLines={1}>
                {sync.session.email}
              </Text>
            </View>
            <View style={styles.statusItem}>
              <Text style={styles.statusLabel}>云端版本</Text>
              <Text style={styles.statusValue}>
                {sync.lastSyncedRevision === null ? '—' : `v${sync.lastSyncedRevision}`}
              </Text>
            </View>
            <View style={styles.statusItem}>
              <Text style={styles.statusLabel}>上次同步</Text>
              <Text style={styles.statusValue}>{formatSyncTime(sync.lastSyncedAt)}</Text>
            </View>
          </View>

          <View style={styles.switchRow}>
            <View style={styles.switchTextWrap}>
              <Text style={styles.switchLabel}>启动时自动同步</Text>
              <Text style={styles.desc}>打开 App 时若已登录，自动在后台同步一次</Text>
            </View>
            <Switch
              value={sync.autoSyncOnLaunch}
              onValueChange={(v) => void ledgerActions.setAutoSyncOnLaunch(v)}
            />
          </View>

          <View style={styles.btnRow}>
            <Pressable
              style={[styles.primaryBtn, styles.btnFlex, syncing && styles.btnDisabled]}
              disabled={syncing}
              onPress={handleSyncNow}
            >
              {syncing ? (
                <ActivityIndicator size="small" color={COLORS.textInverse} />
              ) : null}
              <Text style={styles.primaryBtnText}>{syncing ? '同步中...' : '立即同步'}</Text>
            </Pressable>
            <Pressable style={[styles.secondaryBtn, styles.btnFlex]} onPress={handleSignOut}>
              <Text style={styles.secondaryBtnText}>退出登录</Text>
            </Pressable>
          </View>
        </>
      ) : (
        <>
          {!effectiveConfig && (
            <Text style={[styles.hint, { color: COLORS.danger }]}>
              尚未配置 Supabase 服务，请先点右上角「服务配置」填写地址与 Anon Key。
            </Text>
          )}
          <Pressable
            style={[styles.primaryBtn, !effectiveConfig && styles.btnDisabled]}
            disabled={!effectiveConfig}
            onPress={() => setShowLogin((v) => !v)}
          >
            <Text style={styles.primaryBtnText}>邮箱登录 / 注册</Text>
          </Pressable>

          {showLogin && effectiveConfig && (
            <View style={styles.configBox}>
              <Text style={styles.fieldLabel}>邮箱</Text>
              <TextInput
                style={styles.input}
                value={email}
                onChangeText={setEmail}
                placeholder="you@example.com"
                placeholderTextColor={COLORS.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
              />
              <Text style={styles.fieldLabel}>密码（至少 6 位）</Text>
              <TextInput
                style={styles.input}
                value={password}
                onChangeText={setPassword}
                placeholder="••••••"
                placeholderTextColor={COLORS.textMuted}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
              />
              <View style={styles.btnRow}>
                <Pressable
                  style={[styles.primaryBtn, styles.btnFlex, authBusy && styles.btnDisabled]}
                  disabled={authBusy}
                  onPress={() => void handleAuth('signin')}
                >
                  <Text style={styles.primaryBtnText}>{authBusy ? '请稍候...' : '登录'}</Text>
                </Pressable>
                <Pressable
                  style={[styles.secondaryBtn, styles.btnFlex, authBusy && styles.btnDisabled]}
                  disabled={authBusy}
                  onPress={() => void handleAuth('signup')}
                >
                  <Text style={styles.secondaryBtnText}>注册</Text>
                </Pressable>
              </View>
            </View>
          )}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 12,
    padding: 10,
    gap: 8,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
  },
  headerTextWrap: {
    flex: 1,
  },
  title: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  desc: {
    fontSize: 12,
    lineHeight: 18,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  collapseBtn: {
    backgroundColor: COLORS.primarySoft,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  collapseText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  configBox: {
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    padding: 8,
    gap: 6,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  input: {
    backgroundColor: COLORS.bgCard,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingHorizontal: 9,
    paddingVertical: 6,
    fontSize: 15,
    color: COLORS.textPrimary,
  },
  hint: {
    fontSize: 12,
    lineHeight: 18,
    color: COLORS.textMuted,
  },
  statusGrid: {
    flexDirection: 'row',
    gap: 6,
  },
  statusItem: {
    flex: 1,
    backgroundColor: COLORS.bgMuted,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  statusLabel: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  statusValue: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textPrimary,
    marginTop: 1,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  switchTextWrap: {
    flex: 1,
  },
  switchLabel: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  btnRow: {
    flexDirection: 'row',
    gap: 6,
  },
  btnFlex: {
    flex: 1,
  },
  primaryBtn: {
    backgroundColor: COLORS.primary,
    borderRadius: 12,
    paddingVertical: 8,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 6,
    minHeight: 34,
  },
  primaryBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textInverse,
  },
  secondaryBtn: {
    backgroundColor: COLORS.primarySoft,
    borderRadius: 12,
    paddingVertical: 8,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 34,
  },
  secondaryBtnText: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  btnDisabled: {
    opacity: 0.6,
  },
});
