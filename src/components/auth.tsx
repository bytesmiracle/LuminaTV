'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Icon } from './icon';
import { useBodyScrollLock, useFocusTrap } from './use-focus-trap';
import { api, onUnauthorized, STATUS_QUERY_KEY } from '@/lib/client-api';
import { applyEnvPresets } from '@/lib/subscription-sync';
import type { AuthStatusResponse } from '@/lib/types';
import { useToast } from './toast';

/**
 * 认证上下文：
 * - 页面加载时查询 /api/status 判断会话有效性；
 * - 任何 API 返回 401/503 时全局打开登录框（客户端 API 层统一触发，不再散落检查）。
 */

type SetupRequired = boolean;

interface AuthContextValue {
  checked: boolean;
  verified: boolean;
  /** 服务器未设置 PASSWORD，需要管理员配置 */
  setupRequired: SetupRequired;
  /** 服务器是否配置了 PASSWORD */
  passwordRequired: boolean;
  /** 仅设置需要密码模式（观影免登录） */
  settingsOnlyAuth: boolean;
  /** 是否允许访问观影/直播内容（已登录或处于仅设置鉴权模式） */
  canView: boolean;
  /** /api/status 返回的应用版本（构建时从 package.json 注入） */
  version: string | null;
  /** 服务端是否已启用出站代理 */
  proxyActive: boolean;
  openLogin: (onAfterLogin?: (() => void) | unknown) => void;
  retryStatus: () => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({
  checked: false,
  verified: false,
  setupRequired: false,
  passwordRequired: false,
  settingsOnlyAuth: false,
  canView: false,
  version: null,
  proxyActive: true,
  openLogin: () => {},
  retryStatus: () => {},
  logout: async () => {},
});

export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [checked, setChecked] = useState(false);
  const [verified, setVerified] = useState(false);
  const [setupRequired, setSetupRequired] = useState(false);
  const [passwordRequired, setPasswordRequired] = useState(false);
  const [settingsOnlyAuth, setSettingsOnlyAuth] = useState(false);
  const [version, setVersion] = useState<string | null>(null);
  const [proxyActive, setProxyActive] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const afterLoginRef = useRef<(() => void) | null>(null);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [statusNonce, setStatusNonce] = useState(0);

  const retryStatus = useCallback(() => {
    setChecked(false);
    setStatusNonce((n) => n + 1);
  }, []);

  // 与 Providers 共用同一 query key 与缓存；瞬断/刷新重建连接时自动退避重试，避免永久卡在「等待访问验证...」
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const delays = [800, 1500, 2500, 4000];

    const attempt = (idx: number) => {
      queryClient
        .fetchQuery({
          queryKey: STATUS_QUERY_KEY,
          queryFn: () => api.status(),
          staleTime: idx === 0 && statusNonce === 0 ? 60_000 : 0,
        })
        .then((s) => {
          if (cancelled) return;
          setVerified(s.verified);
          setPasswordRequired(s.passwordRequired);
          setSettingsOnlyAuth(Boolean(s.settingsOnlyAuth));
          setSetupRequired(!s.passwordRequired);
          setVersion(s.version);
          setProxyActive(s.proxyActive !== false);
          setChecked(true);
        })
        .catch(() => {
          if (cancelled) return;
          if (idx < delays.length) {
            timer = setTimeout(() => attempt(idx + 1), delays[idx]);
          } else {
            setChecked(true);
          }
        });
    };

    attempt(0);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [queryClient, statusNonce]);

  useEffect(
    () =>
      onUnauthorized((event) => {
        const setup = (event as CustomEvent).detail === 'setup';
        setSetupRequired(setup);
        setVerified(false);
        setModalOpen(true);
      }),
    []
  );

  const openLogin = useCallback((onAfterLogin?: (() => void) | unknown) => {
    afterLoginRef.current = typeof onAfterLogin === 'function' ? (onAfterLogin as () => void) : null;
    setModalOpen(true);
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      setVerified(false);
      toast('已退出登录', 'info');
    }
  }, [toast]);

  const handleLoginSuccess = useCallback(async () => {
    setVerified(true);
    setSetupRequired(false);
    setModalOpen(false);
    const pendingCallback = afterLoginRef.current;
    afterLoginRef.current = null;
    // 登录前以 401 失败的查询（如豆瓣推荐）需要重新拉取
    queryClient.invalidateQueries();
    toast('验证成功', 'success');
    pendingCallback?.();
    // 登录前缓存的 /api/status 因未通过认证，defaultSources / defaultLiveSources / defaultSubscriptions 全为空；
    // 登录后必须强制重新拉取最新 /api/status 再调用 applyEnvPresets，确保立即可见全部预置源与自动订阅
    try {
      const status = await queryClient.fetchQuery<AuthStatusResponse>({
        queryKey: STATUS_QUERY_KEY,
        queryFn: () => api.status(),
        staleTime: 0,
      });
      if (status) {
        setProxyActive(status.proxyActive !== false);
        await applyEnvPresets(status, { verified: true });
      }
    } catch {
      // 补拉预置数据失败不影响登录后的正常使用
    }
  }, [toast, queryClient]);

  const canView = verified || settingsOnlyAuth;

  return (
    <AuthContext.Provider value={{ checked, verified, setupRequired, passwordRequired, settingsOnlyAuth, canView, version, proxyActive, openLogin, retryStatus, logout }}>
      {children}
      {modalOpen && (
        <LoginModal
          setupRequired={setupRequired}
          settingsOnlyAuth={settingsOnlyAuth}
          onSuccess={handleLoginSuccess}
          onClose={() => {
            afterLoginRef.current = null;
            setModalOpen(false);
          }}
        />
      )}
    </AuthContext.Provider>
  );
}

function LoginModal({
  setupRequired,
  settingsOnlyAuth,
  onSuccess,
  onClose,
}: {
  setupRequired: boolean;
  settingsOnlyAuth: boolean;
  onSuccess: () => void;
  onClose: () => void;
}) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [initial, setInitial] = useState<{ password?: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    api.status().then(
      (s) => {
        if (!cancelled && s.initialPasswordActive) setInitial({ password: s.initialPassword });
      },
      () => {}
    );
    return () => {
      cancelled = true;
    };
  }, []);

  useBodyScrollLock(true);
  useFocusTrap(true, panelRef, { initialFocusRef: inputRef, onEscape: onClose });

  const submit = async () => {
    if (!password.trim() || loading) return;
    setLoading(true);
    setError('');
    try {
      await api.login(password);
      onSuccess();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '验证失败';
      setError(msg === '需要登录' ? '密码错误' : msg);
      setPassword('');
      inputRef.current?.focus();
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[95] flex items-center justify-center bg-black/80 animate-fade-in"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="relative bg-surface-raised rounded-xl p-6 w-full max-w-sm mx-4 shadow-2xl outline-none"
        role="dialog"
        aria-modal="true"
        aria-label={setupRequired ? '需要配置密码' : '访问验证'}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭"
          className="absolute top-2 right-2 w-11 h-11 flex items-center justify-center rounded-lg text-muted hover:text-content hover:bg-hover transition-colors"
        >
          <Icon name="close" className="w-5 h-5" />
        </button>
        {setupRequired ? (
          <>
            <h2 className="text-lg font-semibold text-content mb-3">需要配置密码</h2>
            <p className="text-sm text-muted leading-relaxed">
              为确保安全，必须设置 <code className="text-accent">PASSWORD</code> 环境变量才能使用本服务。
              请联系管理员在部署配置中添加该变量后重启服务。
            </p>
          </>
        ) : (
          <>
            <h2 className="text-lg font-semibold text-content mb-1">
              {settingsOnlyAuth ? '设置访问验证' : '访问验证'}
            </h2>
            <p className="text-sm text-muted mb-4">
              {settingsOnlyAuth ? '进入源管理与系统设置需验证密码（日常观影免登录）' : '请输入密码继续访问'}
            </p>
            {initial && (
              <p className="text-sm text-content bg-surface rounded-lg px-3 py-2 mb-4 leading-relaxed">
                {initial.password ? (
                  <>
                    初始密码：<code className="text-accent select-text">{initial.password}</code>
                    <br />
                    <span className="text-muted">仅在本机显示，可在「设置 → 安全与密码」中修改</span>
                  </>
                ) : (
                  '初始密码请在运行 LuminaTV 的电脑上打开「设置」查看'
                )}
              </p>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submit();
              }}
            >
              <input
                ref={inputRef}
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="input w-full"
                placeholder="密码"
                aria-label="密码"
                aria-invalid={Boolean(error)}
                autoComplete="current-password"
              />
              {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
              <button type="submit" className="btn-primary w-full mt-4" disabled={loading || !password.trim()}>
                {loading ? '验证中...' : '进入'}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
