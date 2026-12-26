import type { NextConfig } from 'next';
import fs from 'node:fs';
import path from 'node:path';

/** 版本号以 package.json 为单一来源，构建时注入 process.env.APP_VERSION（/api/status 使用） */
function readAppVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as {
      version?: string;
    };
    return pkg.version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const nextConfig: NextConfig = {
  // standalone 供 Docker 使用；export 供 Android 独立 APK 打包纯静态前端资源
  output:
    process.env.DOCKER_BUILD === '1'
      ? 'standalone'
      : process.env.LUMINA_ANDROID_EXPORT === '1'
        ? 'export'
        : undefined,
  trailingSlash: process.env.LUMINA_ANDROID_EXPORT === '1',
  reactStrictMode: true,
  env: {
    APP_VERSION: readAppVersion(),
    NEXT_PUBLIC_ANDROID_EXPORT: process.env.LUMINA_ANDROID_EXPORT === '1' ? '1' : '0',
  },
  // 采集站/豆瓣等上游地址在运行时由用户配置，构建期无法枚举，关闭图片优化改用 <img>
  images: { unoptimized: true },
  // 强制转译第三方客户端依赖中的 ES2020/2021/2022 语法（?. / ?? / ??= / #private），
  // 避免小米盒子等老旧 Android TV WebView（Chromium 66~84）在解析阶段 SyntaxError 黑屏
  transpilePackages: [
    '@tanstack/react-query',
    '@tanstack/query-core',
    '@tanstack/react-virtual',
    '@tanstack/virtual-core',
    'dexie',
    'dexie-react-hooks',
    'zustand',
    'hls.js',
    'artplayer',
    'mpegts.js',
    'mux.js',
  ],
};

export default nextConfig;
