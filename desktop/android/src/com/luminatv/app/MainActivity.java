package com.luminatv.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.DownloadManager;
import android.app.UiModeManager;
import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.URLUtil;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 光影 LuminaTV 通用安卓端（支持 Android TV 电视遥控 / 平板 / 手机）：
 * - 自动扫描同网段局域网服务端 + 多节点历史记忆 + 手动 URL 输入；
 * - 硬件加速 WebView + 全屏视频横屏接管 + 系统级 DownloadManager / Blob 落盘下载；
 * - 针对 TV 遥控器（D-pad 方向键、确认、媒体键、菜单键切服）注入高可见金色焦点环与自动滚入可视区。
 */
public class MainActivity extends Activity {

    private static final String PREFS = "luminatv_android";
    private static final String KEY_SERVERS = "saved_servers_v1";
    private static final String KEY_LAST_URL = "last_server_url";
    private static final String KEY_MODE = "launch_mode_v1";
    private static final String KEY_LAST_VER_CODE = "last_apk_ver_code";
    private static final String MODE_STANDALONE = "standalone";
    private static final String MODE_LAN = "lan";

    private FrameLayout rootContainer;
    private WebView webView;
    private View customFullscreenView;
    private View diagOverlay;
    private View splashOverlay;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private LuminaLocalServer localServer;
    private int localPort = 28619;
    private boolean inHub = false;
    private boolean standaloneMode = true;
    private boolean isTvDevice = false;
    private long lastBackPressMs = 0L;
    private String currentServerUrl = "";
    private volatile String lastFatalJsError = "";
    private Runnable bootWatchdogRunnable;
    private ExecutorService scanPool;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        UiModeManager uiMode = (UiModeManager) getSystemService(Context.UI_MODE_SERVICE);
        PackageManager pm = getPackageManager();
        isTvDevice = (uiMode != null && uiMode.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION)
                || pm.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
                || pm.hasSystemFeature("android.hardware.type.television")
                || !pm.hasSystemFeature(PackageManager.FEATURE_TOUCHSCREEN);

        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().setBackgroundDrawable(new ColorDrawable(Color.parseColor("#0c0c0f")));

        rootContainer = new FrameLayout(this);
        rootContainer.setBackgroundColor(Color.parseColor("#0c0c0f"));
        setContentView(rootContainer);

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#0c0c0f"));
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        rootContainer.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));

        showSplashOverlay();
        configureWebView();
        webView.requestFocus();

        // 覆盖升级 APK 时自动清理旧版 WebView 磁盘缓存与历史，杜绝旧 index.html 引用旧 chunk 哈希导致 ChunkLoadError
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        try {
            int curVer = getPackageManager().getPackageInfo(getPackageName(), 0).versionCode;
            int prevVer = prefs.getInt(KEY_LAST_VER_CODE, -1);
            if (prevVer != curVer) {
                webView.clearCache(true);
                webView.clearHistory();
                prefs.edit().putInt(KEY_LAST_VER_CODE, curVer).apply();
            }
        } catch (Exception ignored) {}

        try {
            localServer = new LuminaLocalServer(this);
            localPort = localServer.start();
        } catch (Exception e) {
            Toast.makeText(this, "本地网关启动失败：" + e.getMessage(), Toast.LENGTH_LONG).show();
        }

        // 默认进入单机独立运行模式；若用户主动切换并保存过局域网服务模式则直连上次地址
        String savedMode = prefs.getString(KEY_MODE, MODE_STANDALONE);
        String lastUrl = prefs.getString(KEY_LAST_URL, "");
        if (MODE_LAN.equals(savedMode) && lastUrl != null && lastUrl.startsWith("http")) {
            connectToServer(lastUrl);
        } else {
            startStandaloneMode();
        }
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void configureWebView() {
        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setMediaPlaybackRequiresUserGesture(false);
        ws.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        ws.setUseWideViewPort(true);
        ws.setLoadWithOverviewMode(true);
        ws.setAllowFileAccess(true);
        // 允许海报图片使用磁盘缓存（大幅提升 TV 滑动流畅度）；APK 升级时 onCreate 已清缓存，index.html 服务端也带 no-store
        ws.setCacheMode(WebSettings.LOAD_DEFAULT);
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);

        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);

        webView.addJavascriptInterface(new LuminaBridge(), "LuminaBridge");

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                if (cm != null && cm.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                    String msg = cm.message();
                    if (msg != null && (msg.contains("SyntaxError") || msg.contains("ReferenceError") || msg.contains("TypeError"))) {
                        if (lastFatalJsError.isEmpty()) {
                            lastFatalJsError = msg + " (" + cm.sourceId() + ":" + cm.lineNumber() + ")";
                        }
                    }
                }
                return super.onConsoleMessage(cm);
            }

            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customFullscreenView != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                customFullscreenView = view;
                customViewCallback = callback;
                webView.setVisibility(View.GONE);
                rootContainer.addView(view, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                ));
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
                enterImmersive();
            }

            @Override
            public void onHideCustomView() {
                if (customFullscreenView == null) return;
                rootContainer.removeView(customFullscreenView);
                customFullscreenView = null;
                if (customViewCallback != null) {
                    customViewCallback.onCustomViewHidden();
                    customViewCallback = null;
                }
                webView.setVisibility(View.VISIBLE);
                if (!isTvDevice) {
                    setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                }
                exitImmersive();
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String url = request.getUrl().toString();
                return !(url.startsWith("http://") || url.startsWith("https://") || url.startsWith("file://"));
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (!inHub) {
                    injectTvAndTouchEnhancements();
                    scheduleBootWatchdog();
                    webView.postDelayed(new Runnable() {
                        @Override
                        public void run() {
                            hideSplashOverlay();
                        }
                    }, 450L);
                } else {
                    hideSplashOverlay();
                    hideDiagOverlay();
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (!inHub && request != null && request.isForMainFrame()) {
                    String err = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                            ? String.valueOf(error.getDescription())
                            : "无法连接到服务器";
                    openHub("无法连接到 " + currentServerUrl + "（" + err + "），请检查同一 Wi-Fi 或切换可用服务器");
                }
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                // 低内存电视盒子杀掉 WebView 渲染进程时自动重建恢复，避免整应用直接闪退
                runOnUiThread(() -> {
                    try {
                        hideDiagOverlay();
                        if (webView != null) {
                            rootContainer.removeView(webView);
                            webView.destroy();
                        }
                        webView = new WebView(MainActivity.this);
                        webView.setBackgroundColor(Color.parseColor("#0c0c0f"));
                        rootContainer.addView(webView, new FrameLayout.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT,
                                ViewGroup.LayoutParams.MATCH_PARENT
                        ));
                        configureWebView();
                        if (standaloneMode) {
                            startStandaloneMode();
                        } else if (currentServerUrl != null && currentServerUrl.startsWith("http")) {
                            webView.loadUrl(currentServerUrl);
                        } else {
                            startStandaloneMode();
                        }
                    } catch (Exception ignored) {}
                });
                return true;
            }
        });

        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            if (url == null) return;
            if (url.startsWith("blob:")) {
                // 把前端内存 Blob 转存到系统 Downloads 目录
                String guessed = URLUtil.guessFileName(url, contentDisposition, mimeType);
                if (guessed == null || guessed.isEmpty() || guessed.endsWith(".bin")) {
                    guessed = "LuminaTV_" + System.currentTimeMillis() + ".mp4";
                }
                final String safeName = guessed.replaceAll("[\\\\/:*?\"<>|]", "_");
                final String qUrl = JSONObject.quote(url);
                final String qName = JSONObject.quote(safeName);
                String js = "(function(){try{fetch(" + qUrl + ").then(r=>r.blob()).then(b=>{const fr=new FileReader();fr.onloadend=()=>window.LuminaBridge.saveBase64Download(" + qName + ",fr.result);fr.readAsDataURL(b);});}catch(e){}})();";
                webView.evaluateJavascript(js, null);
                return;
            }
            if (url.startsWith("http://127.0.0.1:") || url.startsWith("http://localhost:")) {
                saveLoopbackDownload(url, contentDisposition, mimeType);
                return;
            }
            try {
                DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                String fileName = URLUtil.guessFileName(url, contentDisposition, mimeType);
                req.setTitle(fileName);
                req.setDescription("正在下载 " + fileName);
                req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName);
                DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
                if (dm != null) {
                    dm.enqueue(req);
                    Toast.makeText(MainActivity.this, "已交给系统下载管理器：" + fileName, Toast.LENGTH_SHORT).show();
                }
            } catch (Exception ex) {
                Toast.makeText(MainActivity.this, "下载失败：" + ex.getMessage(), Toast.LENGTH_SHORT).show();
            }
        });
    }

    private void hideDiagOverlay() {
        if (bootWatchdogRunnable != null) {
            webView.removeCallbacks(bootWatchdogRunnable);
            bootWatchdogRunnable = null;
        }
        if (diagOverlay != null) {
            rootContainer.removeView(diagOverlay);
            diagOverlay = null;
        }
    }

    private void scheduleBootWatchdog() {
        if (bootWatchdogRunnable != null) {
            webView.removeCallbacks(bootWatchdogRunnable);
        }
        bootWatchdogRunnable = () -> {
            if (inHub || webView == null) return;
            webView.evaluateJavascript(
                    "(function(){try{var t=(document.body&&document.body.innerText||'').trim();return t.length>0?'OK':'BLANK';}catch(e){return 'ERR:'+e;}})()",
                    value -> {
                        if (inHub) return;
                        boolean ok = value != null && value.contains("OK");
                        if (!ok) {
                            showDiagOverlay(lastFatalJsError);
                        } else {
                            hideDiagOverlay();
                        }
                    }
            );
        };
        webView.postDelayed(bootWatchdogRunnable, 6500);
    }

    private void showDiagOverlay(String jsErr) {
        hideDiagOverlay();
        String ua = "";
        try { ua = webView.getSettings().getUserAgentString(); } catch (Exception ignored) {}
        String chromeVer = "未知";
        if (ua != null) {
            java.util.regex.Matcher m = java.util.regex.Pattern.compile("Chrome/([0-9.]+)").matcher(ua);
            if (m.find()) chromeVer = m.group(1);
        }

        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(Color.parseColor("#0e0e13"));
        int pad = (int) (32 * getResources().getDisplayMetrics().density);
        box.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText("光影 LuminaTV — 页面未能正常渲染");
        title.setTextColor(Color.parseColor("#f59e0b"));
        title.setTextSize(20);
        title.setGravity(Gravity.CENTER);
        box.addView(title);

        String appVer = "未知";
        try {
            appVer = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception ignored) {}

        TextView info = new TextView(this);
        StringBuilder sb = new StringBuilder();
        sb.append("\n应用版本：LuminaTV v").append(appVer)
                .append("\n当前设备：").append(Build.MANUFACTURER).append(" ").append(Build.MODEL)
                .append("（Android ").append(Build.VERSION.RELEASE).append("）")
                .append("\n系统 WebView 内核：Chrome/").append(chromeVer);
        if (jsErr != null && !jsErr.isEmpty()) {
            sb.append("\n错误详情：").append(jsErr.length() > 180 ? jsErr.substring(0, 180) + "…" : jsErr);
        }
        sb.append("\n\n排查建议：1）请先确认已升级到最新版 LuminaTV APK；")
                .append("\n2）若仍无法显示，可能是老电视/盒子内置的 Android System WebView 过旧，建议 U 盘升级 WebView 后重启应用。");
        info.setText(sb.toString());
        info.setTextColor(Color.parseColor("#d4d4d8"));
        info.setTextSize(14);
        info.setGravity(Gravity.CENTER);
        box.addView(info);

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        actions.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams ap = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        ap.topMargin = pad;
        box.addView(actions, ap);

        Button retryBtn = new Button(this);
        retryBtn.setText("重新加载");
        retryBtn.setFocusable(true);
        retryBtn.setOnClickListener(v -> {
            lastFatalJsError = "";
            hideDiagOverlay();
            webView.reload();
        });
        actions.addView(retryBtn);

        Button hubBtn = new Button(this);
        hubBtn.setText("切换局域网服务");
        hubBtn.setFocusable(true);
        hubBtn.setOnClickListener(v -> {
            hideDiagOverlay();
            openHub("");
        });
        actions.addView(hubBtn);

        diagOverlay = box;
        rootContainer.addView(box, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        retryBtn.requestFocus();
    }

    private void openHub(String errorMessage) {
        inHub = true;
        runOnUiThread(() -> {
            webView.loadUrl("file:///android_asset/hub.html");
            if (errorMessage != null && !errorMessage.isEmpty()) {
                webView.postDelayed(() -> {
                    String safe = JSONObject.quote(errorMessage);
                    webView.evaluateJavascript("window.__onInitError && window.__onInitError(" + safe + ");", null);
                }, 400);
            }
        });
    }

    private void startStandaloneMode() {
        inHub = false;
        standaloneMode = true;
        currentServerUrl = "http://127.0.0.1:" + localPort;
        getSharedPreferences(PREFS, MODE_PRIVATE)
                .edit()
                .putString(KEY_MODE, MODE_STANDALONE)
                .apply();
        runOnUiThread(() -> webView.loadUrl(currentServerUrl + "/"));
    }

    private void connectToServer(String rawUrl) {
        String clean = rawUrl.trim().replaceAll("/+$", "");
        currentServerUrl = clean;
        inHub = false;
        standaloneMode = false;

        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        Set<String> list = new LinkedHashSet<>();
        list.add(clean);
        try {
            JSONArray old = new JSONArray(prefs.getString(KEY_SERVERS, "[]"));
            for (int i = 0; i < old.length() && list.size() < 6; i++) {
                String u = old.optString(i, "").trim();
                if (u.startsWith("http")) list.add(u);
            }
        } catch (Exception ignored) {}

        prefs.edit()
                .putString(KEY_MODE, MODE_LAN)
                .putString(KEY_LAST_URL, clean)
                .putString(KEY_SERVERS, new JSONArray(list).toString())
                .apply();

        runOnUiThread(() -> webView.loadUrl(clean));
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private void showSplashOverlay() {
        if (splashOverlay != null) return;
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(Color.parseColor("#0c0b0e"));

        TextView title = new TextView(this);
        title.setText("光影 · LuminaTV");
        title.setTextColor(Color.parseColor("#f5f2ed"));
        title.setTextSize(26);
        title.setGravity(Gravity.CENTER);
        box.addView(title);

        ProgressBar pb = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        pb.setIndeterminate(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            pb.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(Color.parseColor("#f59e0b")));
        }
        LinearLayout.LayoutParams pblp = new LinearLayout.LayoutParams(dp(220), dp(10));
        pblp.topMargin = dp(20);
        box.addView(pb, pblp);

        TextView sub = new TextView(this);
        sub.setText("正在启动本地服务与界面，请稍候...");
        sub.setTextColor(Color.parseColor("#a8a29e"));
        sub.setTextSize(14);
        sub.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams sublp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        sublp.topMargin = dp(12);
        box.addView(sub, sublp);

        splashOverlay = box;
        rootContainer.addView(splashOverlay, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private void hideSplashOverlay() {
        if (splashOverlay != null) {
            rootContainer.removeView(splashOverlay);
            splashOverlay = null;
        }
    }

    private void injectTvAndTouchEnhancements() {
        // 仅在 Android TV 遥控器（D-pad）模式下注入高亮焦点环，避免手机/平板触屏输入出现多余外边框；
        // 且使用 :focus-visible 并避开输入框，防止搜片框产生双层黄框错位。
        String js = "(function(){"
                + "if(window.__luminaAndroidInit) return;"
                + "window.__luminaAndroidInit=true;"
                + (isTvDevice
                ? "window.__luminaTv=true;try{window.dispatchEvent(new Event('lumina:tv-mode-change'));window.dispatchEvent(new Event('popstate'));}catch(_){}"
                : "")
                + "})();";
        webView.evaluateJavascript(js, null);
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int code = event.getKeyCode();
        // Android TV 遥控器方向键 + OK 确认键统一由原生层拦截并直接派发给前端空间导航，
        // 避免 Android WebView 自带的残缺焦点引擎抢占按键导致方向错乱、卡顿或失焦
        if (isTvDevice && !inHub && customFullscreenView == null && diagOverlay == null) {
            String jsKey = null;
            if (code == KeyEvent.KEYCODE_DPAD_UP) jsKey = "ArrowUp";
            else if (code == KeyEvent.KEYCODE_DPAD_DOWN) jsKey = "ArrowDown";
            else if (code == KeyEvent.KEYCODE_DPAD_LEFT) jsKey = "ArrowLeft";
            else if (code == KeyEvent.KEYCODE_DPAD_RIGHT) jsKey = "ArrowRight";
            else if (code == KeyEvent.KEYCODE_DPAD_CENTER || code == KeyEvent.KEYCODE_ENTER) jsKey = "Enter";
            if (jsKey != null) {
                if (event.getAction() == KeyEvent.ACTION_DOWN) {
                    final String k = jsKey;
                    webView.evaluateJavascript(
                            "window.dispatchEvent(new KeyboardEvent('keydown',{key:'" + k + "',code:'" + k + "',bubbles:true,cancelable:true}));",
                            null
                    );
                }
                return true;
            }
        }
        // 老旧电视 WebView（Chromium 66~83）常把遥控器 OK 键（DPAD_CENTER）识别为 Unidentified 而非 Enter，统一转为 ENTER
        if (code == KeyEvent.KEYCODE_DPAD_CENTER && !inHub && diagOverlay == null) {
            KeyEvent mapped = new KeyEvent(
                    event.getDownTime(),
                    event.getEventTime(),
                    event.getAction(),
                    KeyEvent.KEYCODE_ENTER,
                    event.getRepeatCount(),
                    event.getMetaState(),
                    event.getDeviceId(),
                    event.getScanCode(),
                    event.getFlags(),
                    event.getSource()
            );
            return super.dispatchKeyEvent(mapped);
        }
        if (event.getAction() == KeyEvent.ACTION_DOWN) {
            // TV 遥控器 MENU 键：一键切回服务器选择/扫描页
            if (code == KeyEvent.KEYCODE_MENU) {
                if (inHub) return true;
                openHub("");
                return true;
            }
            // 遥控器媒体控制键转发给前端视频/音乐播放器
            if (!inHub) {
                if (code == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE || code == KeyEvent.KEYCODE_MEDIA_PLAY || code == KeyEvent.KEYCODE_MEDIA_PAUSE) {
                    webView.evaluateJavascript("window.dispatchEvent(new KeyboardEvent('keydown',{key:' ',code:'Space',bubbles:true}));", null);
                    return true;
                }
                if (code == KeyEvent.KEYCODE_MEDIA_FAST_FORWARD) {
                    webView.evaluateJavascript("window.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));", null);
                    return true;
                }
                if (code == KeyEvent.KEYCODE_MEDIA_REWIND) {
                    webView.evaluateJavascript("window.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}));", null);
                    return true;
                }
                if (code == KeyEvent.KEYCODE_MEDIA_NEXT) {
                    webView.evaluateJavascript("window.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));", null);
                    return true;
                }
                if (code == KeyEvent.KEYCODE_MEDIA_PREVIOUS) {
                    webView.evaluateJavascript("window.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}));", null);
                    return true;
                }
            }
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    public void onBackPressed() {
        if (diagOverlay != null) {
            hideDiagOverlay();
            return;
        }
        if (customFullscreenView != null) {
            webView.evaluateJavascript("document.fullscreenElement && document.exitFullscreen();", null);
            return;
        }
        // TV 模式下优先把返回键作为 Escape 派发给前端（关闭详情弹窗、搜片键盘、直播/短剧/点播抽屉等），仅在前端未消费时才回退或退出
        if (!inHub && webView != null) {
            webView.evaluateJavascript(
                    "(function(){try{if(document.fullscreenElement){document.exitFullscreen();return 'HANDLED';}"
                            + "var ev=new KeyboardEvent('keydown',{key:'Escape',code:'Escape',keyCode:27,which:27,bubbles:true,cancelable:true});"
                            + "var target=document.activeElement||document.body||window;"
                            + "target.dispatchEvent(ev);"
                            + "return ev.defaultPrevented?'HANDLED':'PASS';}catch(e){return 'PASS';}})()",
                    res -> {
                        if (res != null && res.contains("HANDLED")) return;
                        runOnUiThread(this::handleNativeBackFallback);
                    }
            );
            return;
        }
        handleNativeBackFallback();
    }

    private void handleNativeBackFallback() {
        if (!inHub && webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        long now = System.currentTimeMillis();
        if (!inHub && !standaloneMode) {
            if (now - lastBackPressMs < 1500L) {
                openHub("");
                return;
            }
            lastBackPressMs = now;
            Toast.makeText(this, "再按一次返回切换服务器", Toast.LENGTH_SHORT).show();
            return;
        }
        if (now - lastBackPressMs < 1800L) {
            super.onBackPressed();
        } else {
            lastBackPressMs = now;
            Toast.makeText(this, "再按一次退出光影 LuminaTV", Toast.LENGTH_SHORT).show();
        }
    }

    private void saveLoopbackDownload(final String url, final String contentDisposition, final String mimeType) {
        final String guessed = URLUtil.guessFileName(url, contentDisposition, mimeType)
                .replaceAll("[\\\\/:*?\"<>|]", "_");
        Toast.makeText(this, "开始下载 " + guessed, Toast.LENGTH_SHORT).show();
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(30_000);
                int code = conn.getResponseCode();
                if (code < 200 || code >= 300) throw new Exception("HTTP " + code);
                String ct = conn.getContentType();
                String finalName = guessed;
                if (finalName.endsWith(".bin")) {
                    finalName = URLUtil.guessFileName(url, conn.getHeaderField("Content-Disposition"), ct)
                            .replaceAll("[\\\\/:*?\"<>|]", "_");
                }
                try (InputStream is = conn.getInputStream()) {
                    writeStreamToDownloads(finalName, ct != null ? ct : "application/octet-stream", is);
                }
                final String showName = finalName;
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "已保存到 Downloads/" + showName, Toast.LENGTH_LONG).show());
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "下载失败：" + e.getMessage(), Toast.LENGTH_SHORT).show());
            } finally {
                if (conn != null) conn.disconnect();
            }
        }, "LuminaDownload").start();
    }

    private void writeStreamToDownloads(String filename, String mimeType, InputStream in) throws Exception {
        byte[] buf = new byte[16 * 1024];
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentValues cv = new ContentValues();
            cv.put(MediaStore.MediaColumns.DISPLAY_NAME, filename);
            cv.put(MediaStore.MediaColumns.MIME_TYPE, mimeType);
            cv.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
            if (uri == null) throw new Exception("无法创建系统下载文件");
            try (OutputStream os = getContentResolver().openOutputStream(uri)) {
                if (os == null) throw new Exception("无法写入下载流");
                int n;
                while ((n = in.read(buf)) != -1) os.write(buf, 0, n);
            }
        } else {
            File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
            if (!dir.exists()) dir.mkdirs();
            File out = new File(dir, filename);
            try (FileOutputStream fos = new FileOutputStream(out)) {
                int n;
                while ((n = in.read(buf)) != -1) fos.write(buf, 0, n);
            }
        }
    }

    private void enterImmersive() {
        View decor = getWindow().getDecorView();
        decor.setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
        );
    }

    private void exitImmersive() {
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
    }

    @Override
    protected void onDestroy() {
        if (scanPool != null) scanPool.shutdownNow();
        if (localServer != null) localServer.stop();
        super.onDestroy();
    }

    private class LuminaBridge {
        @JavascriptInterface
        public String getDeviceLabel() {
            if (isTvDevice) return "Android TV / 电视盒模式";
            int screenLayout = getResources().getConfiguration().screenLayout & Configuration.SCREENLAYOUT_SIZE_MASK;
            if (screenLayout >= Configuration.SCREENLAYOUT_SIZE_LARGE) return "Android 平板模式";
            return "Android 手机模式";
        }

        @JavascriptInterface
        public String getSavedServers() {
            return getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_SERVERS, "[]");
        }

        @JavascriptInterface
        public void connect(String url) {
            connectToServer(url);
        }

        @JavascriptInterface
        public void startStandalone() {
            startStandaloneMode();
        }

        @JavascriptInterface
        public void openServerHub() {
            openHub("");
        }

        @JavascriptInterface
        public void saveBase64Download(String filename, String dataUrl) {
            try {
                int comma = dataUrl.indexOf(',');
                if (comma < 0) return;
                byte[] bytes = Base64.decode(dataUrl.substring(comma + 1), Base64.DEFAULT);
                writeStreamToDownloads(filename, "video/mp4", new ByteArrayInputStream(bytes));
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "已保存到 Downloads/" + filename, Toast.LENGTH_LONG).show());
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "保存失败：" + e.getMessage(), Toast.LENGTH_SHORT).show());
            }
        }

        private final AtomicInteger lanScanGen = new AtomicInteger(0);

        @JavascriptInterface
        public void startLanScan() {
            final int myGen = lanScanGen.incrementAndGet();
            if (scanPool != null) scanPool.shutdownNow();
            final ExecutorService pool = Executors.newFixedThreadPool(36);
            scanPool = pool;

            new Thread(() -> {
                List<String> candidates = buildLanCandidates();
                AtomicInteger done = new AtomicInteger(0);
                AtomicInteger found = new AtomicInteger(0);
                AtomicBoolean finishedSent = new AtomicBoolean(false);
                int total = candidates.size();

                if (total == 0) {
                    runOnUiThread(() -> webView.evaluateJavascript("window.__onScanFinished && window.__onScanFinished(0);", null));
                    return;
                }

                for (final String base : candidates) {
                    if (lanScanGen.get() != myGen || pool.isShutdown()) break;
                    try {
                        pool.submit(() -> {
                            HttpURLConnection conn = null;
                            try {
                                URL u = new URL(base + "/api/status");
                                conn = (HttpURLConnection) u.openConnection();
                                conn.setConnectTimeout(450);
                                conn.setReadTimeout(650);
                                conn.setRequestMethod("GET");
                                int code = conn.getResponseCode();
                                if (code == 200) {
                                    StringBuilder sb = new StringBuilder();
                                    try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream()))) {
                                        String line;
                                        while ((line = br.readLine()) != null) sb.append(line);
                                    }
                                    String body = sb.toString();
                                    if (body.contains("version") || body.contains("defaultSources")) {
                                        found.incrementAndGet();
                                        String label = "LuminaTV 局域网服务";
                                        try {
                                            JSONObject obj = new JSONObject(body);
                                            String ver = obj.optString("version", "");
                                            if (!ver.isEmpty()) label = "LuminaTV v" + ver;
                                        } catch (Exception ignored) {}
                                        final String fLabel = JSONObject.quote(label);
                                        final String fUrl = JSONObject.quote(base);
                                        runOnUiThread(() -> webView.evaluateJavascript(
                                                "window.__onServerFound && window.__onServerFound(" + fLabel + "," + fUrl + ");",
                                                null
                                        ));
                                    }
                                }
                            } catch (Exception ignored) {
                            } finally {
                                if (conn != null) conn.disconnect();
                                if (done.incrementAndGet() >= total && finishedSent.compareAndSet(false, true)) {
                                    final int count = found.get();
                                    runOnUiThread(() -> webView.evaluateJavascript(
                                            "window.__onScanFinished && window.__onScanFinished(" + count + ");",
                                            null
                                    ));
                                }
                            }
                        });
                    } catch (Exception ignored) {
                        break;
                    }
                }
            }).start();
        }

        private List<String> buildLanCandidates() {
            Set<String> prefixes = new LinkedHashSet<>();
            try {
                for (NetworkInterface nif : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                    if (!nif.isUp() || nif.isLoopback()) continue;
                    for (InetAddress addr : Collections.list(nif.getInetAddresses())) {
                        if (addr instanceof Inet4Address && addr.isSiteLocalAddress()) {
                            String ip = addr.getHostAddress();
                            int lastDot = ip != null ? ip.lastIndexOf('.') : -1;
                            if (lastDot > 0) prefixes.add(ip.substring(0, lastDot));
                        }
                    }
                }
            } catch (Exception ignored) {}

            List<String> urls = new ArrayList<>();
            urls.add("http://127.0.0.1:2026");
            for (String prefix : prefixes) {
                for (int host = 1; host <= 254; host++) {
                    String ip = prefix + "." + host;
                    urls.add("http://" + ip + ":2026");
                }
            }
            for (String prefix : prefixes) {
                for (int host = 1; host <= 254; host++) {
                    String ip = prefix + "." + host;
                    urls.add("http://" + ip + ":3000");
                }
            }
            return urls;
        }
    }
}
