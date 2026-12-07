/**
 * 独立品牌配置中心（单一事实源）
 *
 * 将所有定制品牌名称、标语、主题色与上游致谢信息集中在此文件，
 * 避免散落在上游组件中，确保未来从 LibreTV 上游合并升级时几乎零冲突。
 */
export const BRAND = {
  /** 中文品牌名 */
  name: '光影',
  /** 英文品牌名 */
  enName: 'LuminaTV',
  /** 完整展示标题 */
  fullTitle: '光影 · LuminaTV',
  /** 页面副标题 */
  tagline: '沉浸式聚合影视与电视直播平台',
  /** SEO 描述 */
  description:
    '光影 (LuminaTV) 是基于 LibreTV 开源内核打造的聚合影视搜索、高清点播与电视直播平台，无广告、无需注册，支持明暗双主题与多维筛选。',
  /** 浏览器地址栏主题色（与 custom-theme.css 中的 --c-page 保持一致） */
  themeColor: {
    dark: '#0c0b0e',
    light: '#f8f6f2',
  },
  /** 上游致谢信息（遵守 AGPL-3.0 协议并保留更新检测能力） */
  upstream: {
    name: 'LibreTV',
    repoUrl: 'https://github.com/LibreSpark/LibreTV',
    license: 'AGPL-3.0 License',
  },
} as const;
