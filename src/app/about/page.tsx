'use client';

import { Header } from '@/components/header';
import { SiteFooter } from '@/components/site-footer';
import { getCurrentAppVersion } from '@/lib/app-version';
import { BRAND } from '@/lib/brand';

export default function AboutPage() {
  const appVersion = getCurrentAppVersion();
  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-1 max-w-2xl w-full mx-auto px-4 py-10 space-y-8">
        <section>
          <div className="flex flex-wrap items-center gap-2.5 mb-3">
            <h1 className="text-xl font-bold text-content">关于 {BRAND.fullTitle}</h1>
            <span className="inline-flex items-center rounded-full border border-accent/40 bg-accent/10 px-2.5 py-0.5 text-xs font-mono font-semibold text-accent tabular-nums">
              v{appVersion}
            </span>
          </div>
          <p className="text-sm text-muted leading-relaxed">
            {BRAND.fullTitle} 是感谢并借鉴开源项目 <span className="text-content font-medium">{BRAND.upstream.name}</span> 理念后深度定制的多端在线视频聚合、电视直播、音乐 MV 与短剧平台。输入片名即可在多个点播源中聚合搜索，无需注册、无内嵌广告、不存储任何视频文件。所有播放内容均来自第三方公开接口。
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-2.5 text-xs">
            <a
              href={BRAND.repoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-primary btn-sm"
            >
              访问 LuminaTV GitHub 主页 ↗
            </a>
            <a
              href={BRAND.releasesUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-ghost btn-sm"
            >
              下载各平台客户端 ({`v${appVersion}`})
            </a>
          </div>
        </section>

        <section>
          <h2 className="text-base font-semibold text-content mb-2.5">快捷键</h2>
          <ul className="text-sm text-muted space-y-1.5 list-disc list-inside">
            <li><code className="text-accent">空格</code> 播放 / 暂停</li>
            <li><code className="text-accent">←</code> / <code className="text-accent">→</code> 快退 / 快进 5 秒</li>
            <li><code className="text-accent">↑</code> / <code className="text-accent">↓</code> 音量调节</li>
            <li><code className="text-accent">F</code> 切换全屏</li>
            <li><code className="text-accent">Alt + ←/→</code> 上一集 / 下一集</li>
            <li>移动端长按视频可 3 倍速播放</li>
          </ul>
        </section>

        <section>
          <h2 className="text-base font-semibold text-content mb-2.5">隐私与数据</h2>
          <p className="text-sm text-muted leading-relaxed">
            你的搜索历史、观看进度等数据仅保存在本设备浏览器中（IndexedDB），不会上传到服务器。
            聚合搜索请求由服务端代理转发，第三方数据源不会看到你的 IP 地址。
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-content mb-2.5">免责声明</h2>
          <p className="text-sm text-faint leading-relaxed">
            本项目不存储、不制作任何视频内容，仅提供第三方公开接口的聚合与播放能力。
            请尊重版权，所有内容的合法性由对应数据源负责。
          </p>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
