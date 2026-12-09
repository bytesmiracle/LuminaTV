<div align="center">

<img src="public/icons/brand-logo.svg" alt="光影 · LuminaTV Logo" width="96" height="96" />

# 光影 · LuminaTV

**沉浸式聚合影视与全球电视直播平台 · 开箱即用的桌面级私人影院**

[![Release](https://img.shields.io/github/v/release/bytesmiracle/LuminaTV?style=for-the-badge&color=F59E0B&label=RELEASE)](https://github.com/bytesmiracle/LuminaTV/releases/latest)
[![Auto Sources](https://img.shields.io/github/actions/workflow/status/bytesmiracle/LuminaTV/update-sources.yml?style=for-the-badge&label=DAILY%20SOURCES&color=10B981)](https://github.com/bytesmiracle/LuminaTV/actions/workflows/update-sources.yml)
[![Platform](https://img.shields.io/badge/PLATFORM-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Android-6366F1?style=for-the-badge)](#三步极速上手)
[![License](https://img.shields.io/badge/LICENSE-AGPL--3.0-E11D48?style=for-the-badge)](LICENSE)

[核心亮点](#-核心亮点) · [实机预览](#-界面实机预览) · [下载与上手](#-三步极速上手) · [自动源巡检](#-每日全自动源巡检引擎) · [桌面配置](#-桌面启动器与配置说明) · [致谢](#-致谢与开源协议)

</div>

---

## ✨ 核心亮点

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🎬 影院级门户与左右双栏剧场</h3>
      <ul>
        <li><strong>暗夜影院 &amp; 晨光画报</strong>：一键切换沉浸暗色与高级暖白浅色双主题，猜你在追支持悬停单删与全部清除。</li>
        <li><strong>居中双栏点播剧场</strong>：左播右控（选集 / 内嵌测速换源 / 实时弹幕 / 简介），下一集提前后台缓冲，支持画质切换与跳过片头片尾。</li>
        <li><strong>独立悬浮小窗 &amp; 批量缓存</strong>：点播、直播、短剧与 MV 悬浮窗可自由拖拽与缩放，支持多集/整季批量本地离线下载。</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>⚡ 全网多源聚合与纯净短剧</h3>
      <ul>
        <li><strong>智能聚合去重</strong>：自动合并多站同名片源，标注 <code>4K / 2K / 1080P</code> 画质与来源数，<code>「⚡ 最快播」</code>一键优选线路。</li>
        <li><strong>纯净短剧大厅</strong>：汇集热门真人短剧与 2D/3D 漫剧，弹窗选集连播、上下键切剧与空格暂停一步到位。</li>
        <li><strong>多维筛选 &amp; 自定义栏目</strong>：支持将豆瓣/平台多维筛选条件一键保存为首页自定义栏目，本地收藏与续播记忆全留存。</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>📺 全球电视直播 &amp; 音乐 MV 大厅</h3>
      <ul>
        <li><strong>全球电视直播大厅</strong>：内置 2400+ 频道（国内、港澳台、海外国际、体育赛事），高清台标、EPG 节目单与实时延迟探测。</li>
        <li><strong>无损音乐 &amp; 24/7 电台</strong>：多平台热歌榜、歌手全部专辑、同步滚动 LRC 歌词、悬浮迷你播放条与 5 路在线电台。</li>
        <li><strong>1080P 高清 MV</strong>：支持按地区（内地/港台/欧美/日本/韩国）浏览、多清晰度切换播放与下载保存。</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>💻 全平台原生客户端 &amp; 独立 Android APK</h3>
      <ul>
        <li><strong>全新独立 Android APK</strong>：仅 ~1.1 MB！内置轻量本地网关与加密源库，手机/平板/电视装上即可独立观影，无需电脑或 NAS。</li>
        <li><strong>Windows / macOS 原生客户端</strong>：macOS 原生 Swift <code>.dmg</code>（菜单栏托盘）与签名版 Windows 安装向导，支持一键在线自动更新。</li>
        <li><strong>观影零门槛 &amp; 局域网共享</strong>：打开即看无需登录（设置中心默认密码 <code>123456</code>），同 Wi-Fi 下跨端扫码或 <code>:2026</code> 共享。</li>
      </ul>
    </td>
  </tr>
</table>

---

## 📸 界面实机预览

### 🌙 暗夜影院 vs ☀️ 晨光画报（双主题首页）

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/home-dark.png" alt="暗夜影院首页" />
      <br /><sub><b>暗夜影院（Dark Theme）</b> · 沉浸式宽屏 Hero 预览与平台热播</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/home-light.png" alt="晨光画报首页" />
      <br /><sub><b>晨光画报（Light Theme）</b> · 柔和暖白画报质感，日间浏览更舒适</sub>
    </td>
  </tr>
</table>

### 🎞️ 居中双栏点播剧场 & ⚙️ 统一设置中心

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/vod-theater.png" alt="居中双栏点播剧场" />
      <br /><sub><b>居中双栏点播剧场</b> · 左侧 16:9 沉浸播放、右侧内嵌选集 / 测速换源 / 简介，一键缩为悬浮小窗</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/settings-modal.png" alt="设置中心" />
      <br /><sub><b>居中双栏设置中心</b> · 订阅同步、点播/直播源批量测活、播放缓存与在线改密一站管理</sub>
    </td>
  </tr>
</table>

### 📺 全球电视直播大厅 & 🔍 全网多源聚合搜索

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/live-hall.png" alt="电视直播大厅" />
      <br /><sub><b>全球电视直播大厅</b> · 2400+ 频道、高清台标、实时延迟与带宽探测</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/search-aggregated.png" alt="全网多源聚合搜索" />
      <br /><sub><b>全网多源聚合搜索</b> · 23 源智能聚合、画质标签、⚡ 最快播与多维筛选</sub>
    </td>
  </tr>
</table>

### 🎵 音乐与高清 MV 大厅 & 📱 独立安卓客户端（手机/平板/电视）

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/music-hall.png" alt="音乐与高清 MV 大厅" />
      <br /><sub><b>音乐与高清 MV 大厅</b> · 热门榜单、歌手专辑、24/7 电台与悬浮同步歌词条</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/android-tablet.png" alt="Android 独立版客户端实测" />
      <br /><sub><b>独立 Android APK 实测</b> · 手机 / 平板免后端独立运行，打开即享影院大剧场与全套内容</sub>
    </td>
  </tr>
</table>

---

## 🚀 三步极速上手

### 方式一：各平台标准安装包（推荐，小白零门槛）

前往 [**Releases 最新版本**](https://github.com/bytesmiracle/LuminaTV/releases/latest) 下载对应系统的安装包：

| 平台 | 发行包 | 体积 | 启动方式 |
| :--- | :--- | :---: | :--- |
| **Windows 10 / 11 (x64)** | `LuminaTV-Setup-Windows-x64.exe` | ~36 MB | 双击标准安装向导（免管理员权限、支持桌面图标/开机自启与一键在线更新） |
| **macOS Apple Silicon (M1–M4)** | `LuminaTV-macOS-arm64.dmg` | ~75 MB | 打开 DMG 拖入 **`Applications`** 即可（原生窗口 + 顶部菜单栏托盘） |
| **Android 手机 / 平板 / TV** | `LuminaTV-Android.apk` | ~1.1 MB | 直接安装运行（内置本地网关与源库，独立观看也支持切连局域网服务端） |
| **Linux / NAS / 服务器** | `LuminaTV-Linux-Deploy.tar.gz` | ~17 MB | 解压后运行 `sudo bash install.sh`（自动注册 systemd 自启） |

> [!IMPORTANT]
> **默认管理密码与免登录说明**
> - **观影零门槛**：打开应用即可直接浏览、搜索、看剧与看电视直播，**无需登录**。
> - **设置中心默认密码为 `123456`**：仅点击右上角 ⚙️ **「设置」** 时需要验证密码；进入后可在 **「设置 → 安全与密码」** 中随时在线修改新密码（自动持久化保存，升级不丢失）。
> - **一键在线自更新**：有新版本发布时，首页顶栏会自动提示并在后台静默预下载安装包，下载完毕点击 **「立即更新并重启」** 即可自动完成升级。

> [!TIP]
> **macOS 首次打开安全提示说明（仅首次需要）**
> 本项目为开源免费软件，macOS 客户端采用本地自签名（未走付费 Apple 公证）。从网络下载后首次启动如遇系统拦截：
> - **提示「无法验证开发者 / Apple 无法检查恶意软件」**：点「完成」→ 打开 **系统设置 → 隐私与安全性** → 拉到底部点击 **「仍要打开」** → 输入密码放行。
> - **提示「“LuminaTV”已损坏，无法打开」**（Apple Silicon 常见隔离标记提示，文件本身完好）：打开「终端」粘贴运行以下一行命令即可解除隔离并启动：
> ```bash
> xattr -cr /Applications/LuminaTV.app && open /Applications/LuminaTV.app
> ```
> （`.dmg` 镜像内也附带了 `首次安装说明.txt`，方便离线查阅。）

> 💡 **家庭局域网共享 & iPhone/iPad 主屏幕应用**：默认监听 `2026` 端口并开启局域网访问（`lan=true`）。电脑运行后，同一 Wi-Fi 下的手机、iPad 或智能电视浏览器打开 `http://<电脑局域网IP>:2026` 即可同步观影；iPhone / iPad 用 **Safari** 打开后点击底部 **「分享 → 添加到主屏幕」**，即可获得带原生图标的全屏 App 体验！
>
> 🔁 **开机自启与托盘**：Windows 安装向导内置「开机自动启动」勾选项，卸载可在系统「应用与功能」一键完成；macOS 可直接在屏幕右上角菜单栏托盘一键开关「开机自启」与「局域网共享」。

### 方式二：源码本地运行（开发者）

```bash
git clone https://github.com/bytesmiracle/LuminaTV.git
cd LuminaTV
npm install
npm run build
npm start
# 访问 http://localhost:2026
```

### 方式三：Docker 部署

```bash
docker build -t luminatv .
docker run -d --name luminatv -p 2026:2026 --restart unless-stopped luminatv
```

---

## 🤖 每日全自动源巡检引擎

项目内置了零依赖的 GitHub Actions 自动化巡检流水线（[`scripts/auto-update-sources.mjs`](scripts/auto-update-sources.mjs) + [`.github/workflows/update-sources.yml`](.github/workflows/update-sources.yml)），**无需人工维护，每天自动保鲜**：

```mermaid
flowchart LR
    A["每日定时触发\nGitHub Actions"] --> B["GitHub Search\n发现近期高星/活跃\n点播 & 直播源"]
    B --> C["多轮可用性探测\n点播 3 轮 / 直播 2 轮"]
    C --> D["健康账本 ledger.json\n连续 7 天失败自动淘汰"]
    D --> E["可选 LLM Key 增强\n规范命名与分类"]
    E --> F["输出标准订阅清单\nsources/lumina-sources.json\n& REPORT.md"]
```

- **纯程序零成本运行**：不配置任何 AI Key 即可全自动完成搜索、提取、多轮验证与 7 天淘汰。
- **可选大模型增强**：在仓库 Secrets 中配置任意 OpenAI 兼容接口（`LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL`），即可辅助优化源名称与清晰度归类。
- **AES-256-GCM 专属加密同步**：官方源清单（`sources/lumina-sources.json`）采用 AES-256-GCM 加密封装，仅 光影 · LuminaTV 客户端服务端可透明解密同步，防止公开源池被第三方脚本直接抓取滥用；同时在「设置 → 订阅与更新」中依然完全支持导入用户自己的第三方明文订阅或 TVBox 配置。

---

## ⚙️ 桌面启动器与配置说明

便携版根目录下的 `LuminaTV.ini` 支持灵活定制（修改保存后重启生效）：

| 配置项 | 默认值 | 说明 |
| :--- | :---: | :--- |
| `port` | `2026` | 监听端口（若被占用自动顺延至 `2027–2045`） |
| `lan` | `true` | `true` 允许局域网设备访问；`false` 仅限本机访问 |
| `close_action` | `ask` | 关窗行为：`ask`（弹窗询问并可记住）/ `tray`（最小化到托盘）/ `exit`（直接退出） |
| `proxy` | `auto` | 出站代理：`auto`（自动跟随系统代理）/ `direct`（直连）/ 手动地址如 `http://127.0.0.1:7890` |
| `update_repo` | `bytesmiracle/LuminaTV` | 自动检查 GitHub 新版本的目标仓库（留空则关闭） |

> 🌐 **关于网络与代理**：部分海外直播频道、豆瓣海报或海外影视源在无代理环境下可能加载缓慢或超时。界面内置了**无代理友好引导条**，开启系统代理后 `proxy=auto` 会自动接管，无需手动繁琐配置。

---

## 📁 项目结构

```text
LuminaTV/
├── src/                        # Next.js 15 App Router 前端与聚合 API
│   ├── app/                    # 页面路由（点播首页、/watch、/live、API 与自动更新接口）
│   ├── components/             # 门户组件、直播大厅、居中剧场、双悬浮小窗、设置中心
│   ├── lib/                    # 品牌配置、多源聚合、AES 源加解密、自动更新引擎
│   └── styles/                 # 独立双主题视觉层（custom-theme.css）
├── desktop/                    # 原生桌面与移动打包工程（macOS Swift .dmg + Windows NSIS .exe + Android .apk）
├── launcher/                   # Go 跨平台零 CGO 桌面启动器源码（托盘/窗口记忆/图标资源）
├── scripts/                    # 自动源发现、多轮验证与 7 天淘汰、品牌图标生成脚本
├── .github/workflows/          # 每日自动源巡检 GitHub Actions 工作流
└── docs/screenshots/           # 界面实机展示截图
```

---

## 🙏 致谢与开源协议

- **特别致谢**：本项目基于优秀的开源项目 [**LibreTV (LibreSpark/LibreTV)**](https://github.com/LibreSpark/LibreTV) 进行深度视觉重塑与功能扩展，衷心感谢上游作者及社区贡献者的辛勤付出！
- **开源协议**：遵循 [**GNU Affero General Public License v3.0 (AGPL-3.0)**](LICENSE) 开源协议发布。
- **免责声明**：本项目仅作为开源媒体聚合与播放器技术演示工具，不存储、不分发任何视频资源；所有音视频内容均来自第三方公开网络接口，请遵守当地法律法规，仅限个人学习与交流使用。

---

<div align="center">
<sub>如果 <b>光影 · LuminaTV</b> 让你的观影体验更上一层楼，欢迎点一颗 ⭐ <b>Star</b> 支持一下！</sub>
</div>
