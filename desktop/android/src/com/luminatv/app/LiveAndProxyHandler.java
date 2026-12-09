package com.luminatv.app;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 通用流代理、IPTV M3U 播放列表与测活、以及豆瓣/热榜本地转发处理器（纯 minSdk 23 安全实现）。
 */
public final class LiveAndProxyHandler {

    private static final ExecutorService PROBE_POOL = Executors.newFixedThreadPool(12);

    private static final HttpClientHelper.TtlCache<JSONObject> PLAYLIST_CACHE = new HttpClientHelper.TtlCache<>(32);
    private static final HttpClientHelper.TtlCache<JSONObject> PROBE_CACHE = new HttpClientHelper.TtlCache<>(4096);
    private static final HttpClientHelper.TtlCache<String> JSON_FORWARD_CACHE = new HttpClientHelper.TtlCache<>(96);

    private static final Pattern EXTINF_ATTR_RE = Pattern.compile("([a-zA-Z0-9_-]+)=\"([^\"]*)\"");
    private static final Pattern M3U8_URI_ATTR_RE = Pattern.compile("URI=\"([^\"]+)\"");

    private static final String MOBILE_UA =
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 "
                    + "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

    private LiveAndProxyHandler() {}

    private static boolean isDoubanHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase(Locale.ROOT);
        return "douban.com".equals(h) || h.endsWith(".douban.com")
                || "doubanio.com".equals(h) || h.endsWith(".doubanio.com");
    }

    private static String stableId(String input) {
        long h = 5381L;
        for (int i = 0; i < input.length(); i++) {
            h = ((h << 5) + h + input.charAt(i)) & 0xFFFFFFFFL;
        }
        return Long.toString(h, 36);
    }

    /**
     * 重写 m3u8 清单中的分片/子清单/密钥 URI，使切片请求也经本机代理携带 UA/Referer 并避免 CORS。
     */
    public static String rewriteM3u8(String content, String baseUrl, String proxyPrefix) {
        URL base;
        try {
            base = new URL(baseUrl);
        } catch (Exception e) {
            return content;
        }
        StringBuilder sb = new StringBuilder(content.length() + 512);
        String[] lines = content.split("\\r?\\n");
        for (int i = 0; i < lines.length; i++) {
            String line = lines[i];
            String trimmed = line.trim();
            if (trimmed.isEmpty()) {
                sb.append('\n');
                continue;
            }
            if (trimmed.startsWith("#")) {
                if (trimmed.contains("URI=\"")) {
                    Matcher m = M3U8_URI_ATTR_RE.matcher(line);
                    StringBuffer mb = new StringBuffer();
                    while (m.find()) {
                        String rawUri = m.group(1);
                        String rewritten = rewriteTargetUri(rawUri, base, proxyPrefix);
                        m.appendReplacement(mb, Matcher.quoteReplacement("URI=\"" + rewritten + "\""));
                    }
                    m.appendTail(mb);
                    sb.append(mb).append('\n');
                } else {
                    sb.append(line).append('\n');
                }
                continue;
            }
            sb.append(rewriteTargetUri(trimmed, base, proxyPrefix)).append('\n');
        }
        return sb.toString();
    }

    private static String rewriteTargetUri(String rawUri, URL base, String proxyPrefix) {
        if (rawUri == null || rawUri.isEmpty()) return rawUri;
        if (rawUri.startsWith("/api/proxy") || rawUri.startsWith("/api/live/stream") || rawUri.startsWith("data:")) {
            return rawUri;
        }
        try {
            URL resolved = new URL(base, rawUri);
            if ("http".equals(resolved.getProtocol()) || "https".equals(resolved.getProtocol())) {
                return proxyPrefix + HttpClientHelper.urlEncode(resolved.toString());
            }
        } catch (Exception ignored) {}
        return rawUri;
    }

    /**
     * 直接向 Socket OutputStream 流式写入代理响应（支持 Range 断点续传与 m3u8 清单重写，零 OOM）。
     */
    public static void writeProxyHttpResponse(
            String method,
            String targetUrl,
            String rangeHeader,
            String proxyPrefix,
            boolean isLive,
            OutputStream clientOut) throws IOException {
        if (!HttpClientHelper.isValidHttpUrl(targetUrl)) {
            LuminaLocalServer.writeSimpleResponse(clientOut, 400, "text/plain; charset=utf-8", "无效的 URL".getBytes(StandardCharsets.UTF_8));
            return;
        }

        Map<String, String> reqHeaders = new HashMap<>();
        reqHeaders.put("Accept", "*/*");
        try {
            URL u = new URL(targetUrl);
            if (isDoubanHost(u.getHost())) {
                reqHeaders.put("Referer", "https://movie.douban.com/");
            }
        } catch (Exception ignored) {}
        if (rangeHeader != null && !rangeHeader.trim().isEmpty()) {
            reqHeaders.put("Range", rangeHeader.trim());
        }

        String bare = targetUrl.toLowerCase(Locale.ROOT).split("[?#]", 2)[0];
        boolean maybeM3u8 = bare.endsWith(".m3u8") || bare.endsWith(".m3u");
        int readTimeout = isLive ? 15_000 : 12_000;

        HttpClientHelper.HttpResult res;
        try {
            res = HttpClientHelper.openRequest(
                    "HEAD".equalsIgnoreCase(method) ? "HEAD" : "GET",
                    targetUrl,
                    reqHeaders,
                    7000,
                    readTimeout,
                    false,
                    0);
        } catch (IOException e) {
            LuminaLocalServer.writeSimpleResponse(
                    clientOut,
                    502,
                    "text/plain; charset=utf-8",
                    ("上游请求失败: " + e.getMessage()).getBytes(StandardCharsets.UTF_8));
            return;
        }

        try {
            String ct = res.contentType != null ? res.contentType : "application/octet-stream";
            boolean ctM3u8 = ct.toLowerCase(Locale.ROOT).contains("mpegurl");

            if ("HEAD".equalsIgnoreCase(method)) {
                LuminaLocalServer.writeHeaderBlock(clientOut, res.status, ct, res.contentLength, res.contentRange, res.acceptRanges);
                clientOut.flush();
                return;
            }

            if ((maybeM3u8 || ctM3u8) && res.status >= 200 && res.status < 300 && res.stream != null) {
                byte[] bytes = HttpClientHelper.readAll(res.stream, 4 * 1024 * 1024);
                String text = new String(bytes, StandardCharsets.UTF_8);
                if (text.trim().startsWith("#EXTM3U")) {
                    String rewritten = rewriteM3u8(text, res.finalUrl, proxyPrefix);
                    LuminaLocalServer.writeSimpleResponse(
                            clientOut,
                            200,
                            "application/vnd.apple.mpegurl; charset=utf-8",
                            rewritten.getBytes(StandardCharsets.UTF_8));
                    return;
                }
                LuminaLocalServer.writeSimpleResponse(clientOut, res.status, ct, bytes);
                return;
            }

            LuminaLocalServer.writeHeaderBlock(clientOut, res.status, ct, res.contentLength, res.contentRange, res.acceptRanges);
            if (res.stream != null) {
                byte[] buf = new byte[16 * 1024];
                int n;
                while ((n = res.stream.read(buf)) != -1) {
                    clientOut.write(buf, 0, n);
                }
            }
            clientOut.flush();
        } finally {
            if (res.stream != null) {
                try { res.stream.close(); } catch (Exception ignored) {}
            }
            if (res.streamConn != null) {
                try { res.streamConn.disconnect(); } catch (Exception ignored) {}
            }
        }
    }

    public static JSONObject handleLivePlaylist(String url, boolean force) throws Exception {
        if (!HttpClientHelper.isValidHttpUrl(url)) {
            throw new IllegalArgumentException("缺少有效直播订阅 URL");
        }
        String cacheKey = "lp:" + url;
        if (!force) {
            JSONObject cached = PLAYLIST_CACHE.get(cacheKey);
            if (cached != null) return cached;
        }

        String text = HttpClientHelper.fetchText(url, null, 15_000);
        JSONObject parsed = parseM3uToJson(text, url);
        PLAYLIST_CACHE.put(cacheKey, parsed, 600_000L);
        return parsed;
    }

    public static JSONObject parseM3uToJson(String content, String baseUrl) throws Exception {
        String playlistName = "";
        JSONArray channels = new JSONArray();
        Set<String> groups = new LinkedHashSet<>();
        Set<String> seen = new HashSet<>();

        Map<String, String> attrs = null;
        String title = "";
        String extGroup = "";
        URL base = null;
        try { base = new URL(baseUrl); } catch (Exception ignored) {}

        for (String rawLine : content.split("\\r?\\n")) {
            String line = rawLine.trim();
            if (line.isEmpty()) continue;

            if (line.startsWith("#PLAYLIST:")) {
                playlistName = line.substring("#PLAYLIST:".length()).trim();
                continue;
            }
            if (line.toUpperCase(Locale.ROOT).startsWith("#EXTINF")) {
                attrs = new HashMap<>();
                Matcher m = EXTINF_ATTR_RE.matcher(line);
                while (m.find()) {
                    attrs.put(m.group(1).toLowerCase(Locale.ROOT), m.group(2).trim());
                }
                String stripped = EXTINF_ATTR_RE.matcher(line).replaceAll("").replaceFirst("(?i)^#EXTINF\\s*:\\s*", "");
                int comma = stripped.indexOf(',');
                title = (comma >= 0 ? stripped.substring(comma + 1) : stripped).trim().replaceAll("^\"+|\"+$", "");
                extGroup = "";
                continue;
            }
            if (line.toUpperCase(Locale.ROOT).startsWith("#EXTGRP:")) {
                String g = line.substring("#EXTGRP:".length()).trim();
                if (!g.isEmpty()) extGroup = g;
                continue;
            }
            if (line.startsWith("#")) continue;

            String streamUrl = line;
            if (base != null && !HttpClientHelper.isValidHttpUrl(streamUrl)) {
                try { streamUrl = new URL(base, streamUrl).toString(); } catch (Exception ignored) {}
            }
            if (!HttpClientHelper.isValidHttpUrl(streamUrl) || !seen.add(streamUrl)) {
                attrs = null;
                title = "";
                extGroup = "";
                continue;
            }

            String tvgId = attrs != null ? attrs.get("tvg-id") : null;
            String rawName = attrs != null ? attrs.get("tvg-name") : null;
            String logo = attrs != null ? attrs.get("tvg-logo") : null;
            String group = attrs != null ? attrs.get("group-title") : null;
            if (group == null || group.trim().isEmpty()) group = extGroup;
            if (title.isEmpty()) title = fallbackChannelName(streamUrl);

            JSONObject ch = new JSONObject();
            ch.put("id", (tvgId != null && !tvgId.isEmpty()) ? tvgId : stableId(streamUrl));
            ch.put("name", title);
            ch.put("url", streamUrl);
            if (logo != null && HttpClientHelper.isValidHttpUrl(logo)) ch.put("logo", logo);
            if (group != null && !group.trim().isEmpty()) {
                ch.put("group", group.trim());
                groups.add(group.trim());
            }
            if (tvgId != null && !tvgId.isEmpty()) ch.put("tvgId", tvgId);
            if (rawName != null && !rawName.isEmpty()) ch.put("rawName", rawName);
            channels.put(ch);

            attrs = null;
            title = "";
            extGroup = "";
        }

        List<String> sortedGroups = new ArrayList<>(groups);
        Collections.sort(sortedGroups);
        JSONObject out = new JSONObject();
        if (!playlistName.isEmpty()) out.put("name", playlistName);
        out.put("channels", channels);
        out.put("groups", new JSONArray(sortedGroups));
        return out;
    }

    private static String fallbackChannelName(String url) {
        try {
            String path = new URL(url).getPath();
            int slash = path.lastIndexOf('/');
            if (slash >= 0 && slash + 1 < path.length()) {
                return path.substring(slash + 1).replaceAll("(?i)\\.(m3u8?|flv|ts|mp4)$", "");
            }
            return new URL(url).getHost();
        } catch (Exception e) {
            return "未命名频道";
        }
    }

    public static JSONObject handleLiveProbe(JSONObject body, boolean streamNdjson, OutputStream ndjsonOut) throws Exception {
        JSONArray urlsArr = body.optJSONArray("urls");
        if (urlsArr == null || urlsArr.length() == 0) {
            JSONObject empty = new JSONObject();
            empty.put("results", new JSONArray());
            return empty;
        }
        int limit = Math.min(50, urlsArr.length());
        List<String> urls = new ArrayList<>();
        for (int i = 0; i < limit; i++) {
            String u = urlsArr.optString(i, "").trim();
            if (HttpClientHelper.isValidHttpUrl(u)) urls.add(u);
        }

        final Object lock = new Object();
        List<Future<JSONObject>> futures = new ArrayList<>();
        for (final String url : urls) {
            futures.add(PROBE_POOL.submit(new Callable<JSONObject>() {
                @Override
                public JSONObject call() throws Exception {
                    JSONObject res = probeSingleLiveUrl(url);
                    if (streamNdjson && ndjsonOut != null) {
                        synchronized (lock) {
                            ndjsonOut.write((res.toString() + "\n").getBytes(StandardCharsets.UTF_8));
                            ndjsonOut.flush();
                        }
                    }
                    return res;
                }
            }));
        }

        JSONArray results = new JSONArray();
        for (Future<JSONObject> f : futures) {
            try { results.put(f.get()); } catch (Exception ignored) {}
        }
        JSONObject out = new JSONObject();
        out.put("results", results);
        return out;
    }

    private static JSONObject probeSingleLiveUrl(String url) throws Exception {
        JSONObject cached = PROBE_CACHE.get(url);
        if (cached != null) return cached;

        long t0 = System.currentTimeMillis();
        JSONObject out = new JSONObject();
        out.put("url", url);
        try {
            String originRef = "";
            try {
                URL u = new URL(url);
                originRef = u.getProtocol() + "://" + u.getAuthority() + "/";
            } catch (Exception ignored) {}

            Map<String, String> headers = new HashMap<>();
            if (!originRef.isEmpty()) headers.put("Referer", originRef);
            boolean isM3u8 = url.toLowerCase(Locale.ROOT).split("[?#]", 2)[0].endsWith(".m3u8");
            if (!isM3u8) headers.put("Range", "bytes=0-1");

            HttpClientHelper.HttpResult r = HttpClientHelper.openRequest("GET", url, headers, 4500, 5000, isM3u8, 512 * 1024);
            long ms = System.currentTimeMillis() - t0;
            if (r.stream != null) try { r.stream.close(); } catch (Exception ignored) {}
            if (r.streamConn != null) try { r.streamConn.disconnect(); } catch (Exception ignored) {}

            boolean ok = r.status >= 200 && r.status < 300;
            if (ok && isM3u8 && r.body != null) {
                String txt = new String(r.body, StandardCharsets.UTF_8);
                ok = txt.contains("#EXTM3U");
                out.put("level", "manifest");
            } else {
                out.put("level", "head");
            }
            out.put("ok", ok);
            out.put("status", r.status);
            out.put("ms", ms);
            PROBE_CACHE.put(url, out, ok ? 1800_000L : 120_000L);
        } catch (Exception e) {
            out.put("ok", false);
            out.put("ms", System.currentTimeMillis() - t0);
            out.put("error", e.getMessage() != null ? e.getMessage() : "探测超时");
            PROBE_CACHE.put(url, out, 120_000L);
        }
        return out;
    }

    public static String handleDouban(Map<String, String> params) throws Exception {
        String mode = params.containsKey("mode") ? params.get("mode") : "";
        String key = "db:" + mode + ":" + params.toString();
        String cached = JSON_FORWARD_CACHE.get(key);
        if (cached != null) return cached;

        Map<String, String> headers = HttpClientHelper.headersOf(
                "Referer", "https://movie.douban.com/",
                "Accept", "application/json"
        );

        if ("discover".equals(mode)) {
            String category = params.containsKey("category") ? params.get("category") : "电影";
            String sort = params.containsKey("sort") ? params.get("sort") : "U";
            String range = params.containsKey("range") ? params.get("range") : "0,10";
            String startStr = params.containsKey("start") ? params.get("start") : "0";
            int start = 0;
            try { start = Math.max(0, Integer.parseInt(startStr)); } catch (Exception ignored) {}

            StringBuilder qp = new StringBuilder();
            qp.append("sort=").append(HttpClientHelper.urlEncode(sort));
            qp.append("&range=").append(HttpClientHelper.urlEncode(range));
            qp.append("&tags=").append(HttpClientHelper.urlEncode(category));
            if (params.containsKey("genres") && !params.get("genres").isEmpty()) {
                qp.append("&genres=").append(HttpClientHelper.urlEncode(params.get("genres")));
            }
            if (params.containsKey("countries") && !params.get("countries").isEmpty()) {
                qp.append("&countries=").append(HttpClientHelper.urlEncode(params.get("countries")));
            }
            if (params.containsKey("yearRange") && !params.get("yearRange").isEmpty()) {
                qp.append("&year_range=").append(HttpClientHelper.urlEncode(params.get("yearRange")));
            }

            String txt = HttpClientHelper.fetchText(
                    "https://movie.douban.com/j/new_search_subjects?" + qp + "&start=" + start,
                    headers,
                    8000);
            JSONArray raw = new JSONObject(txt).optJSONArray("data");
            JSONArray items = new JSONArray();
            boolean isTv = !"电影".equals(category);
            if (raw != null) {
                for (int i = 0; i < raw.length(); i++) {
                    JSONObject s = raw.optJSONObject(i);
                    if (s == null) continue;
                    JSONObject item = new JSONObject();
                    item.put("id", s.optString("id"));
                    item.put("title", s.optString("title"));
                    item.put("cover", s.optString("cover"));
                    String rate = s.optString("rate", "");
                    if (!rate.isEmpty() && !"0".equals(rate)) item.put("rating", rate);
                    item.put("isTv", isTv);
                    items.put(item);
                }
            }
            JSONObject res = new JSONObject();
            res.put("items", items);
            res.put("hasMore", raw != null && raw.length() >= 20);
            String json = res.toString();
            JSON_FORWARD_CACHE.put(key, json, 600_000L);
            return json;
        }

        String type = "tv".equals(params.get("type")) ? "tv" : "movie";
        String tag = params.containsKey("tag") ? params.get("tag") : "热门";
        String pageStart = params.containsKey("pageStart") ? params.get("pageStart") : "0";
        String pageSize = params.containsKey("pageSize") ? params.get("pageSize") : "25";
        String range = params.containsKey("range") ? params.get("range") : "";
        String url = "https://movie.douban.com/j/search_subjects?type=" + type
                + "&tag=" + HttpClientHelper.urlEncode(tag)
                + "&sort=recommend&page_limit=" + HttpClientHelper.urlEncode(pageSize)
                + "&page_start=" + HttpClientHelper.urlEncode(pageStart)
                + (!range.isEmpty() ? "&range=" + HttpClientHelper.urlEncode(range) : "");

        String txt = HttpClientHelper.fetchText(url, headers, 8000);
        JSONArray subjects = new JSONObject(txt).optJSONArray("subjects");
        JSONArray items = new JSONArray();
        if (subjects != null) {
            for (int i = 0; i < subjects.length(); i++) {
                JSONObject s = subjects.optJSONObject(i);
                if (s == null) continue;
                JSONObject item = new JSONObject();
                item.put("id", s.optString("id"));
                item.put("title", s.optString("title"));
                item.put("cover", s.optString("cover"));
                String rate = s.optString("rate", "");
                if (!rate.isEmpty() && !"0".equals(rate)) item.put("rating", rate);
                item.put("isTv", "tv".equals(type));
                items.put(item);
            }
        }
        JSONObject res = new JSONObject();
        res.put("items", items);
        String json = res.toString();
        JSON_FORWARD_CACHE.put(key, json, 600_000L);
        return json;
    }

    public static String handlePlatformHot(Map<String, String> params) throws Exception {
        String platform = params.containsKey("platform") ? params.get("platform") : "腾讯视频";
        String kind = "movie".equals(params.get("kind")) ? "movie" : "tv";
        String sort = params.containsKey("sort") ? params.get("sort") : "U";
        String start = params.containsKey("start") ? params.get("start") : "0";
        String count = params.containsKey("count") ? params.get("count") : "24";
        String key = "ph:" + platform + ":" + kind + ":" + sort + ":" + start;
        String cached = JSON_FORWARD_CACHE.get(key);
        if (cached != null) return cached;

        String selected = new JSONObject().put("平台", platform).toString();
        String url = "https://m.douban.com/rexxar/api/v2/" + kind + "/recommend"
                + "?refresh=0&start=" + HttpClientHelper.urlEncode(start)
                + "&count=" + HttpClientHelper.urlEncode(count)
                + "&selected_categories=" + HttpClientHelper.urlEncode(selected)
                + "&uncollect=false&tags=" + HttpClientHelper.urlEncode(platform)
                + "&sort=" + HttpClientHelper.urlEncode(sort);
        String txt = HttpClientHelper.fetchText(
                url,
                HttpClientHelper.headersOf("User-Agent", MOBILE_UA, "Referer", "https://movie.douban.com/explore"),
                8000);
        JSONArray raw = new JSONObject(txt).optJSONArray("items");
        JSONArray items = new JSONArray();
        if (raw != null) {
            for (int i = 0; i < raw.length(); i++) {
                JSONObject r = raw.optJSONObject(i);
                if (r == null) continue;
                String title = r.optString("title", "").trim();
                if (title.isEmpty()) continue;
                JSONObject pic = r.optJSONObject("pic");
                String cover = pic != null ? pic.optString("normal", pic.optString("large", "")) : "";
                JSONObject rating = r.optJSONObject("rating");
                double val = rating != null ? rating.optDouble("value", 0) : 0;
                JSONObject item = new JSONObject();
                item.put("id", r.optString("id"));
                item.put("title", title);
                item.put("cover", cover);
                if (val > 0) item.put("rating", String.format(Locale.US, "%.1f", val));
                item.put("isTv", "tv".equals(kind));
                items.put(item);
            }
        }
        JSONObject out = new JSONObject();
        out.put("items", items);
        out.put("hasMore", raw != null && raw.length() >= 12);
        String json = out.toString();
        JSON_FORWARD_CACHE.put(key, json, 600_000L);
        return json;
    }

    public static String handleBangumiCalendar() {
        String key = "bgm:calendar";
        String cached = JSON_FORWARD_CACHE.get(key);
        if (cached != null) return cached;
        try {
            String raw = HttpClientHelper.fetchText("https://api.bgm.tv/calendar", null, 8000);
            JSONArray days = new JSONArray(raw);
            JSONArray formatted = new JSONArray();
            for (int i = 0; i < days.length(); i++) {
                JSONObject day = days.optJSONObject(i);
                if (day == null) continue;
                JSONObject weekday = day.optJSONObject("weekday");
                JSONArray srcItems = day.optJSONArray("items");
                JSONArray mappedItems = new JSONArray();
                if (srcItems != null) {
                    for (int j = 0; j < srcItems.length(); j++) {
                        JSONObject s = srcItems.optJSONObject(j);
                        if (s == null) continue;
                        String name = s.optString("name_cn", "").trim();
                        if (name.isEmpty()) name = s.optString("name", "").trim();
                        if (name.isEmpty()) continue;
                        JSONObject imgs = s.optJSONObject("images");
                        String cover = imgs != null ? imgs.optString("large", imgs.optString("common", "")) : "";
                        JSONObject rating = s.optJSONObject("rating");
                        double score = rating != null ? rating.optDouble("score", 0) : 0;
                        JSONObject row = new JSONObject();
                        row.put("id", String.valueOf(s.opt("id")));
                        row.put("title", name);
                        row.put("cover", cover);
                        if (score > 0) row.put("rating", String.format(Locale.US, "%.1f", score));
                        row.put("isTv", true);
                        mappedItems.put(row);
                    }
                }
                JSONObject d = new JSONObject();
                d.put("weekday", weekday != null ? weekday.optInt("id", i + 1) : i + 1);
                d.put("label", weekday != null ? weekday.optString("cn", "") : "");
                d.put("items", mappedItems);
                formatted.put(d);
            }
            JSONObject out = new JSONObject();
            out.put("days", formatted);
            String json = out.toString();
            JSON_FORWARD_CACHE.put(key, json, 1800_000L);
            return json;
        } catch (Exception e) {
            return "{\"days\":[]}";
        }
    }
}
