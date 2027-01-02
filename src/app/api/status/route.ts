import { NextResponse } from 'next/server';
import {
  getPassword,
  isPasswordConfigured,
  isSettingsOnlyAuth,
  sessionExpiresAtFromCookieHeader,
} from '@/lib/auth';
import { getEnvSources } from '@/lib/env-sources';
import { getEnvLiveSources } from '@/lib/env-live-sources';
import { getEnvSubscriptions } from '@/lib/env-subscriptions';
import { getEnvRecommendSource } from '@/lib/env-recommend-source';
import { getEnvImageMode } from '@/lib/env-image-mode';
import { getCurrentAppVersion } from '@/lib/app-version';
import { isInitialPasswordActive } from '@/lib/initial-password';
import { isTrustedLocalRequest } from '@/lib/local-request';
import { getHideLanGuestSettings, readServerSettings } from '@/lib/server-settings';

export const runtime = 'nodejs';

/** 站点状态：客户端据此决定是否弹出登录框 / 提示管理员配置密码，并获取预置采集站、预置直播源与服务端共享配置 */
export async function GET(req: Request) {
  const passwordRequired = isPasswordConfigured();
  const settingsOnlyAuth = isSettingsOnlyAuth();
  const sessionExpiresAt = passwordRequired ? sessionExpiresAtFromCookieHeader(req.headers.get('cookie')) : null;
  const verified = sessionExpiresAt !== null;
  const isLocal = isTrustedLocalRequest(req);
  const allowPresets = verified || settingsOnlyAuth;
  const proxyActive = Boolean(
    process.env.HTTP_PROXY || process.env.HTTPS_PROXY || process.env.http_proxy || process.env.https_proxy
  );
  return NextResponse.json({
    passwordRequired,
    verified,
    ...(sessionExpiresAt ? { sessionExpiresAt } : {}),
    settingsOnlyAuth,
    isLocal,
    hideLanGuestSettings: getHideLanGuestSettings(),
    initialPasswordActive: isInitialPasswordActive(),
    // 仅告诉运行本服务的电脑（其 .env 本就可读），局域网设备拿不到
    ...(isInitialPasswordActive() && isLocal ? { initialPassword: getPassword() } : {}),
    proxyActive,
    // 与光影 · LuminaTV 发行版本保持一致
    version: getCurrentAppVersion(),
    // 全站鉴权模式下未通过认证前不泄露服务端预置源；仅设置鉴权模式下直接下发供开箱观影
    defaultSources: allowPresets ? getEnvSources() : [],
    defaultLiveSources: allowPresets ? getEnvLiveSources() : [],
    defaultSubscriptions: allowPresets ? getEnvSubscriptions() : [],
    // 部署者通过 DEFAULT_RECOMMEND_SOURCE 指定的首页推荐数据源默认值（未配置时为 null）
    defaultRecommendSource: getEnvRecommendSource() ?? null,
    // 部署者通过 DEFAULT_IMAGE_MODE 指定的封面图加载方式默认值（未配置时为 null）
    defaultImageMode: getEnvImageMode() ?? null,
    // 服务端管理员保存的共享配置：局域网手机/平板/电视访问时自动同步套用
    serverSettings: allowPresets ? readServerSettings() : null,
  });
}
