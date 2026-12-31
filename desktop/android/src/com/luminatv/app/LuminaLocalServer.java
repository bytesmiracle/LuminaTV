package com.luminatv.app;

import android.content.Context;
import android.content.res.AssetManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/**
 * 光影 LuminaTV 安卓端内置轻量本地 HTTP 网关：
 * - 绑定 127.0.0.1，为 WebView 提供同源静态前端资源（assets/web/）与全套核心 /api/* 接口；
 * - 让安卓手机 / 平板 / 电视盒零依赖独立运行，支持离线/秒开内置加密源库。
 */
public final class LuminaLocalServer {

    private static final int PREFERRED_PORT = 28619;
    private static final String DEFAULT_CLOUD_SUB =
            "https://raw.githubusercontent.com/bytesmiracle/LuminaTV/main/sources/lumina-sources.json";

    private final Context appContext;
    private final AssetManager assets;
    private final SourceCrypto.ParsedSubscription bundledSources;
    private final ExecutorService requestPool = new ThreadPoolExecutor(
            4, 48, 30L, TimeUnit.SECONDS,
            new LinkedBlockingQueue<>(256),
            new ThreadPoolExecutor.CallerRunsPolicy());

    private volatile boolean running = false;
    private ServerSocket serverSocket;
    private Thread acceptThread;
    private int port = PREFERRED_PORT;

    public LuminaLocalServer(Context context) {
        this.appContext = context.getApplicationContext();
        this.assets = this.appContext.getAssets();
        this.bundledSources = SourceCrypto.loadBundledSources(this.appContext);
    }

    public int start() throws IOException {
        if (running && serverSocket != null && !serverSocket.isClosed()) {
            return port;
        }
        InetAddress loopback = InetAddress.getByName("127.0.0.1");
        try {
            serverSocket = new ServerSocket(PREFERRED_PORT, 64, loopback);
        } catch (IOException busy) {
            serverSocket = new ServerSocket(0, 64, loopback);
        }
        port = serverSocket.getLocalPort();
        running = true;

        acceptThread = new Thread(new Runnable() {
            @Override
            public void run() {
                while (running) {
                    try {
                        final Socket client = serverSocket.accept();
                        requestPool.submit(new Runnable() {
                            @Override
                            public void run() {
                                handleClient(client);
                            }
                        });
                    } catch (IOException e) {
                        if (running) {
                            // 忽略瞬时 accept 异常
                        }
                    }
                }
            }
        }, "LuminaLocalServer");
        acceptThread.setDaemon(true);
        acceptThread.start();
        return port;
    }

    public void stop() {
        running = false;
        if (serverSocket != null) {
            try { serverSocket.close(); } catch (Exception ignored) {}
        }
        requestPool.shutdownNow();
    }

    public int getPort() {
        return port;
    }

    private void handleClient(Socket socket) {
        try (Socket s = socket) {
            s.setSoTimeout(30_000);
            BufferedInputStream in = new BufferedInputStream(s.getInputStream());
            OutputStream out = s.getOutputStream();

            String requestLine = readLine(in);
            if (requestLine == null || requestLine.trim().isEmpty()) return;

            String[] parts = requestLine.split(" ");
            if (parts.length < 2) return;
            String method = parts[0].toUpperCase(Locale.ROOT);
            String fullTarget = parts[1];

            Map<String, String> headers = new HashMap<>();
            int contentLength = 0;
            String hLine;
            while ((hLine = readLine(in)) != null && !hLine.isEmpty()) {
                int colon = hLine.indexOf(':');
                if (colon > 0) {
                    String k = hLine.substring(0, colon).trim().toLowerCase(Locale.ROOT);
                    String v = hLine.substring(colon + 1).trim();
                    headers.put(k, v);
                    if ("content-length".equals(k)) {
                        try { contentLength = Integer.parseInt(v); } catch (Exception ignored) {}
                    }
                }
            }

            byte[] bodyBytes = new byte[0];
            if (contentLength > 0 && contentLength <= 8 * 1024 * 1024) {
                bodyBytes = new byte[contentLength];
                int read = 0;
                while (read < contentLength) {
                    int n = in.read(bodyBytes, read, contentLength - read);
                    if (n < 0) break;
                    read += n;
                }
            }

            String path = fullTarget;
            String rawQuery = "";
            int qIdx = fullTarget.indexOf('?');
            if (qIdx >= 0) {
                path = fullTarget.substring(0, qIdx);
                rawQuery = fullTarget.substring(qIdx + 1);
            }
            Map<String, String> query = parseQuery(rawQuery);

            if (path.startsWith("/api/")) {
                dispatchApi(method, path, query, headers, bodyBytes, out);
            } else {
                serveStaticAsset(path, "HEAD".equals(method), out);
            }
        } catch (Exception e) {
            System.err.println("[LuminaLocalServer] handleClient failed: " + e.getMessage());
        }
    }

    private void dispatchApi(
            String method,
            String path,
            Map<String, String> query,
            Map<String, String> headers,
            byte[] bodyBytes,
            OutputStream out) throws Exception {
        if ("OPTIONS".equals(method)) {
            writeSimpleResponse(out, 204, "text/plain", new byte[0]);
            return;
        }

        try {
            if ("/api/status".equals(path)) {
                JSONObject st = new JSONObject();
                st.put("passwordRequired", false);
                st.put("verified", true);
                st.put("settingsOnlyAuth", true);
                st.put("proxyActive", true);
                st.put("standaloneAndroid", true);
                st.put("version", "1.2.13");
                st.put("defaultSources", bundledSources.sources);
                st.put("defaultLiveSources", bundledSources.liveSources);
                JSONArray subs = new JSONArray();
                JSONObject cloudSub = new JSONObject();
                cloudSub.put("name", "光影云端自动源库");
                cloudSub.put("url", DEFAULT_CLOUD_SUB);
                subs.put(cloudSub);
                st.put("defaultSubscriptions", subs);
                st.put("defaultRecommendSource", JSONObject.NULL);
                st.put("defaultImageMode", "proxy");
                writeJson(out, 200, st.toString());
                return;
            }

            if ("/api/auth".equals(path)) {
                writeJson(out, 200, "{\"success\":true}");
                return;
            }

            if ("/api/updater".equals(path)) {
                writeJson(out, 200, ExtraMediaApiHandler.handleUpdater());
                return;
            }

            if ("/api/system/idle".equals(path)) {
                writeJson(out, 200, "{\"idle\":true}");
                return;
            }

            if ("/api/lan-info".equals(path)) {
                JSONObject lan = new JSONObject();
                lan.put("urls", new JSONArray());
                lan.put("port", port);
                writeJson(out, 200, lan.toString());
                return;
            }

            if ("/api/source-list".equals(path)) {
                String url = query.containsKey("url") ? query.get("url").trim() : "";
                if (!HttpClientHelper.isValidHttpUrl(url)) {
                    writeJson(out, 400, "{\"error\":\"无效的订阅地址\"}");
                    return;
                }
                SourceCrypto.ParsedSubscription parsed = fetchSourceListWithFallback(url);
                JSONObject res = new JSONObject();
                if (!parsed.name.isEmpty()) res.put("name", parsed.name);
                res.put("sources", parsed.sources);
                res.put("liveSources", parsed.liveSources);
                res.put("protected", parsed.isProtected);
                writeJson(out, 200, res.toString());
                return;
            }

            if ("/api/source/test".equals(path)) {
                JSONObject body = parseJsonBody(bodyBytes);
                writeJson(out, 200, CmsApiHandler.handleSourceTest(body).toString());
                return;
            }

            if ("/api/search".equals(path)) {
                JSONObject body = parseJsonBody(bodyBytes);
                boolean stream = "1".equals(query.get("stream"));
                if (stream) {
                    writeNdjsonHeader(out);
                    CmsApiHandler.handleSearch(body, true, out);
                } else {
                    JSONObject res = CmsApiHandler.handleSearch(body, false, null);
                    writeJson(out, 200, res.toString());
                }
                return;
            }

            if ("/api/detail".equals(path)) {
                JSONObject res = CmsApiHandler.handleDetail(query);
                writeJson(out, 200, res.toString());
                return;
            }

            if ("/api/latest".equals(path)) {
                JSONObject body = parseJsonBody(bodyBytes);
                JSONObject res = CmsApiHandler.handleLatest(body);
                writeJson(out, 200, res.toString());
                return;
            }

            if ("/api/shorts".equals(path)) {
                JSONObject body = parseJsonBody(bodyBytes);
                JSONObject res = CmsApiHandler.handleShorts(body);
                writeJson(out, 200, res.toString());
                return;
            }

            if ("/api/proxy".equals(path) || path.startsWith("/api/proxy/")) {
                String target = query.containsKey("url")
                        ? query.get("url")
                        : HttpClientHelper.urlDecode(path.substring("/api/proxy/".length()));
                LiveAndProxyHandler.writeProxyHttpResponse(
                        method,
                        target,
                        headers.get("range"),
                        "/api/proxy?url=",
                        false,
                        out);
                return;
            }

            if ("/api/live/stream".equals(path) || path.startsWith("/api/live/stream/")) {
                String target = query.containsKey("url")
                        ? query.get("url")
                        : HttpClientHelper.urlDecode(path.substring("/api/live/stream/".length()));
                LiveAndProxyHandler.writeProxyHttpResponse(
                        method,
                        target,
                        headers.get("range"),
                        "/api/live/stream?url=",
                        true,
                        out);
                return;
            }

            if ("/api/live/playlist".equals(path)) {
                String url = query.containsKey("url") ? query.get("url").trim() : "";
                boolean force = "1".equals(query.get("force"));
                String format = query.containsKey("format") ? query.get("format").trim() : "json";
                JSONObject res = LiveAndProxyHandler.handleLivePlaylist(url, force);
                if ("m3u".equals(format)) {
                    StringBuilder m3u = new StringBuilder("#EXTM3U\n");
                    if (res.has("name")) m3u.append("#PLAYLIST:").append(res.optString("name")).append('\n');
                    JSONArray chs = res.optJSONArray("channels");
                    if (chs != null) {
                        for (int i = 0; i < chs.length(); i++) {
                            JSONObject c = chs.optJSONObject(i);
                            if (c == null) continue;
                            m3u.append("#EXTINF:-1 tvg-id=\"").append(c.optString("tvgId", c.optString("id")).replace("\"", "'"))
                                    .append("\" group-title=\"").append(c.optString("group", "").replace("\"", "'"))
                                    .append("\",").append(c.optString("name")).append('\n')
                                    .append(c.optString("url")).append('\n');
                        }
                    }
                    writeSimpleResponse(out, 200, "audio/x-mpegurl; charset=utf-8", m3u.toString().getBytes(StandardCharsets.UTF_8));
                } else {
                    writeJson(out, 200, res.toString());
                }
                return;
            }

            if ("/api/live/probe".equals(path)) {
                JSONObject body = parseJsonBody(bodyBytes);
                boolean stream = "1".equals(query.get("stream"));
                if (stream) {
                    writeNdjsonHeader(out);
                    LiveAndProxyHandler.handleLiveProbe(body, true, out);
                } else {
                    JSONObject res = LiveAndProxyHandler.handleLiveProbe(body, false, null);
                    writeJson(out, 200, res.toString());
                }
                return;
            }

            if ("/api/douban".equals(path)) {
                writeJson(out, 200, LiveAndProxyHandler.handleDouban(query));
                return;
            }

            if ("/api/platform-hot".equals(path)) {
                writeJson(out, 200, LiveAndProxyHandler.handlePlatformHot(query));
                return;
            }

            if ("/api/bangumi/calendar".equals(path)) {
                writeJson(out, 200, LiveAndProxyHandler.handleBangumiCalendar());
                return;
            }

            if ("/api/hot-list".equals(path)) {
                writeJson(out, 200, ExtraMediaApiHandler.handleHotList(query));
                return;
            }
            if ("/api/hero-media".equals(path)) {
                ExtraMediaApiHandler.handleHeroMedia(method, query, headers.get("range"), out);
                return;
            }
            if ("/api/danmaku".equals(path)) {
                writeJson(out, 200, ExtraMediaApiHandler.handleDanmaku(query));
                return;
            }
            if ("/api/quality".equals(path)) {
                JSONObject body = parseJsonBody(bodyBytes);
                boolean stream = "1".equals(query.get("stream"));
                if (stream) {
                    writeNdjsonHeader(out);
                    ExtraMediaApiHandler.handleQuality(body, true, out);
                } else {
                    writeJson(out, 200, ExtraMediaApiHandler.handleQuality(body, false, null).toString());
                }
                return;
            }
            if ("/api/live/epg".equals(path)) {
                writeJson(out, 200, ExtraMediaApiHandler.handleLiveEpg(query));
                return;
            }

            // 音乐大厅 & 高清 MV 全套接口
            if ("/api/music/chart".equals(path)) {
                writeJson(out, 200, MusicApiHandler.handleChart(query));
                return;
            }
            if ("/api/music/search".equals(path)) {
                writeJson(out, 200, MusicApiHandler.handleSearch(query));
                return;
            }
            if ("/api/music/url".equals(path)) {
                MusicApiHandler.handleUrl(method, query, headers.get("range"), out);
                return;
            }
            if ("/api/music/pic".equals(path)) {
                MusicApiHandler.handlePic(query, out);
                return;
            }
            if ("/api/music/catalog".equals(path)) {
                writeJson(out, 200, MusicApiHandler.handleCatalog(query));
                return;
            }
            if ("/api/music/mv".equals(path)) {
                MusicApiHandler.handleMv(method, query, headers.get("range"), out);
                return;
            }
            if ("/api/music/lx-proxy".equals(path)) {
                MusicApiHandler.handleLxProxy(method, query, bodyBytes, out);
                return;
            }

            writeJson(out, 404, "{\"error\":\"独立模式未找到该接口\"}");
        } catch (IllegalArgumentException bad) {
            writeJson(out, 400, new JSONObject().put("error", bad.getMessage()).toString());
        } catch (Exception err) {
            String msg = err.getMessage() != null ? err.getMessage() : "本地网关处理失败";
            writeJson(out, 502, new JSONObject().put("error", msg).toString());
        }
    }

    private SourceCrypto.ParsedSubscription fetchSourceListWithFallback(String url) throws Exception {
        java.util.List<String> candidates = new java.util.ArrayList<>();
        boolean isDefaultCloud = DEFAULT_CLOUD_SUB.equals(url)
                || url.contains("bytesmiracle/LuminaTV/main/sources/lumina-sources.json");
        if (isDefaultCloud) {
            // 国内直连电视/手机无代理时 raw.githubusercontent.com 常超时，优先走国内可达 CDN 镜像再回落原链与内置源库
            candidates.add("https://cdn.jsdelivr.net/gh/bytesmiracle/LuminaTV@main/sources/lumina-sources.json");
            candidates.add("https://gh-proxy.com/" + DEFAULT_CLOUD_SUB);
            candidates.add(url);
        } else if (url.startsWith("https://raw.githubusercontent.com/")) {
            candidates.add(url);
            candidates.add("https://gh-proxy.com/" + url);
        } else {
            candidates.add(url);
        }

        Exception lastErr = null;
        int timeoutMs = candidates.size() > 1 ? 4500 : 9000;
        for (String target : candidates) {
            try {
                String raw = HttpClientHelper.fetchText(
                        target,
                        HttpClientHelper.headersOf("Accept", "application/json"),
                        timeoutMs);
                SourceCrypto.ParsedSubscription parsed = SourceCrypto.parseSubscriptionText(raw);
                if (parsed.sources.length() > 0 || parsed.liveSources.length() > 0) {
                    return parsed;
                }
            } catch (Exception e) {
                lastErr = e;
            }
        }

        if (isDefaultCloud && (bundledSources.sources.length() > 0 || bundledSources.liveSources.length() > 0)) {
            return bundledSources;
        }
        if (lastErr != null) throw lastErr;
        throw new IOException("订阅内容为空");
    }

    private void serveStaticAsset(String rawPath, boolean headOnly, OutputStream out) throws IOException {
        String clean = rawPath.replaceAll("\\.\\.+", "").replaceAll("^/+", "");
        String[] candidates;
        if (clean.isEmpty()) {
            candidates = new String[]{"web/index.html"};
        } else if (clean.endsWith("/")) {
            candidates = new String[]{"web/" + clean + "index.html", "web/" + clean.substring(0, clean.length() - 1)};
        } else if (!clean.contains(".")) {
            candidates = new String[]{"web/" + clean + "/index.html", "web/" + clean + ".html", "web/" + clean};
        } else {
            candidates = new String[]{"web/" + clean};
        }

        for (String assetPath : candidates) {
            try (InputStream in = assets.open(assetPath)) {
                byte[] data = HttpClientHelper.readAll(in, 20 * 1024 * 1024);
                writeSimpleResponse(out, 200, guessMimeType(assetPath), data, headOnly);
                return;
            } catch (IOException ignored) {}
        }

        if (clean.startsWith("_next/")) {
            System.err.println("[LuminaLocalServer] Missing static asset: " + clean);
        }

        // 回退 404.html 或首页
        try (InputStream in = assets.open("web/404.html")) {
            byte[] data = HttpClientHelper.readAll(in, 4 * 1024 * 1024);
            writeSimpleResponse(out, 404, "text/html; charset=utf-8", data, headOnly);
        } catch (IOException ignored) {
            writeSimpleResponse(out, 404, "text/plain; charset=utf-8", "Not Found".getBytes(StandardCharsets.UTF_8), headOnly);
        }
    }

    private static String guessMimeType(String path) {
        String p = path.toLowerCase(Locale.ROOT);
        if (p.endsWith(".html")) return "text/html; charset=utf-8";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "application/javascript; charset=utf-8";
        if (p.endsWith(".css")) return "text/css; charset=utf-8";
        if (p.endsWith(".json") || p.endsWith(".webmanifest")) return "application/json; charset=utf-8";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".ico")) return "image/x-icon";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".m3u") || p.endsWith(".m3u8")) return "audio/x-mpegurl; charset=utf-8";
        if (p.endsWith(".txt")) return "text/plain; charset=utf-8";
        return "application/octet-stream";
    }

    private static JSONObject parseJsonBody(byte[] bodyBytes) {
        if (bodyBytes == null || bodyBytes.length == 0) return new JSONObject();
        try {
            return new JSONObject(new String(bodyBytes, StandardCharsets.UTF_8));
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private static Map<String, String> parseQuery(String rawQuery) {
        Map<String, String> map = new HashMap<>();
        if (rawQuery == null || rawQuery.isEmpty()) return map;
        for (String pair : rawQuery.split("&")) {
            int eq = pair.indexOf('=');
            if (eq > 0) {
                String k = HttpClientHelper.urlDecode(pair.substring(0, eq));
                String v = HttpClientHelper.urlDecode(pair.substring(eq + 1));
                map.put(k, v);
            } else if (!pair.isEmpty()) {
                map.put(HttpClientHelper.urlDecode(pair), "");
            }
        }
        return map;
    }

    private static String readLine(BufferedInputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int b;
        while ((b = in.read()) != -1) {
            if (b == '\n') break;
            if (b != '\r') {
                if (buf.size() >= 16 * 1024) {
                    throw new IOException("请求头行过长");
                }
                buf.write(b);
            }
        }
        if (b == -1 && buf.size() == 0) return null;
        return new String(buf.toByteArray(), StandardCharsets.UTF_8);
    }

    private static void writeJson(OutputStream out, int status, String json) throws IOException {
        writeSimpleResponse(out, status, "application/json; charset=utf-8", json.getBytes(StandardCharsets.UTF_8));
    }

    private static void writeNdjsonHeader(OutputStream out) throws IOException {
        String hdr = "HTTP/1.1 200 OK\r\n"
                + "Content-Type: application/x-ndjson; charset=utf-8\r\n"
                + "Cache-Control: no-store\r\n"
                + "Connection: close\r\n\r\n";
        out.write(hdr.getBytes(StandardCharsets.US_ASCII));
        out.flush();
    }

    public static void writeSimpleResponse(OutputStream out, int status, String contentType, byte[] body) throws IOException {
        writeSimpleResponse(out, status, contentType, body, false);
    }

    public static void writeSimpleResponse(OutputStream out, int status, String contentType, byte[] body, boolean headOnly) throws IOException {
        String reason = status == 200 ? "OK" : status == 204 ? "No Content" : status == 400 ? "Bad Request" : status == 404 ? "Not Found" : "Error";
        String hdr = "HTTP/1.1 " + status + " " + reason + "\r\n"
                + "Content-Type: " + contentType + "\r\n"
                + "Content-Length: " + body.length + "\r\n"
                + "Cache-Control: no-store\r\n"
                + "Connection: close\r\n\r\n";
        out.write(hdr.getBytes(StandardCharsets.US_ASCII));
        if (!headOnly && body.length > 0) out.write(body);
        out.flush();
    }

    public static void writeHeaderBlock(
            OutputStream out,
            int status,
            String contentType,
            long contentLength,
            String contentRange,
            String acceptRanges) throws IOException {
        StringBuilder sb = new StringBuilder();
        String reason = status == 206 ? "Partial Content" : status == 200 ? "OK" : "Status";
        sb.append("HTTP/1.1 ").append(status).append(' ').append(reason).append("\r\n");
        sb.append("Content-Type: ").append(contentType).append("\r\n");
        if (contentLength >= 0) sb.append("Content-Length: ").append(contentLength).append("\r\n");
        if (contentRange != null && !contentRange.isEmpty()) sb.append("Content-Range: ").append(contentRange).append("\r\n");
        if (acceptRanges != null && !acceptRanges.isEmpty()) sb.append("Accept-Ranges: ").append(acceptRanges).append("\r\n");
        sb.append("Access-Control-Allow-Origin: *\r\n");
        sb.append("Cache-Control: no-store\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.US_ASCII));
    }
}
