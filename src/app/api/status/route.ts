import { NextResponse } from 'next/server';
import { getPassword, isPasswordConfigured, isSettingsOnlyAuth, sessionFromCookieHeader } from '@/lib/auth';
import { getEnvSources } from '@/lib/env-sources';
import { getEnvLiveSources } from '@/lib/env-live-sources';
import { getEnvSubscriptions } from '@/lib/env-subscriptions';
import { getEnvRecommendSource } from '@/lib/env-recommend-source';
import { getEnvImageMode } from '@/lib/env-image-mode';
import { getCurrentAppVersion } from '@/lib/app-version';
import { isInitialPasswordActive } from '@/lib/initial-password';
import { isTrustedLocalRequest } from '@/lib/local-request';

export const runtime = 'nodejs';

/** 站点状态：客户端据此决定是否弹出登录框 / 提示管理员配置密码，并获取预置采集站与预置直播源 */
export async function GET(req: Request) {
  const passwordRequired = isPasswordConfigured();
  const settingsOnlyAuth = isSettingsOnlyAuth();
  const verified = passwordRequired && sessionFromCookieHeader(req.headers.get('cookie'));
  const allowPresets = verified || settingsOnlyAuth;
  const proxyActive = Boolean(
    process.env.HTTP_PROXY || process.env.HTTPS_PROXY || process.env.http_proxy || process.env.https_proxy
  );
  return NextResponse.json({
    passwordRequired,
    verified,
    settingsOnlyAuth,
    initialPasswordActive: isInitialPasswordActive(),
    // 仅告诉运行本服务的电脑（其 .env 本就可读），局域网设备拿不到
    ...(isInitialPasswordActive() && isTrustedLocalRequest(req) ? { initialPassword: getPassword() } : {}),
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
  });
}
