<div align="center">

<img src="public/icons/brand-logo.svg" alt="光影 · LuminaTV" width="88" height="88" />

# 光影 · LuminaTV

**开源跨平台影视、电视直播、短剧与音乐聚合客户端**

[![Release](https://img.shields.io/github/v/release/bytesmiracle/LuminaTV?style=for-the-badge&color=F59E0B&label=RELEASE)](https://github.com/bytesmiracle/LuminaTV/releases/latest)
[![Platform](https://img.shields.io/badge/PLATFORM-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Android-6366F1?style=for-the-badge)](#安装与使用)
[![License](https://img.shields.io/badge/LICENSE-AGPL--3.0-E11D48?style=for-the-badge)](LICENSE)

[✨ 主要功能](#-主要功能) · [🖼️ 界面预览](#️-界面预览) · [📦 安装与使用](#-安装与使用) · [⚙️ 常用配置](#️-常用配置) · [🙏 致谢](#-致谢与协议)

</div>

---

## ✨ 主要功能

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🎬 影视点播</h3>
      多源聚合搜索与画质标注，支持分集筛选、弹幕、独立窗口与批量缓存。
    </td>
    <td width="50%" valign="top">
      <h3>📺 电视直播</h3>
      内置国内、港澳台及海外体育频道，支持台标、节目单与实时测速。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🎵 音乐短剧</h3>
      提供热歌榜、歌手专辑、同步歌词与高清 MV，内置短剧连播大厅。
    </td>
    <td width="50%" valign="top">
      <h3>🕹️ 全端遥控</h3>
      适配电视与盒子遥控操作，支持内置源自动更新与局域网跨端共享。
    </td>
  </tr>
</table>

---

## 🖼️ 界面预览

<p align="center">
  <img src="docs/screenshots/home-dark.png" alt="桌面首页" width="100%" />
  <br />
  <sub><b>桌面首页</b> · 支持暗色 / 浅色双主题切换</sub>
</p>

<table>
  <tr>
    <td width="33.3%" align="center">
      <img src="docs/screenshots/tv-mode.png" alt="TV 大屏遥控模式" />
      <br /><sub><b>📺 TV 大屏遥控模式</b></sub>
    </td>
    <td width="33.3%" align="center">
      <img src="docs/screenshots/live-hall.png" alt="电视直播大厅" />
      <br /><sub><b>📡 电视直播大厅</b></sub>
    </td>
    <td width="33.3%" align="center">
      <img src="docs/screenshots/music-hall.png" alt="音乐与高清 MV 大厅" />
      <br /><sub><b>🎵 音乐与高清 MV</b></sub>
    </td>
  </tr>
</table>

---

## 📦 安装与使用

### 1. 下载安装包（推荐）

前往 [**GitHub Releases**](https://github.com/bytesmiracle/LuminaTV/releases/latest) 下载对应系统的安装包：

| 平台 | 文件名 | 大小 | 使用方式 |
| :--- | :--- | :---: | :--- |
| 🪟 **Windows 10 / 11 (x64)** | `LuminaTV-Setup-Windows-x64.exe` | ~35 MB | 双击安装，支持桌面快捷方式、开机自启与在线更新 |
| 🍎 **macOS (Apple Silicon)** | `LuminaTV-macOS-arm64.dmg` | ~75 MB | 打开 DMG 拖进 `Applications` 即可运行 |
| 🤖 **Android 手机 / 平板 / TV** | `LuminaTV-Android.apk` | ~1.2 MB | 直接安装使用，内置本地服务与源库，也可切连局域网电脑端 |
| 🐧 **Linux / NAS** | `LuminaTV-Linux-Deploy.tar.gz` | ~18 MB | 解压后运行 `sudo bash install.sh` 注册系统服务 |

> [!NOTE]
> **免登录与局域网共享**
> - **打开即看**：观影无需登录。仅进入右上角 ⚙️「设置」时需要验证密码，安装包首次启动时会为每台机器随机生成初始密码，在运行本程序的电脑上打开「设置」即可看到（可在「设置 → 安全与密码」中随时修改）。
> - **局域网跨端共享**：默认监听 `2026` 端口。同一 Wi-Fi 下，手机、iPad 或电视浏览器打开 `http://<电脑局域网IP>:2026` 即可同步观看（iPhone / iPad 用 Safari 可「添加到主屏幕」）。

> [!TIP]
> **macOS 首次打开提示**
> 因采用开源自签名，首次启动若提示「无法验证开发者」或「已损坏」，在终端运行下面一行命令解除隔离即可：
> ```bash
> xattr -cr /Applications/LuminaTV.app && open /Applications/LuminaTV.app
> ```

### 2. Docker 部署（NAS / Linux 服务器）

提供 `linux/amd64` 与 `linux/arm64` 多架构镜像（内置源库与 `ffmpeg`）：

```bash
docker run -d --name luminatv \
  -p 2026:8080 \
  -e PASSWORD=你的管理密码 \
  -e AUTH_SCOPE=settings \
  --restart unless-stopped \
  ghcr.io/bytesmiracle/luminatv:latest
```

### 3. 源码运行

```bash
git clone https://github.com/bytesmiracle/LuminaTV.git
cd LuminaTV
npm install && npm run build && npm start
# 默认访问 http://localhost:2026
```

---

## ⚙️ 常用配置

桌面版安装目录下的 `LuminaTV.ini` 可按需修改（保存后重启生效）：

| 配置项 | 默认值 | 说明 |
| :--- | :---: | :--- |
| `port` | `2026` | 监听端口，被占用时会自动顺延 |
| `lan` | `true` | 是否允许局域网内其他设备访问 |
| `close_action` | `ask` | 关闭窗口行为：`ask`（询问）/ `tray`（最小化到托盘）/ `exit`（直接退出） |
| `proxy` | `auto` | 网络代理：`auto`（跟随系统代理）/ `direct`（直连）/ 自定义地址如 `http://127.0.0.1:7890` |
| `update_repo` | `bytesmiracle/LuminaTV` | 检查新版本的仓库地址，留空关闭自动检查 |

---

## 🙏 致谢与协议

- **致谢**：特别感谢开源项目 [**LibreTV (LibreSpark/LibreTV)**](https://github.com/LibreSpark/LibreTV) 提供的优秀基础与启发；同时感谢 Next.js、ArtPlayer、hls.js、mpegts.js、yt-dlp、FFmpeg 等开源项目，以及所有提交代码、反馈问题和分享源站的社区朋友。
- **开源协议**：遵循 [**AGPL-3.0**](LICENSE) 协议开源。
- **免责声明**：本项目仅提供播放器与公开接口聚合功能，不存储、不分发任何音视频内容，请遵守当地法律法规，仅限个人学习与交流使用。

---

<div align="center">
<sub>觉得好用的话，欢迎点一颗 ⭐ <b>Star</b> 支持一下</sub>
</div>
