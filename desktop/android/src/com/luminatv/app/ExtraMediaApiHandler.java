package com.luminatv.app;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.GZIPInputStream;

/**
 * 扩展媒体能力原生处理器（阶段 2 全功能补齐）：
 * - /api/danmaku（B 站 PGC 番剧/影视 + 视频弹幕 XML）
 * - /api/live/epg（XMLTV 含 gzip 自动解压与当前/下档节目解析）
 * - /api/quality（HLS 分辨率探针，支持 ?stream=1 NDJSON）
 * - /api/hot-list（豆瓣 5 周榜 + 百度热播剧）
 * - /api/hero-media（豆瓣横向高分辨率剧照与预告片）
 * - /api/updater（检测 GitHub Releases 最新 APK 版本）
 */
public final class ExtraMediaApiHandler {

    private static final ExecutorService QUALITY_POOL = Executors.newFixedThreadPool(4);

    private static final HttpClientHelper.TtlCache<String> JSON_CACHE = new HttpClientHelper.TtlCache<>(128);
    private static final HttpClientHelper.TtlCache<JSONObject> QUALITY_CACHE = new HttpClientHelper.TtlCache<>(256);
    private static final HttpClientHelper.TtlCache<Map<String, List<JSONObject>>> EPG_CACHE = new HttpClientHelper.TtlCache<>(8);

    private static final Pattern BILI_D_RE = Pattern.compile("<d\\s+p=\"([^\"]+)\">([\\s\\S]*?)</d>");
    private static final Pattern HLS_RES_RE = Pattern.compile("RESOLUTION=\\d+x(\\d+)", Pattern.CASE_INSENSITIVE);
    private static final Pattern XMLTV_PROG_RE = Pattern.compile("<programme\\s+([^>]*)>([\\s\\S]*?)</programme>", Pattern.CASE_INSENSITIVE);
    private static final Pattern ATTR_RE = Pattern.compile("([a-zA-Z0-9_-]+)=\"([^\"]*)\"");
    private static final Pattern XMLTV_TITLE_RE = Pattern.compile("<title[^>]*>([\\s\\S]*?)</title>", Pattern.CASE_INSENSITIVE);
    private static final Pattern XMLTV_DESC_RE = Pattern.compile("<desc[^>]*>([\\s\\S]*?)</desc>", Pattern.CASE_INSENSITIVE);

    private static final Map<String, String> SIXTY_PATHS = new HashMap<>();
    static {
        SIXTY_PATHS.put("douban_movie_weekly", "/v2/douban?category=movie");
        SIXTY_PATHS.put("douban_tv_chinese", "/v2/douban?category=tv_chinese");
        SIXTY_PATHS.put("douban_tv_global", "/v2/douban?category=tv_global");
        SIXTY_PATHS.put("douban_show_chinese", "/v2/douban?category=show_chinese");
        SIXTY_PATHS.put("douban_show_global", "/v2/douban?category=show_global");
        SIXTY_PATHS.put("baidu_teleplay", "/v2/baidu/teleplay");
    }

    private ExtraMediaApiHandler() {}

    private static Map<String, String> biliHeaders() {
        return HttpClientHelper.headersOf(
                "User-Agent", HttpClientHelper.DEFAULT_UA,
                "Referer", "https://www.bilibili.com/",
                "Cookie", "buvid3=infoc",
                "Accept", "application/json, text/plain, */*"
        );
    }

    private static String unescapeXml(String s) {
        return s.replace("&lt;", "<")
                .replace("&gt;", ">")
                .replace("&quot;", "\"")
                .replace("&apos;", "'")
                .replace("&amp;", "&");
    }

    public static String handleDanmaku(Map<String, String> params) {
        String rawTitle = params.containsKey("title") ? params.get("title").trim() : "";
        int ep = 1;
        try { ep = Math.max(1, Integer.parseInt(params.get("ep"))); } catch (Exception ignored) {}

        String clean = rawTitle
                .replaceAll("(?i)[\\[(（【][^\\])）】]*(?:4k|1080p|720p|hd|bd|ts|tc|蓝光|超清|高清|国语|中字|粤语|未删减|完整版)[^\\])）】]*[\\])）】]", "")
                .replaceAll("第\\s*\\d+\\s*[季部]", "")
                .trim();
        if (clean.isEmpty()) return "{\"comments\":[]}";

        String cacheKey = "dm:" + clean + ":" + ep;
        String cached = JSON_CACHE.get(cacheKey);
        if (cached != null) return cached;

        long cid = 0;
        String label = clean;

        // 1) 优先匹配 B 站 PGC 番剧 / 影视库
        for (String st : new String[]{"media_bangumi", "media_ft"}) {
            try {
                String txt = HttpClientHelper.fetchText(
                        "https://api.bilibili.com/x/web-interface/search/type?search_type=" + st + "&keyword=" + HttpClientHelper.urlEncode(clean),
                        biliHeaders(), 5500);
                JSONObject data = new JSONObject(txt).optJSONObject("data");
                JSONArray res = data != null ? data.optJSONArray("result") : null;
                if (res == null || res.length() == 0) continue;
                long sid = res.getJSONObject(0).optLong("season_id", 0);
                if (sid <= 0) continue;

                String sTxt = HttpClientHelper.fetchText(
                        "https://api.bilibili.com/pgc/view/web/season?season_id=" + sid,
                        biliHeaders(), 5500);
                JSONObject sRes = new JSONObject(sTxt).optJSONObject("result");
                JSONArray eps = sRes != null ? sRes.optJSONArray("episodes") : null;
                if (eps == null || eps.length() == 0) continue;
                int idx = Math.max(0, Math.min(ep - 1, eps.length() - 1));
                JSONObject picked = eps.getJSONObject(idx);
                cid = picked.optLong("cid", 0);
                if (cid > 0) {
                    String showTitle = sRes.optString("title", clean).replaceAll("<[^>]+>", "");
                    label = showTitle + (eps.length() > 1 ? (" · 第" + Math.min(ep, eps.length()) + "集") : "");
                    break;
                }
            } catch (Exception ignored) {}
        }

        // 2) 回退普通视频检索
        if (cid <= 0) {
            try {
                String q = ep > 1 ? (clean + " 第" + ep + "集") : clean;
                String txt = HttpClientHelper.fetchText(
                        "https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=" + HttpClientHelper.urlEncode(q),
                        biliHeaders(), 5500);
                JSONObject data = new JSONObject(txt).optJSONObject("data");
                JSONArray res = data != null ? data.optJSONArray("result") : null;
                if (res != null && res.length() > 0) {
                    long aid = res.getJSONObject(0).optLong("aid", 0);
                    if (aid > 0) {
                        String pTxt = HttpClientHelper.fetchText(
                                "https://api.bilibili.com/x/player/pagelist?aid=" + aid,
                                biliHeaders(), 5000);
                        JSONArray pArr = new JSONObject(pTxt).optJSONArray("data");
                        if (pArr != null && pArr.length() > 0) {
                            cid = pArr.getJSONObject(0).optLong("cid", 0);
                            label = res.getJSONObject(0).optString("title", clean).replaceAll("<[^>]+>", "");
                        }
                    }
                }
            } catch (Exception ignored) {}
        }

        if (cid <= 0) return "{\"comments\":[]}";

        try {
            String xml = HttpClientHelper.fetchText(
                    "https://comment.bilibili.com/" + cid + ".xml",
                    HttpClientHelper.headersOf("User-Agent", HttpClientHelper.DEFAULT_UA),
                    6500);
            List<double[]> sortIdx = new ArrayList<>();
            List<JSONObject> rawComments = new ArrayList<>();
            Matcher m = BILI_D_RE.matcher(xml);
            while (m.find()) {
                String[] attrs = m.group(1).split(",");
                String text = unescapeXml(m.group(2).trim()).replace('\n', ' ');
                if (attrs.length < 4 || text.isEmpty() || text.length() > 80) continue;
                try {
                    double time = Double.parseDouble(attrs[0]);
                    if (time < 0) continue;
                    int dmType = Integer.parseInt(attrs[1]);
                    if (dmType != 1 && dmType != 4 && dmType != 5) continue;
                    int colorInt = Integer.parseInt(attrs[3]);
                    String hex = String.format("#%06x", colorInt & 0xFFFFFF);
                    if ("#000000".equals(hex)) hex = "#ffffff";
                    JSONObject obj = new JSONObject();
                    obj.put("time", Math.round(time * 10.0) / 10.0);
                    obj.put("text", text);
                    obj.put("color", hex);
                    obj.put("mode", dmType == 5 ? 1 : 0);
                    sortIdx.add(new double[]{time, rawComments.size()});
                    rawComments.add(obj);
                } catch (Exception ignored) {}
            }
            Collections.sort(sortIdx, new Comparator<double[]>() {
                @Override
                public int compare(double[] a, double[] b) {
                    return Double.compare(a[0], b[0]);
                }
            });
            JSONArray comments = new JSONArray();
            for (int i = 0; i < Math.min(1500, sortIdx.size()); i++) {
                comments.put(rawComments.get((int) sortIdx.get(i)[1]));
            }
            JSONObject payload = new JSONObject();
            payload.put("comments", comments);
            payload.put("sourceLabel", label);
            String out = payload.toString();
            if (comments.length() > 0) JSON_CACHE.put(cacheKey, out, 1800_000L);
            return out;
        } catch (Exception e) {
            return "{\"comments\":[]}";
        }
    }

    public static String handleLiveEpg(Map<String, String> params) throws Exception {
        String url = params.containsKey("url") ? params.get("url").trim() : "";
        String channel = params.containsKey("channel") ? params.get("channel").trim() : "";
        boolean force = "1".equals(params.get("force"));
        if (!HttpClientHelper.isValidHttpUrl(url) || channel.isEmpty()) {
            throw new IllegalArgumentException("缺少 url 或 channel 参数");
        }

        String key = "epg:" + url;
        Map<String, List<JSONObject>> map = force ? null : EPG_CACHE.get(key);
        if (map == null) {
            HttpClientHelper.HttpResult res = HttpClientHelper.openRequest("GET", url, null, 8000, 25_000, true, 16 * 1024 * 1024);
            if (res.status < 200 || res.status >= 300 || res.body == null) {
                throw new IllegalStateException("节目单请求失败 HTTP " + res.status);
            }
            byte[] bytes = res.body;
            if (bytes.length >= 2 && (bytes[0] & 0xFF) == 0x1F && (bytes[1] & 0xFF) == 0x8B) {
                try (GZIPInputStream gz = new GZIPInputStream(new ByteArrayInputStream(bytes))) {
                    bytes = HttpClientHelper.readAll(gz, 24 * 1024 * 1024);
                }
            }
            String xml = new String(bytes, StandardCharsets.UTF_8);
            map = parseXmltvMap(xml);
            EPG_CACHE.put(key, map, 6 * 3600_000L);
        }

        List<JSONObject> programs = map.containsKey(channel) ? map.get(channel) : Collections.<JSONObject>emptyList();
        long now = System.currentTimeMillis();
        JSONObject current = null;
        JSONObject next = null;
        for (JSONObject p : programs) {
            long start = p.optLong("start", 0);
            long stop = p.optLong("stop", 0);
            if (start <= now && stop > now && current == null) {
                current = p;
            } else if (start > now && next == null) {
                next = p;
                break;
            }
        }

        JSONObject out = new JSONObject();
        out.put("channelId", channel);
        out.put("current", current != null ? current : JSONObject.NULL);
        out.put("next", next != null ? next : JSONObject.NULL);
        out.put("programs", new JSONArray(programs));
        return out.toString();
    }

    private static Map<String, List<JSONObject>> parseXmltvMap(String xml) {
        Map<String, List<JSONObject>> map = new HashMap<>();
        long now = System.currentTimeMillis();
        long windowStart = now - 6 * 3600_000L;
        long windowEnd = now + 24 * 3600_000L;

        Matcher m = XMLTV_PROG_RE.matcher(xml);
        while (m.find()) {
            String attrPart = m.group(1);
            String inner = m.group(2);
            String ch = "";
            String startRaw = "";
            String stopRaw = "";
            Matcher am = ATTR_RE.matcher(attrPart);
            while (am.find()) {
                String k = am.group(1).toLowerCase(Locale.ROOT);
                if ("channel".equals(k)) ch = am.group(2);
                else if ("start".equals(k)) startRaw = am.group(2);
                else if ("stop".equals(k)) stopRaw = am.group(2);
            }
            if (ch.isEmpty()) continue;
            long start = parseXmltvTime(startRaw);
            long stop = parseXmltvTime(stopRaw);
            if (start <= 0 || stop <= start || stop < windowStart || start > windowEnd) continue;

            Matcher tm = XMLTV_TITLE_RE.matcher(inner);
            String title = tm.find() ? unescapeXml(tm.group(1).trim()) : "未知节目";
            Matcher dm = XMLTV_DESC_RE.matcher(inner);
            String desc = dm.find() ? unescapeXml(dm.group(1).trim()) : "";

            try {
                JSONObject p = new JSONObject();
                p.put("title", title);
                p.put("start", start);
                p.put("stop", stop);
                if (!desc.isEmpty()) p.put("desc", desc);
                List<JSONObject> list = map.get(ch);
                if (list == null) {
                    list = new ArrayList<>();
                    map.put(ch, list);
                }
                list.add(p);
            } catch (Exception ignored) {}
        }
        return map;
    }

    private static long parseXmltvTime(String raw) {
        if (raw == null || raw.trim().isEmpty()) return 0L;
        try {
            String compact = raw.trim().replaceAll("\\s+", "");
            if (compact.length() < 14) return 0L;
            String dt = compact.substring(0, 14);
            String tz = compact.length() >= 19 ? compact.substring(14, 19) : "+0000";
            SimpleDateFormat sdf = new SimpleDateFormat("yyyyMMddHHmmss Z", Locale.US);
            sdf.setTimeZone(TimeZone.getTimeZone("UTC"));
            Date d = sdf.parse(dt + " " + tz);
            return d != null ? d.getTime() : 0L;
        } catch (Exception e) {
            return 0L;
        }
    }

    public static JSONObject handleQuality(JSONObject body, boolean streamNdjson, OutputStream ndjsonOut) throws Exception {
        if (streamNdjson && ndjsonOut != null) {
            ndjsonOut.write("{\"ping\":true}\n".getBytes(StandardCharsets.UTF_8));
            ndjsonOut.flush();
        }
        JSONArray items = body.optJSONArray("items");
        if (items == null || items.length() == 0) {
            return new JSONObject().put("results", new JSONArray());
        }
        int limit = Math.min(40, items.length());
        final Object writeLock = new Object();
        List<Future<JSONObject>> futures = new ArrayList<>();

        for (int i = 0; i < limit; i++) {
            final JSONObject entry = items.optJSONObject(i);
            if (entry == null) continue;
            futures.add(QUALITY_POOL.submit(new Callable<JSONObject>() {
                @Override
                public JSONObject call() throws Exception {
                    JSONObject src = entry.optJSONObject("source");
                    String vodId = entry.optString("id", "").trim();
                    String srcKey = src != null ? src.optString("key", "") : "";
                    String srcUrl = src != null ? src.optString("url", "") : "";
                    JSONObject out = new JSONObject();
                    out.put("sourceKey", srcKey);
                    out.put("vodId", vodId);
                    if (src == null || !HttpClientHelper.isValidHttpUrl(srcUrl) || vodId.isEmpty()) {
                        out.put("error", "参数无效");
                        return out;
                    }

                    String cKey = "q:" + srcUrl.replaceAll("/+$", "") + "|" + vodId;
                    JSONObject cached = QUALITY_CACHE.get(cKey);
                    if (cached != null) {
                        out = new JSONObject(cached.toString());
                        out.put("sourceKey", srcKey);
                    } else {
                        try {
                            Map<String, String> p = new HashMap<>();
                            p.put("id", vodId);
                            p.put("source", src.toString());
                            JSONObject detail = CmsApiHandler.handleDetail(p);
                            JSONArray eps = detail.optJSONArray("episodes");
                            String play = (eps != null && eps.length() > 0) ? eps.getString(0) : "";
                            if (play.contains(".m3u8")) {
                                String m3u8 = HttpClientHelper.fetchText(play, null, 5500);
                                int maxH = 0;
                                Matcher rm = HLS_RES_RE.matcher(m3u8);
                                while (rm.find()) {
                                    int h = Integer.parseInt(rm.group(1));
                                    if (h > maxH) maxH = h;
                                }
                                if (maxH > 0) out.put("height", maxH);
                            }
                            QUALITY_CACHE.put(cKey, out, 1800_000L);
                        } catch (Exception e) {
                            out.put("error", e.getMessage() != null ? e.getMessage() : "探测失败");
                            QUALITY_CACHE.put(cKey, out, 120_000L);
                        }
                    }

                    if (streamNdjson && ndjsonOut != null) {
                        synchronized (writeLock) {
                            ndjsonOut.write((out.toString() + "\n").getBytes(StandardCharsets.UTF_8));
                            ndjsonOut.flush();
                        }
                    }
                    return out;
                }
            }));
        }

        JSONArray results = new JSONArray();
        for (Future<JSONObject> f : futures) {
            try { results.put(f.get()); } catch (Exception ignored) {}
        }
        return new JSONObject().put("results", results);
    }

    public static String handleHotList(Map<String, String> params) {
        String id = params.containsKey("id") ? params.get("id").trim() : "";
        String path = SIXTY_PATHS.get(id);
        if (path == null) return "{\"items\":[]}";
        String cacheKey = "hl:" + id;
        String cached = JSON_CACHE.get(cacheKey);
        if (cached != null) return cached;

        boolean isTv = !"douban_movie_weekly".equals(id);
        for (String base : new String[]{"https://60s.crystelf.top", "https://60s.viki.moe"}) {
            try {
                String txt = HttpClientHelper.fetchText(
                        base + path,
                        HttpClientHelper.headersOf("Accept", "application/json"),
                        8000);
                JSONObject json = new JSONObject(txt);
                JSONArray data = json.optJSONArray("data");
                if (data == null) continue;
                JSONArray items = new JSONArray();
                for (int i = 0; i < data.length(); i++) {
                    JSONObject r = data.optJSONObject(i);
                    if (r == null) continue;
                    String title = r.optString("title", "").trim();
                    String cover = r.optString("cover", r.optString("cover_proxy", "")).trim();
                    if (title.isEmpty() || cover.isEmpty()) continue;
                    JSONObject item = new JSONObject();
                    item.put("id", "baidu_teleplay".equals(id) ? ("baidu_" + i) : r.optString("id", "hot_" + i));
                    item.put("title", title);
                    item.put("cover", cover);
                    double rating = r.optDouble("rating", 0);
                    if (rating > 0) item.put("rating", String.format(Locale.US, "%.1f", rating));
                    item.put("isTv", isTv);
                    items.put(item);
                }
                String out = new JSONObject().put("items", items).toString();
                if (items.length() > 0) JSON_CACHE.put(cacheKey, out, 3600_000L);
                return out;
            } catch (Exception ignored) {}
        }
        return "{\"items\":[]}";
    }

    public static void handleHeroMedia(
            String method,
            Map<String, String> params,
            String rangeHeader,
            OutputStream clientOut) throws IOException {
        String streamUrl = params.containsKey("stream") ? params.get("stream").trim() : "";
        if (!streamUrl.isEmpty()) {
            try {
                URL u = new URL(streamUrl);
                if (!u.getHost().toLowerCase(Locale.ROOT).endsWith(".doubanio.com")) {
                    LuminaLocalServer.writeSimpleResponse(clientOut, 403, "text/plain", new byte[0]);
                    return;
                }
                Map<String, String> fwd = new HashMap<>();
                fwd.put("Referer", "https://m.douban.com/");
                if (rangeHeader != null && !rangeHeader.trim().isEmpty()) fwd.put("Range", rangeHeader.trim());
                HttpClientHelper.HttpResult res = HttpClientHelper.openRequest(
                        "HEAD".equalsIgnoreCase(method) ? "HEAD" : "GET",
                        streamUrl, fwd, 7000, 15_000, false, 0);
                try {
                    LuminaLocalServer.writeHeaderBlock(clientOut, res.status,
                            res.contentType != null ? res.contentType : "video/mp4",
                            res.contentLength, res.contentRange, "bytes");
                    if (!"HEAD".equalsIgnoreCase(method) && res.stream != null) {
                        byte[] buf = new byte[16 * 1024];
                        int n;
                        while ((n = res.stream.read(buf)) != -1) clientOut.write(buf, 0, n);
                    }
                    clientOut.flush();
                } finally {
                    if (res.stream != null) try { res.stream.close(); } catch (Exception ignored) {}
                    if (res.streamConn != null) try { res.streamConn.disconnect(); } catch (Exception ignored) {}
                }
            } catch (Exception e) {
                LuminaLocalServer.writeSimpleResponse(clientOut, 502, "text/plain", new byte[0]);
            }
            return;
        }

        String id = params.containsKey("id") ? params.get("id").trim() : "";
        if (!id.matches("\\d{4,12}")) {
            LuminaLocalServer.writeSimpleResponse(clientOut, 200, "application/json; charset=utf-8",
                    "{\"stillUrl\":null,\"trailerUrl\":null,\"intro\":null,\"genres\":[],\"year\":null}".getBytes(StandardCharsets.UTF_8));
            return;
        }
        boolean isTv = "1".equals(params.get("isTv")) || "true".equals(params.get("isTv"));
        String cacheKey = "hm:" + (isTv ? "tv" : "movie") + ":" + id;
        String cached = JSON_CACHE.get(cacheKey);
        if (cached != null) {
            LuminaLocalServer.writeSimpleResponse(clientOut, 200, "application/json; charset=utf-8", cached.getBytes(StandardCharsets.UTF_8));
            return;
        }

        String kind = isTv ? "tv" : "movie";
        String mobUa = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1";
        Map<String, String> h = HttpClientHelper.headersOf("User-Agent", mobUa, "Referer", "https://m.douban.com/" + kind + "/subject/" + id + "/");
        JSONObject out = new JSONObject();
        try {
            out.put("stillUrl", JSONObject.NULL);
            out.put("trailerUrl", JSONObject.NULL);
            out.put("intro", JSONObject.NULL);
            out.put("genres", new JSONArray());
            out.put("year", JSONObject.NULL);

            try {
                String pTxt = HttpClientHelper.fetchText("https://m.douban.com/rexxar/api/v2/" + kind + "/" + id + "/photos?count=12&type=S", h, 7000);
                JSONArray photos = new JSONObject(pTxt).optJSONArray("photos");
                if (photos != null) {
                    for (int i = 0; i < photos.length(); i++) {
                        JSONObject imgObj = photos.optJSONObject(i) != null ? photos.optJSONObject(i).optJSONObject("image") : null;
                        JSONObject pick = imgObj != null ? (imgObj.has("large") ? imgObj.optJSONObject("large") : imgObj.optJSONObject("normal")) : null;
                        if (pick != null && pick.optInt("width", 0) > pick.optInt("height", 0) * 1.15) {
                            out.put("stillUrl", pick.optString("url"));
                            break;
                        }
                    }
                }
            } catch (Exception ignored) {}

            try {
                String sTxt = HttpClientHelper.fetchText("https://m.douban.com/rexxar/api/v2/" + kind + "/" + id, h, 7000);
                JSONObject subj = new JSONObject(sTxt);
                String intro = subj.optString("intro", "").replaceAll("\\s+", " ").trim();
                if (!intro.isEmpty()) out.put("intro", intro.length() > 96 ? (intro.substring(0, 96) + "…") : intro);
                if (subj.has("year") && !subj.optString("year").isEmpty()) out.put("year", subj.optString("year"));
                if (subj.opt("genres") instanceof JSONArray) out.put("genres", subj.getJSONArray("genres"));
                JSONArray trailers = subj.optJSONArray("trailers");
                if (trailers != null && trailers.length() > 0) {
                    String vu = trailers.getJSONObject(0).optString("video_url", "");
                    if (!vu.isEmpty()) out.put("trailerUrl", vu);
                    if (out.isNull("stillUrl")) {
                        String cu = trailers.getJSONObject(0).optString("cover_url", "");
                        if (!cu.isEmpty()) out.put("stillUrl", cu);
                    }
                }
            } catch (Exception ignored) {}

            JSON_CACHE.put(cacheKey, out.toString(), 900_000L);
        } catch (Exception ignored) {}
        LuminaLocalServer.writeSimpleResponse(clientOut, 200, "application/json; charset=utf-8",
                out.toString().getBytes(StandardCharsets.UTF_8));
    }

    public static String handleUpdater() {
        String cacheKey = "apk:updater";
        String cached = JSON_CACHE.get(cacheKey);
        if (cached != null) return cached;
        try {
            String txt = HttpClientHelper.fetchText(
                    "https://api.github.com/repos/bytesmiracle/LuminaTV/releases/latest",
                    HttpClientHelper.headersOf("Accept", "application/vnd.github+json"),
                    6000);
            JSONObject rel = new JSONObject(txt);
            String tag = rel.optString("tag_name", "").replaceFirst("^v", "");
            boolean newer = !tag.isEmpty() && compareVersions(tag, "1.2.13") > 0;
            String apkUrl = "";
            JSONArray assets = rel.optJSONArray("assets");
            if (assets != null) {
                for (int i = 0; i < assets.length(); i++) {
                    JSONObject a = assets.optJSONObject(i);
                    if (a != null && a.optString("name", "").toLowerCase(Locale.ROOT).endsWith(".apk")) {
                        apkUrl = a.optString("browser_download_url", "");
                        break;
                    }
                }
            }
            JSONObject out = new JSONObject();
            out.put("updateAvailable", newer && !apkUrl.isEmpty());
            out.put("currentVersion", "1.2.13");
            out.put("latestVersion", tag.isEmpty() ? "1.2.13" : tag);
            if (!apkUrl.isEmpty()) out.put("downloadUrl", apkUrl);
            String json = out.toString();
            JSON_CACHE.put(cacheKey, json, 1800_000L);
            return json;
        } catch (Exception e) {
            return "{\"updateAvailable\":false,\"currentVersion\":\"1.2.13\"}";
        }
    }

    private static int compareVersions(String a, String b) {
        String[] pa = a.split("\\.");
        String[] pb = b.split("\\.");
        int len = Math.max(pa.length, pb.length);
        for (int i = 0; i < len; i++) {
            int va = i < pa.length ? parseIntSafe(pa[i]) : 0;
            int vb = i < pb.length ? parseIntSafe(pb[i]) : 0;
            if (va != vb) return Integer.compare(va, vb);
        }
        return 0;
    }

    private static int parseIntSafe(String s) {
        try { return Integer.parseInt(s.replaceAll("[^0-9]", "")); } catch (Exception e) { return 0; }
    }
}
