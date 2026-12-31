import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { getCurrentAppVersion, LUMINA_GITHUB_REPO } from './app-version';
import { assertSha256, parseSha256Digest, sha256File } from './release-verify';

export type UpdateState =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'applying'
  | 'error';

export interface UpdaterStatus {
  currentVersion: string;
  latestVersion: string | null;
  releaseName: string | null;
  releaseNotes: string | null;
  releaseUrl: string | null;
  assetName: string | null;
  state: UpdateState;
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  canSelfUpdate: boolean;
  selfUpdateHint?: string;
  platform: NodeJS.Platform;
  error?: string;
  checkedAt?: number;
}

interface InstallTarget {
  kind: 'macos-app' | 'windows-portable' | 'linux-deploy' | 'dev';
  rootPath: string;
  canSelfUpdate: boolean;
  hint?: string;
}

interface InternalUpdater {
  status: UpdaterStatus;
  downloadedFilePath: string | null;
  /** 就绪安装包的 SHA-256，安装前再核对一次 */
  downloadedSha256: string | null;
  pendingDownload: { version: string; assetName: string; downloadUrl: string; expectedSize: number; sha256: string | null } | null;
  activeDownloadPromise: Promise<void> | null;
  activeCheckPromise: Promise<UpdaterStatus> | null;
}

const CHECK_TTL_MS = 30 * 60 * 1000;
const UPDATES_BASE_DIR = path.join(os.tmpdir(), 'luminatv-updates');
const GITHUB_MIRROR_PREFIXES = ['https://gh-proxy.com/', 'https://ghfast.top/'];

/** 为 GitHub Release 资源构建直连 + 国内镜像回退下载候选列表 */
export function buildDownloadCandidates(rawUrl: string): string[] {
  const trimmed = rawUrl.trim();
  if (!trimmed) return [];
  if (!/^https:\/\/github\.com\//i.test(trimmed)) return [trimmed];
  return [trimmed, ...GITHUB_MIRROR_PREFIXES.map((prefix) => `${prefix}${trimmed}`)];
}

/** 语义化版本比较：latest > current 返回 true */
export function isNewerVersion(latestRaw: string, currentRaw: string): boolean {
  const parse = (v: string) =>
    v
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
  const a = parse(latestRaw);
  const b = parse(currentRaw);
  const len = Math.max(a.length, b.length, 3);
  for (let i = 0; i < len; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) return av > bv;
  }
  return false;
}

export function expectedAssetName(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') return 'LuminaTV-macOS-arm64.dmg';
  if (platform === 'win32') return 'LuminaTV-Setup-Windows-x64.exe';
  return 'LuminaTV-Linux-Deploy.tar.gz';
}

export function detectInstallTarget(cwd: string = process.cwd(), platform: NodeJS.Platform = process.platform): InstallTarget {
  const normalized = path.resolve(cwd);
  if (platform === 'darwin') {
    const marker = `${path.sep}Contents${path.sep}Resources${path.sep}app`;
    const idx = normalized.indexOf(marker);
    if (idx > 0) {
      const appPath = normalized.slice(0, idx);
      if (appPath.endsWith('.app') && fs.existsSync(appPath)) {
        if (appPath.startsWith('/Volumes/') || appPath.includes('/AppTranslocation/')) {
          return {
            kind: 'macos-app',
            rootPath: appPath,
            canSelfUpdate: false,
            hint: '请先将 LuminaTV.app 拖入「应用程序」文件夹后再运行，才能使用一键自动更新（并避免每次重开）。',
          };
        }
        try {
          fs.accessSync(path.dirname(appPath), fs.constants.W_OK);
          return { kind: 'macos-app', rootPath: appPath, canSelfUpdate: true };
        } catch {
          return {
            kind: 'macos-app',
            rootPath: appPath,
            canSelfUpdate: false,
            hint: '当前安装目录无写入权限，请手动下载 DMG 覆盖安装或移至当前用户的应用程序目录。',
          };
        }
      }
    }
  } else if (platform === 'win32') {
    const parent = path.resolve(normalized, '..');
    if (fs.existsSync(path.join(parent, 'LuminaTV.exe'))) {
      return { kind: 'windows-portable', rootPath: parent, canSelfUpdate: true };
    }
  } else if (platform === 'linux') {
    const parent = path.resolve(normalized, '..');
    if (fs.existsSync(path.join(parent, 'start.sh')) && fs.existsSync(path.join(parent, 'app'))) {
      return { kind: 'linux-deploy', rootPath: parent, canSelfUpdate: true };
    }
  }
  return { kind: 'dev', rootPath: normalized, canSelfUpdate: false };
}

function getSingleton(): InternalUpdater {
  const g = globalThis as unknown as { __luminaUpdater?: InternalUpdater };
  if (!g.__luminaUpdater) {
    const target = detectInstallTarget();
    g.__luminaUpdater = {
      status: {
        currentVersion: getCurrentAppVersion(),
        latestVersion: null,
        releaseName: null,
        releaseNotes: null,
        releaseUrl: null,
        assetName: null,
        state: 'idle',
        progress: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        canSelfUpdate: target.canSelfUpdate,
        selfUpdateHint: target.hint,
        platform: process.platform,
      },
      downloadedFilePath: null,
      downloadedSha256: null,
      pendingDownload: null,
      activeDownloadPromise: null,
      activeCheckPromise: null,
    };
  }
  return g.__luminaUpdater;
}

export function getUpdaterStatus(): UpdaterStatus {
  const inst = getSingleton();
  return { ...inst.status };
}

export async function startBackgroundDownload(
  version: string,
  assetName: string,
  downloadUrl: string,
  expectedSize: number,
  sha256: string | null
): Promise<void> {
  const inst = getSingleton();
  if (inst.activeDownloadPromise) return inst.activeDownloadPromise;

  const task = (async () => {
    const cleanVer = path.basename(version).replace(/[^a-zA-Z0-9._-]/g, '');
    if (!/^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/.test(cleanVer)) {
      throw new Error('非法的版本号格式');
    }
    const cleanAsset = path.basename(assetName);
    const versionDir = path.join(UPDATES_BASE_DIR, cleanVer);
    const finalPath = path.join(versionDir, cleanAsset);
    const partPath = `${finalPath}.part`;

    await fsp.mkdir(versionDir, { recursive: true });

    // 若本地已提前缓存完整安装包，直接标记就绪
    try {
      const st = await fsp.stat(finalPath);
      if (
        sha256 &&
        st.isFile() &&
        (expectedSize <= 0 || st.size === expectedSize) &&
        st.size > 1024 * 1024 &&
        (await sha256File(finalPath)) === sha256
      ) {
        inst.downloadedSha256 = sha256;
        inst.downloadedFilePath = finalPath;
        inst.status = {
          ...inst.status,
          state: 'ready',
          progress: 100,
          downloadedBytes: st.size,
          totalBytes: st.size,
          error: undefined,
        };
        return;
      }
    } catch {
      // 文件不存在，继续下载
    }

    inst.status = {
      ...inst.status,
      state: 'downloading',
      progress: 0,
      downloadedBytes: 0,
      totalBytes: expectedSize,
      error: undefined,
    };

    try {
      // 没有官方摘要就无法识别镜像是否篡改，此时只允许 GitHub 直连
      const candidates = sha256 ? buildDownloadCandidates(downloadUrl) : [downloadUrl];
      let lastErr: unknown = null;
      let succeeded = false;

      for (const candidateUrl of candidates) {
        const dlAbort = new AbortController();
        let stallTimer: ReturnType<typeof setTimeout> | null = null;
        const bumpStall = () => {
          if (stallTimer) clearTimeout(stallTimer);
          stallTimer = setTimeout(() => {
            dlAbort.abort(new Error('下载安装包超时，正在切换线路重试'));
          }, 20_000);
        };
        const overallTimer = setTimeout(() => {
          dlAbort.abort(new Error('下载安装包总耗时过长，请稍后重试'));
        }, 240_000);
        bumpStall();

        try {
          await fsp.unlink(partPath).catch(() => {});
          const res = await fetch(candidateUrl, {
            headers: {
              'User-Agent': `LuminaTV/${getCurrentAppVersion()}`,
              Accept: 'application/octet-stream',
            },
            redirect: 'follow',
            signal: dlAbort.signal,
          });
          if (!res.ok || !res.body) {
            throw new Error(`下载更新包失败（HTTP ${res.status}）`);
          }
          const total = Number(res.headers.get('content-length') || expectedSize || 0);
          inst.status.totalBytes = total;
          inst.status.downloadedBytes = 0;
          inst.status.progress = 0;

          let downloaded = 0;
          const nodeStream = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream);
          nodeStream.on('data', (chunk: Buffer) => {
            bumpStall();
            downloaded += chunk.length;
            inst.status.downloadedBytes = downloaded;
            if (total > 0) {
              inst.status.progress = Math.min(99, Math.round((downloaded / total) * 100));
            }
          });

          const ws = fs.createWriteStream(partPath);
          await pipeline(nodeStream, ws);

          const st = await fsp.stat(partPath);
          if (total > 0 && st.size < total * 0.95) {
            await fsp.unlink(partPath).catch(() => {});
            throw new Error('更新包下载不完整');
          }

          if (sha256) await assertSha256(partPath, sha256);
          inst.downloadedSha256 = sha256 ?? (await sha256File(partPath));
          await fsp.rename(partPath, finalPath);
          inst.downloadedFilePath = finalPath;
          inst.pendingDownload = null;
          inst.status = {
            ...inst.status,
            state: 'ready',
            progress: 100,
            downloadedBytes: st.size,
            totalBytes: st.size,
            error: undefined,
          };
          succeeded = true;
          break;
        } catch (err) {
          lastErr = err;
          await fsp.unlink(partPath).catch(() => {});
        } finally {
          if (stallTimer) clearTimeout(stallTimer);
          clearTimeout(overallTimer);
        }
      }

      if (!succeeded) {
        throw lastErr instanceof Error ? lastErr : new Error('后台下载更新失败');
      }
    } catch (err) {
      await fsp.unlink(partPath).catch(() => {});
      const rawMsg = err instanceof Error ? err.message : '后台下载更新失败';
      const friendly =
        /timeout|aborted|ECONNREFUSED|ENOTFOUND|fetch failed/i.test(rawMsg)
          ? '无法连接 GitHub 下载更新包，请检查网络或开启代理后重试'
          : rawMsg;
      inst.status = {
        ...inst.status,
        state: 'error',
        error: friendly,
      };
    }
  })().finally(() => {
    inst.activeDownloadPromise = null;
  });

  inst.activeDownloadPromise = task;
  return task;
}

/** 若已发现新版本且处于等待闲时状态，触发后台静默下载 */
export function triggerPendingDownload(force = false): UpdaterStatus {
  const inst = getSingleton();
  if ((force || inst.status.state === 'available') && inst.pendingDownload && !inst.activeDownloadPromise) {
    const { version, assetName, downloadUrl, expectedSize, sha256 } = inst.pendingDownload;
    void startBackgroundDownload(version, assetName, downloadUrl, expectedSize, sha256);
  }
  return getUpdaterStatus();
}

export async function checkForUpdates(
  force = false,
  options: { allowDownload?: boolean } = {}
): Promise<UpdaterStatus> {
  const allowDownload = options.allowDownload ?? true;
  const inst = getSingleton();
  const now = Date.now();
  const target = detectInstallTarget();
  inst.status.canSelfUpdate = target.canSelfUpdate;
  inst.status.selfUpdateHint = target.hint;

  // 若已处于等待闲时下载状态且现在进入闲时，直接启动后台下载
  if (inst.status.state === 'available' && allowDownload && inst.pendingDownload) {
    return triggerPendingDownload();
  }

  // 已在下载、已就绪、正在应用或缓存未过期时直接返回当前状态
  if (
    inst.status.state === 'downloading' ||
    inst.status.state === 'applying' ||
    (!force && inst.status.state === 'ready') ||
    (!force && inst.status.state === 'available') ||
    (!force && inst.status.checkedAt && now - inst.status.checkedAt < CHECK_TTL_MS)
  ) {
    return getUpdaterStatus();
  }

  if (inst.activeCheckPromise) return inst.activeCheckPromise;

  const task = (async () => {
    inst.status = {
      ...inst.status,
      state: 'checking',
      error: undefined,
    };

    try {
      const res = await fetch(`https://api.github.com/repos/${LUMINA_GITHUB_REPO}/releases/latest`, {
        headers: {
          'User-Agent': `LuminaTV/${getCurrentAppVersion()}`,
          Accept: 'application/vnd.github+json',
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        throw new Error(`检查更新失败（HTTP ${res.status}）`);
      }

      const data = (await res.json()) as {
        tag_name?: string;
        name?: string;
        body?: string;
        html_url?: string;
        assets?: Array<{ name: string; browser_download_url: string; size: number; digest?: string | null }>;
      };

      const latestVersion = (data.tag_name || '').trim().replace(/^v/i, '');
      const currentVersion = getCurrentAppVersion();
      const wantedName = expectedAssetName();
      const asset = (data.assets || []).find((a) => a.name === wantedName) ?? null;

      inst.status = {
        ...inst.status,
        currentVersion,
        latestVersion: latestVersion || null,
        releaseName: data.name || (latestVersion ? `v${latestVersion}` : null),
        releaseNotes: data.body ? data.body.slice(0, 1800) : null,
        releaseUrl: data.html_url || `https://github.com/${LUMINA_GITHUB_REPO}/releases/latest`,
        assetName: asset?.name || null,
        checkedAt: Date.now(),
        error: undefined,
      };

      if (!latestVersion || !isNewerVersion(latestVersion, currentVersion)) {
        inst.status.state = 'up-to-date';
        return getUpdaterStatus();
      }

      // 有新版本：支持自更新且找到对应平台安装包时，闲时自动后台静默预下载；忙时先标记 available 待闲时拉取
      if (asset && target.canSelfUpdate) {
        inst.pendingDownload = {
          version: latestVersion,
          assetName: asset.name,
          downloadUrl: asset.browser_download_url,
          expectedSize: asset.size || 0,
          sha256: parseSha256Digest(asset.digest),
        };
        if (allowDownload || force) {
          triggerPendingDownload(true);
        } else {
          inst.status.state = 'available';
          inst.status.progress = 0;
          inst.status.totalBytes = asset.size || 0;
        }
      } else {
        inst.pendingDownload = null;
        inst.status.state = 'ready';
        inst.status.progress = 100;
      }

      return getUpdaterStatus();
    } catch (err) {
      inst.status = {
        ...inst.status,
        state: 'error',
        checkedAt: Date.now(),
        error: err instanceof Error ? err.message : '检查更新失败',
      };
      return getUpdaterStatus();
    }
  })().finally(() => {
    inst.activeCheckPromise = null;
  });

  inst.activeCheckPromise = task;
  return task;
}

export async function applyUpdateAndRestart(): Promise<{ ok: boolean; message: string }> {
  const inst = getSingleton();
  const target = detectInstallTarget();

  if (!target.canSelfUpdate) {
    return {
      ok: false,
      message: target.hint || '当前为源码/开发运行环境，请点击前往 GitHub Release 页面下载新版。',
    };
  }
  if (inst.status.state !== 'ready' || !inst.downloadedFilePath || !fs.existsSync(inst.downloadedFilePath)) {
    return {
      ok: false,
      message: '更新包尚未下载完成，请稍候片刻再试。',
    };
  }

  inst.status.state = 'applying';
  const pkgPath = inst.downloadedFilePath;
  // 安装包放在公共临时目录，下载后可能被其他程序改动，执行前必须复核
  try {
    if (!inst.downloadedSha256) throw new Error('更新包缺少校验信息');
    await assertSha256(pkgPath, inst.downloadedSha256);
  } catch (err) {
    await fsp.unlink(pkgPath).catch(() => {});
    inst.downloadedFilePath = null;
    inst.downloadedSha256 = null;
    const message = `更新包校验失败，请重新检查更新：${err instanceof Error ? err.message : '未知错误'}`;
    inst.status = { ...inst.status, state: 'error', error: message };
    return { ok: false, message };
  }
  const stamp = Date.now();

  if (target.kind === 'macos-app') {
    const scriptPath = path.join(UPDATES_BASE_DIR, `apply-mac-${stamp}.sh`);
    const logPath = path.join(UPDATES_BASE_DIR, 'apply-mac.log');
    const appPath = target.rootPath;
    const mntPath = path.join(UPDATES_BASE_DIR, `mnt-${stamp}`);
    const script = `#!/bin/bash
set -e
MNT_PATH="$1"
PKG_PATH="$2"
APP_PATH="$3"
SCRIPT_PATH="$4"
PID_TARGET="$5"
LOG_PATH="$6"
exec >"$LOG_PATH" 2>&1
echo "[LuminaTV Updater] Starting macOS update at $(date)"
sleep 1.2
osascript -e 'quit app "LuminaTV"' >/dev/null 2>&1 || true
sleep 1
pkill -x LuminaTV >/dev/null 2>&1 || true
kill -9 "$PID_TARGET" >/dev/null 2>&1 || true
hdiutil detach "$MNT_PATH" -force -quiet >/dev/null 2>&1 || true
mkdir -p "$MNT_PATH"
hdiutil attach -nobrowse -readonly -mountpoint "$MNT_PATH" "$PKG_PATH"
if [ -d "$MNT_PATH/LuminaTV.app" ]; then
  rm -rf "$APP_PATH.bak"
  mv "$APP_PATH" "$APP_PATH.bak"
  if ditto "$MNT_PATH/LuminaTV.app" "$APP_PATH"; then
    xattr -cr "$APP_PATH" >/dev/null 2>&1 || true
    codesign --verify --deep "$APP_PATH" >/dev/null 2>&1 || codesign --force --deep --sign - --identifier com.luminatv.app "$APP_PATH" >/dev/null 2>&1 || true
    rm -rf "$APP_PATH.bak"
  else
    rm -rf "$APP_PATH"
    mv "$APP_PATH.bak" "$APP_PATH"
    echo "[LuminaTV Updater] ditto failed, rolled back"
    hdiutil detach "$MNT_PATH" -force -quiet >/dev/null 2>&1 || true
    rmdir "$MNT_PATH" >/dev/null 2>&1 || true
    exit 1
  fi
fi
hdiutil detach "$MNT_PATH" -force -quiet >/dev/null 2>&1 || true
rmdir "$MNT_PATH" >/dev/null 2>&1 || true
echo "[LuminaTV Updater] Launching updated app: $APP_PATH"
open -n "$APP_PATH"
rm -f "$SCRIPT_PATH"
`;
    await fsp.writeFile(scriptPath, script, { mode: 0o755 });
    const child = spawn('/bin/bash', [scriptPath, mntPath, pkgPath, appPath, scriptPath, String(process.pid), logPath], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    return { ok: true, message: '正在安装新版本并重启 LuminaTV...' };
  }

  if (target.kind === 'windows-portable') {
    // 先释放当前目录的 LuminaTV.exe 与 Node 进程，再调用 NSIS /S 静默覆盖安装（不加 /T，避免误杀安装器）
    const scriptPath = path.join(UPDATES_BASE_DIR, `apply-win-${stamp}.ps1`);
    const logPath = path.join(UPDATES_BASE_DIR, 'apply-win.log');
    const rootPath = target.rootPath;
    const script = `param(
  [string]$PkgPath,
  [string]$RootPath,
  [string]$ScriptPath,
  [int]$NodePid,
  [string]$LogPath
)
$ErrorActionPreference = 'Continue'
Start-Sleep -Milliseconds 1200
"[LuminaTV Updater] Stopping old processes under $RootPath" | Out-File -FilePath $LogPath -Encoding UTF8
Get-Process -Name 'LuminaTV' -ErrorAction SilentlyContinue | Where-Object {
  $_.Path -and $_.Path.StartsWith($RootPath, [System.StringComparison]::OrdinalIgnoreCase)
} | Stop-Process -Force -ErrorAction SilentlyContinue
if ($NodePid -gt 0) {
  Stop-Process -Id $NodePid -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Milliseconds 700
"[LuminaTV Updater] Running $PkgPath /S /D=$RootPath" | Out-File -FilePath $LogPath -Append -Encoding UTF8
$p = Start-Process -FilePath $PkgPath -ArgumentList @('/S', "/D=$RootPath") -WindowStyle Hidden -PassThru
$p.WaitForExit()
"[LuminaTV Updater] Setup finished with code $($p.ExitCode)" | Out-File -FilePath $LogPath -Append -Encoding UTF8
Remove-Item -Force -LiteralPath $ScriptPath -ErrorAction SilentlyContinue
`;
    await fsp.writeFile(scriptPath, script, 'utf8');
    const psArgs = [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-WindowStyle',
      'Hidden',
      '-File',
      scriptPath,
      '-PkgPath',
      pkgPath,
      '-RootPath',
      rootPath,
      '-ScriptPath',
      scriptPath,
      '-NodePid',
      String(process.pid),
      '-LogPath',
      logPath,
    ];
    const quoteWinArg = (s: string) => (/[ \t"&()^<>|]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);
    const updaterCmdLine = ['powershell.exe', ...psArgs].map(quoteWinArg).join(' ');

    // 通过 WMI Win32_Process.Create 由系统 WmiPrvSE 服务拉起更新脚本，彻底脱离旧版启动器的 Job Object，
    // 避免 libuv detached:true (CREATE_BREAKAWAY_FROM_JOB) 返回 EACCES 或杀旧进程时连带杀死安装器。
    const launchedViaWmi = await new Promise<boolean>((resolve) => {
      const helper = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-WindowStyle',
          'Hidden',
          '-Command',
          '$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:LUMINA_UPDATER_CMD }; if ($r.ReturnValue -eq 0) { exit 0 } else { exit 1 }',
        ],
        {
          stdio: 'ignore',
          windowsHide: true,
          env: { ...process.env, LUMINA_UPDATER_CMD: updaterCmdLine },
        }
      );
      const timer = setTimeout(() => {
        try { helper.kill(); } catch { /* ignore */ }
        resolve(false);
      }, 8000);
      helper.on('error', () => {
        clearTimeout(timer);
        resolve(false);
      });
      helper.on('exit', (code) => {
        clearTimeout(timer);
        resolve(code === 0);
      });
    });

    if (!launchedViaWmi) {
      const detachedOk = await new Promise<boolean>((resolve) => {
        const child = spawn('powershell.exe', psArgs, {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
        child.once('error', () => resolve(false));
        child.once('spawn', () => {
          child.unref();
          resolve(true);
        });
      });
      if (!detachedOk) {
        inst.status = { ...inst.status, state: 'ready' };
        return {
          ok: false,
          message: '无法启动自动更新进程，请点击「前往 GitHub 下载」手动覆盖安装。',
        };
      }
    }
    return { ok: true, message: '正在静默安装新版本并重启 LuminaTV...' };
  }

  // Linux deploy
  const scriptPath = path.join(UPDATES_BASE_DIR, `apply-linux-${stamp}.sh`);
  const rootPath = target.rootPath;
  const stageDir = path.join(UPDATES_BASE_DIR, `stage-${stamp}`);
  const script = `#!/bin/bash
set -e
STAGE_DIR="$1"
PKG_PATH="$2"
ROOT_PATH="$3"
SCRIPT_PATH="$4"
PID_TARGET="$5"
sleep 1.2
mkdir -p "$STAGE_DIR"
tar -xzf "$PKG_PATH" -C "$STAGE_DIR"
ENV_BAK=""
if [ -f "$ROOT_PATH/app/.env" ]; then
  ENV_BAK=$(cat "$ROOT_PATH/app/.env")
fi
SRC_APP="$STAGE_DIR/LuminaTV-Linux-Deploy/app"
if [ -d "$SRC_APP" ]; then
  rm -rf "$ROOT_PATH/app.bak"
  mv "$ROOT_PATH/app" "$ROOT_PATH/app.bak"
  cp -R "$SRC_APP" "$ROOT_PATH/app"
  if [ -n "$ENV_BAK" ]; then
    printf "%s" "$ENV_BAK" > "$ROOT_PATH/app/.env"
  fi
  rm -rf "$ROOT_PATH/app.bak"
fi
rm -rf "$STAGE_DIR"
if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files | grep -q luminatv; then
  systemctl restart luminatv || true
else
  kill -TERM "$PID_TARGET" >/dev/null 2>&1 || true
fi
rm -f "$SCRIPT_PATH"
`;
  await fsp.writeFile(scriptPath, script, { mode: 0o755 });
  const child = spawn('/bin/bash', [scriptPath, stageDir, pkgPath, rootPath, scriptPath, String(process.pid)], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  return { ok: true, message: '正在更新并重启服务...' };
}
