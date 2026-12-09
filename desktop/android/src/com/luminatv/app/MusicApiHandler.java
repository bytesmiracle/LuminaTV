package com.luminatv.app;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 音乐大厅与高清 MV 全套原生处理器（minSdk 23 安全实现）：
 * - 覆盖 /api/music/{chart,search,url,pic,catalog,mv}，支持 600x600 封面升级、LRC 同步歌词、MP3/FLAC/MP4 Range 流式播放与下载。
 */
public final class MusicApiHandler {

    private static final String[] METING_NODES = {
            "https://api.i-meto.com/meting/api",
            "https://api.injahow.cn/meting/",
    };

    private static final Map<String, String> CHART_PLAYLISTS = new HashMap<>();
    private static final Map<String, String> AREA_PLAYLISTS = new HashMap<>();
    private static final Map<String, String> AREA_LIVE_QUERY = new HashMap<>();
    private static final Map<String, String> BR_LABELS = new HashMap<>();

    static {
        CHART_PLAYLISTS.put("hot", "3778678");
        CHART_PLAYLISTS.put("new", "3779629");
        CHART_PLAYLISTS.put("classic", "19723756");
        CHART_PLAYLISTS.put("west", "2809513713");
        CHART_PLAYLISTS.put("jpkr", "5059644681");

        AREA_PLAYLISTS.put("内地", "3778678");
        AREA_PLAYLISTS.put("港台", "71385702");
        AREA_PLAYLISTS.put("欧美", "2809513713");
        AREA_PLAYLISTS.put("日本", "60131");
        AREA_PLAYLISTS.put("韩国", "745956260");

        AREA_LIVE_QUERY.put("全部", "演唱会 现场 Live");
        AREA_LIVE_QUERY.put("内地", "华语 演唱会 现场 Live");
        AREA_LIVE_QUERY.put("港台", "港台 香港 演唱会 现场 Live");
        AREA_LIVE_QUERY.put("欧美", "欧美 Live Concert");
        AREA_LIVE_QUERY.put("日本", "日本 演唱会 Live");
        AREA_LIVE_QUERY.put("韩国", "韩国 演唱会 现场 Live");

        BR_LABELS.put("1080", "1080P 蓝光");
        BR_LABELS.put("720", "720P 超清");
        BR_LABELS.put("480", "480P 标清");
        BR_LABELS.put("240", "240P 流畅");
    }

    private static final HttpClientHelper.TtlCache<String> JSON_CACHE = new HttpClientHelper.TtlCache<>(96);
    private static final HttpClientHelper.TtlCache<CachedImage> PIC_CACHE = new HttpClientHelper.TtlCache<>(180);

    private static final Pattern LRC_TIME_RE = Pattern.compile("\\[(\\d{1,2}):(\\d{2})(?:\\.(\\d{1,3}))?\\]");

    private static final class CachedImage {
        final byte[] data;
        final String contentType;
        CachedImage(byte[] data, String contentType) {
            this.data = data;
            this.contentType = contentType;
        }
    }

    private MusicApiHandler() {}

    private static Map<String, String> neteaseHeaders() {
        return HttpClientHelper.headersOf(
                "User-Agent", HttpClientHelper.DEFAULT_UA,
                "Referer", "https://music.163.com/",
                "Accept", "application/json"
        );
    }

    private static JSONArray curatedRadioArray() {
        String[][] rows = {
                {"radio_cn_pop", "流行热歌电台 · 24小时不停播", "华语流行 · 实时热播", "https://lhttp.qtfm.cn/live/20211686/64k.mp3"},
                {"radio_cn_classic", "经典老歌怀旧台", "80/90/00 年代金曲", "https://lhttp.qtfm.cn/live/5022308/64k.mp3"},
                {"radio_cn_cantonese", "粤语金曲精选台", "港乐经典 · 24/7", "https://lhttp.qtfm.cn/live/4915/64k.mp3"},
                {"radio_cn_chill", "轻音乐与工作专注台", "纯音乐 / 舒缓减压", "https://lhttp.qtfm.cn/live/4969/64k.mp3"},
                {"radio_cn_hit", "华语音乐新歌台", "全天华语好歌", "https://lhttp.qtfm.cn/live/15318703/64k.mp3"},
        };
        JSONArray arr = new JSONArray();
        for (String[] r : rows) {
            try {
                JSONObject o = new JSONObject();
                o.put("id", r[0]);
                o.put("name", r[1]);
                o.put("artist", "蜻蜓音乐电台");
                o.put("album", r[2]);
                o.put("source", "radio");
                o.put("directUrl", r[3]);
                o.put("isRadio", true);
                arr.put(o);
            } catch (Exception ignored) {}
        }
        return arr;
    }

    private static String extractQueryId(String urlStr, String fallback) {
        try {
            String q = new URL(urlStr).getQuery();
            if (q != null) {
                for (String p : q.split("&")) {
                    int eq = p.indexOf('=');
                    if (eq > 0 && "id".equals(p.substring(0, eq))) {
                        String val = HttpClientHelper.urlDecode(p.substring(eq + 1));
                        if (!val.isEmpty()) return val;
                    }
                }
            }
        } catch (Exception ignored) {}
        return fallback;
    }

    public static String handleChart(Map<String, String> params) throws Exception {
        String type = params.containsKey("type") ? params.get("type").trim() : "hot";
        if ("radio".equals(type)) {
            return new JSONObject().put("list", curatedRadioArray()).toString();
        }
        String cacheKey = "mc:" + type;
        String cached = JSON_CACHE.get(cacheKey);
        if (cached != null) return cached;

        String pid = CHART_PLAYLISTS.containsKey(type) ? CHART_PLAYLISTS.get(type) : CHART_PLAYLISTS.get("hot");
        for (String node : METING_NODES) {
            try {
                String sep = node.contains("?") ? "&" : "?";
                String txt = HttpClientHelper.fetchText(
                        node + sep + "server=netease&type=playlist&id=" + pid,
                        HttpClientHelper.headersOf("Accept", "application/json"),
                        8000);
                JSONArray raw = new JSONArray(txt);
                JSONArray list = new JSONArray();
                int cap = Math.min(35, raw.length());
                for (int i = 0; i < cap; i++) {
                    JSONObject r = raw.optJSONObject(i);
                    if (r == null) continue;
                    String name = r.optString("name", r.optString("title", "")).trim();
                    String playUrl = r.optString("url", "").trim();
                    if (name.isEmpty() || playUrl.isEmpty()) continue;
                    JSONObject t = new JSONObject();
                    t.put("id", extractQueryId(playUrl, "chart_" + pid + "_" + i));
                    t.put("name", name);
                    t.put("artist", r.optString("artist", r.optString("author", "未知歌手")).trim());
                    t.put("album", "");
                    t.put("source", "netease");
                    String pic = r.optString("pic", "");
                    if (!pic.isEmpty()) t.put("coverUrl", pic);
                    t.put("playUrl", playUrl);
                    String lrc = r.optString("lrc", "");
                    if (!lrc.isEmpty()) t.put("lrcUrl", lrc);
                    list.put(t);
                }
                if (list.length() > 0) {
                    String json = new JSONObject().put("list", list).toString();
                    JSON_CACHE.put(cacheKey, json, 600_000L);
                    return json;
                }
            } catch (Exception ignored) {}
        }
        return new JSONObject().put("list", curatedRadioArray()).toString();
    }

    public static String handleSearch(Map<String, String> params) throws Exception {
        String q = params.containsKey("q") ? params.get("q").trim() : "";
        if (q.isEmpty()) return "{\"list\":[]}";
        if (q.length() > 80) q = q.substring(0, 80);
        String source = params.containsKey("source") ? params.get("source").trim() : "all";
        String customApi = params.containsKey("api") ? params.get("api").trim() : "";

        String cacheKey = "ms:" + source + ":" + customApi + ":" + q;
        String cached = JSON_CACHE.get(cacheKey);
        if (cached != null) return cached;

        List<String> nodes = new ArrayList<>();
        if (HttpClientHelper.isValidHttpUrl(customApi)) nodes.add(customApi);
        nodes.addAll(Arrays.asList(METING_NODES));

        List<String> platforms = "all".equals(source)
                ? Arrays.asList("netease", "tencent", "kuwo", "kugou")
                : Collections.singletonList(source);

        JSONArray merged = new JSONArray();
        Set<String> seen = new HashSet<>();

        for (String srv : platforms) {
            if ("radio".equals(srv)) continue;
            for (String node : nodes) {
                try {
                    String sep = node.contains("?") ? "&" : "?";
                    String txt = HttpClientHelper.fetchText(
                            node + sep + "server=" + HttpClientHelper.urlEncode(srv) + "&type=search&id=" + HttpClientHelper.urlEncode(q),
                            HttpClientHelper.headersOf("Accept", "application/json"),
                            8000);
                    JSONArray raw = new JSONArray(txt);
                    if (raw.length() == 0) continue;
                    for (int i = 0; i < raw.length(); i++) {
                        JSONObject r = raw.optJSONObject(i);
                        if (r == null) continue;
                        String name = r.optString("title", r.optString("name", "")).trim();
                        String playUrl = r.optString("url", "").trim();
                        if (name.isEmpty() || playUrl.isEmpty()) continue;
                        String artist = r.optString("author", r.optString("artist", "未知歌手")).trim();
                        String dedupKey = (name + "|" + artist + "|" + srv).toLowerCase(Locale.ROOT);
                        if (!seen.add(dedupKey)) continue;
                        JSONObject t = new JSONObject();
                        t.put("id", extractQueryId(playUrl, srv + "_" + i + "_" + name));
                        t.put("name", name);
                        t.put("artist", artist);
                        t.put("album", "");
                        t.put("source", srv);
                        String pic = r.optString("pic", "");
                        if (!pic.isEmpty()) t.put("coverUrl", pic);
                        t.put("playUrl", playUrl);
                        String lrc = r.optString("lrc", "");
                        if (!lrc.isEmpty()) t.put("lrcUrl", lrc);
                        merged.put(t);
                    }
                    break;
                } catch (Exception ignored) {}
            }
        }

        // Apple iTunes 试听兜底
        if (merged.length() == 0) {
            try {
                String txt = HttpClientHelper.fetchText(
                        "https://itunes.apple.com/search?term=" + HttpClientHelper.urlEncode(q) + "&media=music&entity=song&limit=20&country=CN",
                        null,
                        7000);
                JSONArray results = new JSONObject(txt).optJSONArray("results");
                if (results != null) {
                    for (int i = 0; i < results.length(); i++) {
                        JSONObject r = results.optJSONObject(i);
                        if (r == null) continue;
                        String trackName = r.optString("trackName", "").trim();
                        String preview = r.optString("previewUrl", "").trim();
                        if (trackName.isEmpty() || preview.isEmpty()) continue;
                        JSONObject t = new JSONObject();
                        t.put("id", String.valueOf(r.opt("trackId")));
                        t.put("name", trackName);
                        t.put("artist", r.optString("artistName", "未知歌手"));
                        t.put("album", r.optString("collectionName", ""));
                        t.put("source", "netease");
                        t.put("coverUrl", r.optString("artworkUrl100", "").replace("100x100", "300x300"));
                        t.put("playUrl", preview);
                        merged.put(t);
                    }
                }
            } catch (Exception ignored) {}
        }

        String out = new JSONObject().put("list", merged).toString();
        if (merged.length() > 0) JSON_CACHE.put(cacheKey, out, 300_000L);
        return out;
    }

    public static void handleUrl(
            String method,
            Map<String, String> params,
            String rangeHeader,
            OutputStream clientOut) throws Exception {
        String id = params.containsKey("id") ? params.get("id").trim() : "";
        String source = params.containsKey("source") ? params.get("source").trim() : "netease";
        String playUrlParam = params.containsKey("playUrl") ? params.get("playUrl").trim() : "";
        String lrcUrlParam = params.containsKey("lrcUrl") ? params.get("lrcUrl").trim() : "";
        String titleParam = params.containsKey("title") ? params.get("title").trim() : "";
        String artistParam = params.containsKey("artist") ? params.get("artist").trim() : "";
        boolean isStream = "1".equals(params.get("stream"));
        boolean isDownload = "1".equals(params.get("download"));
        String filenameParam = params.containsKey("filename") ? params.get("filename").trim() : "music";

        List<String> candidates = new ArrayList<>();
        String matchedLrcUrl = lrcUrlParam;
        boolean isPreviewOnly = playUrlParam.toLowerCase(Locale.ROOT).contains("itunes.apple.com")
                || playUrlParam.toLowerCase(Locale.ROOT).contains("mzstatic.com");

        if (isPreviewOnly && !titleParam.isEmpty()) {
            try {
                String q = (titleParam + " " + artistParam).trim();
                String txt = HttpClientHelper.fetchText(
                        "https://api.i-meto.com/meting/api?server=netease&type=search&id=" + HttpClientHelper.urlEncode(q),
                        HttpClientHelper.headersOf("Accept", "application/json"),
                        5000);
                JSONArray rows = new JSONArray(txt);
                for (int i = 0; i < rows.length(); i++) {
                    JSONObject r = rows.optJSONObject(i);
                    if (r == null) continue;
                    String u = r.optString("url", "").trim();
                    if (!u.isEmpty()) {
                        candidates.add(u);
                        String l = r.optString("lrc", "").trim();
                        if (!l.isEmpty() && matchedLrcUrl.isEmpty()) matchedLrcUrl = l;
                        break;
                    }
                }
            } catch (Exception ignored) {}
        }

        if (HttpClientHelper.isValidHttpUrl(playUrlParam)) candidates.add(playUrlParam);
        if (!id.isEmpty() && !isPreviewOnly) {
            for (String node : METING_NODES) {
                String sep = node.contains("?") ? "&" : "?";
                candidates.add(node + sep + "server=" + HttpClientHelper.urlEncode(source) + "&type=url&id=" + HttpClientHelper.urlEncode(id));
            }
        }

        if (candidates.isEmpty()) {
            LuminaLocalServer.writeSimpleResponse(clientOut, 400, "application/json; charset=utf-8",
                    "{\"error\":\"缺少音频地址或歌曲 ID\"}".getBytes(StandardCharsets.UTF_8));
            return;
        }

        if (isStream || isDownload) {
            Map<String, String> fwd = new HashMap<>();
            fwd.put("Accept", "*/*");
            if (rangeHeader != null && !rangeHeader.trim().isEmpty()) fwd.put("Range", rangeHeader.trim());

            for (String target : candidates) {
                HttpClientHelper.HttpResult res = null;
                try {
                    res = HttpClientHelper.openRequest(
                            "HEAD".equalsIgnoreCase(method) ? "HEAD" : "GET",
                            target,
                            fwd,
                            7000,
                            15_000,
                            false,
                            0);
                    String ct = res.contentType != null ? res.contentType : "audio/mpeg";
                    if (res.status >= 400 || ct.contains("text/html") || ct.contains("application/json")) {
                        if (res.stream != null) try { res.stream.close(); } catch (Exception ignored) {}
                        if (res.streamConn != null) try { res.streamConn.disconnect(); } catch (Exception ignored) {}
                        continue;
                    }
                    String ext = ct.toLowerCase(Locale.ROOT).contains("flac") ? "flac"
                            : (ct.toLowerCase(Locale.ROOT).contains("mp4") || ct.toLowerCase(Locale.ROOT).contains("aac") || ct.toLowerCase(Locale.ROOT).contains("m4a")) ? "m4a"
                            : "mp3";
                    String safeName = filenameParam.replaceAll("[\\\\/:*?\"<>|]", "_");
                    if (safeName.isEmpty()) safeName = "music";
                    String disposition = isDownload
                            ? "attachment; filename=\"music." + ext + "\"; filename*=UTF-8''" + HttpClientHelper.urlEncode(safeName + "." + ext)
                            : null;
                    writeStreamHeaders(clientOut, res.status, ct, res.contentLength, res.contentRange, "bytes", disposition);
                    if (!"HEAD".equalsIgnoreCase(method) && res.stream != null) {
                        byte[] buf = new byte[16 * 1024];
                        int n;
                        while ((n = res.stream.read(buf)) != -1) {
                            clientOut.write(buf, 0, n);
                        }
                    }
                    clientOut.flush();
                    if (res.stream != null) try { res.stream.close(); } catch (Exception ignored) {}
                    if (res.streamConn != null) try { res.streamConn.disconnect(); } catch (Exception ignored) {}
                    return;
                } catch (Exception ignored) {
                    if (res != null) {
                        if (res.stream != null) try { res.stream.close(); } catch (Exception ignored2) {}
                        if (res.streamConn != null) try { res.streamConn.disconnect(); } catch (Exception ignored2) {}
                    }
                }
            }
            LuminaLocalServer.writeSimpleResponse(clientOut, 404, "application/json; charset=utf-8",
                    "{\"error\":\"该曲目暂不可播，请切换其他版本\"}".getBytes(StandardCharsets.UTF_8));
            return;
        }

        // 元数据模式：校验可用候选项 + 解析同步歌词
        String okCandidate = candidates.get(0);
        for (String c : candidates) {
            try {
                HttpClientHelper.HttpResult head = HttpClientHelper.openRequest("HEAD", c, null, 5000, 6000, false, 0);
                if (head.stream != null) try { head.stream.close(); } catch (Exception ignored) {}
                if (head.streamConn != null) try { head.streamConn.disconnect(); } catch (Exception ignored) {}
                String ct = head.contentType != null ? head.contentType : "";
                if (head.status >= 200 && head.status < 400 && !ct.contains("text/html") && !ct.contains("application/json")) {
                    okCandidate = c;
                    break;
                }
            } catch (Exception ignored) {}
        }

        JSONArray lyrics = resolveLrcLines(id, source, matchedLrcUrl, titleParam, artistParam, isPreviewOnly);
        String streamUrl = "/api/music/url?id=" + HttpClientHelper.urlEncode(id)
                + "&source=" + HttpClientHelper.urlEncode(source)
                + "&stream=1&playUrl=" + HttpClientHelper.urlEncode(okCandidate);
        JSONObject out = new JSONObject();
        out.put("url", streamUrl);
        out.put("br", "HQ");
        out.put("lyrics", lyrics);
        LuminaLocalServer.writeSimpleResponse(clientOut, 200, "application/json; charset=utf-8",
                out.toString().getBytes(StandardCharsets.UTF_8));
    }

    private static JSONArray resolveLrcLines(
            String id,
            String source,
            String matchedLrcUrl,
            String titleParam,
            String artistParam,
            boolean isPreviewOnly) {
        if ("netease".equals(source) && id.matches("\\d+") && !isPreviewOnly) {
            try {
                String txt = HttpClientHelper.fetchText(
                        "https://music.163.com/api/song/lyric?id=" + id + "&lv=1&kv=1&tv=-1",
                        neteaseHeaders(),
                        4500);
                JSONObject lrcObj = new JSONObject(txt).optJSONObject("lrc");
                if (lrcObj != null) {
                    JSONArray parsed = parseLrcToJson(lrcObj.optString("lyric", ""));
                    if (parsed.length() > 0) return parsed;
                }
            } catch (Exception ignored) {}
        }

        List<String> targets = new ArrayList<>();
        if (HttpClientHelper.isValidHttpUrl(matchedLrcUrl)) targets.add(matchedLrcUrl);
        if (!id.isEmpty() && !isPreviewOnly) {
            for (String node : METING_NODES) {
                String sep = node.contains("?") ? "&" : "?";
                targets.add(node + sep + "server=" + HttpClientHelper.urlEncode(source) + "&type=lrc&id=" + HttpClientHelper.urlEncode(id));
            }
        }
        for (String u : targets) {
            try {
                JSONArray parsed = parseLrcToJson(HttpClientHelper.fetchText(u, null, 4500));
                if (parsed.length() > 0) return parsed;
            } catch (Exception ignored) {}
        }

        if (!titleParam.isEmpty()) {
            try {
                String q = (titleParam + " " + artistParam).trim();
                String txt = HttpClientHelper.fetchText(
                        "https://music.163.com/api/search/get?s=" + HttpClientHelper.urlEncode(q) + "&type=1&limit=3",
                        neteaseHeaders(),
                        4500);
                JSONObject resObj = new JSONObject(txt).optJSONObject("result");
                JSONArray songs = resObj != null ? resObj.optJSONArray("songs") : null;
                if (songs != null && songs.length() > 0) {
                    String matchedId = String.valueOf(songs.getJSONObject(0).opt("id"));
                    String lTxt = HttpClientHelper.fetchText(
                            "https://music.163.com/api/song/lyric?id=" + matchedId + "&lv=1&kv=1&tv=-1",
                            neteaseHeaders(),
                            4500);
                    JSONObject lrcObj = new JSONObject(lTxt).optJSONObject("lrc");
                    if (lrcObj != null) {
                        JSONArray parsed = parseLrcToJson(lrcObj.optString("lyric", ""));
                        if (parsed.length() > 0) return parsed;
                    }
                }
            } catch (Exception ignored) {}
        }
        return new JSONArray();
    }

    private static JSONArray parseLrcToJson(String raw) throws Exception {
        if (raw == null || raw.trim().isEmpty()) return new JSONArray();
        List<double[]> rows = new ArrayList<>();
        List<String> texts = new ArrayList<>();
        for (String line : raw.split("\\r?\\n")) {
            Matcher m = LRC_TIME_RE.matcher(line);
            List<Double> times = new ArrayList<>();
            while (m.find()) {
                int min = Integer.parseInt(m.group(1));
                int sec = Integer.parseInt(m.group(2));
                String msStr = m.group(3);
                int ms = 0;
                if (msStr != null && !msStr.isEmpty()) {
                    while (msStr.length() < 3) msStr += "0";
                    ms = Integer.parseInt(msStr.substring(0, 3));
                }
                times.add(min * 60.0 + sec + ms / 1000.0);
            }
            String text = LRC_TIME_RE.matcher(line).replaceAll("").trim();
            if (!times.isEmpty() && !text.isEmpty()) {
                for (Double t : times) {
                    int idx = texts.size();
                    texts.add(text);
                    rows.add(new double[]{t, idx});
                }
            }
        }
        Collections.sort(rows, new Comparator<double[]>() {
            @Override
            public int compare(double[] a, double[] b) {
                return Double.compare(a[0], b[0]);
            }
        });
        JSONArray arr = new JSONArray();
        for (double[] r : rows) {
            JSONObject o = new JSONObject();
            o.put("time", Math.round(r[0] * 100.0) / 100.0);
            o.put("text", texts.get((int) r[1]));
            arr.put(o);
        }
        return arr;
    }

    private static String upgradeCoverUrl(String url) {
        String out = url.replaceFirst("(?i)^http://", "https://");
        if (out.toLowerCase(Locale.ROOT).contains("music.126.net")) {
            if (out.matches("(?i).*[?&]param=\\d+y\\d+.*")) {
                out = out.replaceAll("(?i)([?&]param=)\\d+y\\d+", "$1600y600");
            } else {
                out += (out.contains("?") ? "&" : "?") + "param=600y600";
            }
        }
        if (out.toLowerCase(Locale.ROOT).contains("mzstatic.com")) {
            out = out.replaceAll("(?i)/\\d+x\\d+bb\\.", "/600x600bb.");
        }
        return out;
    }

    public static void handlePic(Map<String, String> params, OutputStream clientOut) throws IOException {
        String rawUrl = params.containsKey("url") ? params.get("url").trim() : "";
        String q = params.containsKey("q") ? params.get("q").trim() : "";

        CachedImage img = null;
        if (HttpClientHelper.isValidHttpUrl(rawUrl)) {
            img = fetchHdImage(rawUrl);
        }
        if (img == null && !q.isEmpty()) {
            try {
                String txt = HttpClientHelper.fetchText(
                        "https://itunes.apple.com/search?term=" + HttpClientHelper.urlEncode(q) + "&media=music&entity=song&limit=1&country=CN",
                        null,
                        5000);
                JSONArray results = new JSONObject(txt).optJSONArray("results");
                if (results != null && results.length() > 0) {
                    String art = results.getJSONObject(0).optString("artworkUrl100", "").replace("100x100bb", "600x600bb");
                    if (HttpClientHelper.isValidHttpUrl(art)) img = fetchHdImage(art);
                }
            } catch (Exception ignored) {}
        }

        if (img == null) {
            LuminaLocalServer.writeSimpleResponse(clientOut, 404, "text/plain", new byte[0]);
            return;
        }
        LuminaLocalServer.writeSimpleResponse(clientOut, 200, img.contentType, img.data);
    }

    private static CachedImage fetchHdImage(String rawUrl) {
        String target = upgradeCoverUrl(rawUrl);
        CachedImage cached = PIC_CACHE.get(target);
        if (cached != null) return cached;

        try {
            if (target.toLowerCase(Locale.ROOT).contains("meting")) {
                HttpURLConnection probe = (HttpURLConnection) new URL(target).openConnection();
                probe.setInstanceFollowRedirects(false);
                probe.setConnectTimeout(4500);
                probe.setReadTimeout(4500);
                probe.setRequestProperty("User-Agent", HttpClientHelper.DEFAULT_UA);
                String loc = probe.getHeaderField("Location");
                probe.disconnect();
                if (HttpClientHelper.isValidHttpUrl(loc)) {
                    target = upgradeCoverUrl(loc);
                }
            }
            HttpClientHelper.HttpResult res = HttpClientHelper.openRequest(
                    "GET",
                    target,
                    HttpClientHelper.headersOf("Accept", "image/*,*/*;q=0.8"),
                    5000,
                    8000,
                    true,
                    6 * 1024 * 1024);
            if (res.status >= 200 && res.status < 300
                    && res.contentType != null && res.contentType.startsWith("image/")
                    && res.body != null && res.body.length >= 200) {
                CachedImage out = new CachedImage(res.body, res.contentType);
                PIC_CACHE.put(target, out, 3600_000L);
                return out;
            }
        } catch (Exception ignored) {}
        return null;
    }

    public static String handleCatalog(Map<String, String> params) throws Exception {
        String type = params.containsKey("type") ? params.get("type").trim() : "artist";
        if ("album".equals(type)) {
            String id = params.containsKey("id") ? params.get("id").trim() : "";
            if (id.isEmpty()) throw new IllegalArgumentException("缺少专辑 ID");
            String txt = HttpClientHelper.fetchText(
                    "https://itunes.apple.com/lookup?id=" + HttpClientHelper.urlEncode(id) + "&entity=song&country=CN&lang=zh_cn",
                    HttpClientHelper.headersOf("Accept", "application/json"),
                    8000);
            JSONArray rows = new JSONObject(txt).optJSONArray("results");
            JSONObject col = null;
            if (rows != null) {
                for (int i = 0; i < rows.length(); i++) {
                    JSONObject r = rows.optJSONObject(i);
                    if (r != null && "collection".equals(r.optString("wrapperType"))) {
                        col = r;
                        break;
                    }
                }
            }
            if (col == null) throw new IllegalStateException("未找到该专辑信息");

            JSONObject album = new JSONObject();
            album.put("id", String.valueOf(col.opt("collectionId")));
            album.put("name", col.optString("collectionName", "未知专辑"));
            album.put("artist", col.optString("artistName", "未知歌手"));
            album.put("coverUrl", col.optString("artworkUrl100", "").replace("100x100bb", "600x600bb"));
            String rel = col.optString("releaseDate", "");
            album.put("releaseYear", rel.length() >= 4 ? rel.substring(0, 4) : "");
            if (col.has("primaryGenreName")) album.put("genre", col.optString("primaryGenreName"));
            album.put("trackCount", col.optInt("trackCount", 0));

            JSONArray tracks = new JSONArray();
            if (rows != null) {
                for (int i = 0; i < rows.length(); i++) {
                    JSONObject r = rows.optJSONObject(i);
                    if (r == null || !"track".equals(r.optString("wrapperType"))) continue;
                    String tName = r.optString("trackName", "").trim();
                    if (tName.isEmpty()) continue;
                    JSONObject t = new JSONObject();
                    t.put("id", String.valueOf(r.opt("trackId")));
                    t.put("name", tName);
                    t.put("artist", r.optString("artistName", album.optString("artist")));
                    t.put("album", album.optString("name"));
                    t.put("source", "netease");
                    String art = r.optString("artworkUrl100", col.optString("artworkUrl100", "")).replace("100x100bb", "600x600bb");
                    if (!art.isEmpty()) t.put("coverUrl", art);
                    String prev = r.optString("previewUrl", "");
                    if (!prev.isEmpty()) t.put("playUrl", prev);
                    tracks.put(t);
                }
            }
            return new JSONObject().put("album", album).put("tracks", tracks).toString();
        }

        String name = params.containsKey("name") ? params.get("name").trim() : "";
        if (name.isEmpty()) return "{\"albums\":[],\"topTracks\":[]}";
        if (name.length() > 60) name = name.substring(0, 60);

        String cacheKey = "cat:" + name;
        String cached = JSON_CACHE.get(cacheKey);
        if (cached != null) return cached;

        JSONArray albums = new JSONArray();
        Set<String> seen = new HashSet<>();
        try {
            String txt = HttpClientHelper.fetchText(
                    "https://itunes.apple.com/search?term=" + HttpClientHelper.urlEncode(name) + "&media=music&entity=album&limit=24&country=CN&lang=zh_cn",
                    null,
                    8000);
            JSONArray raw = new JSONObject(txt).optJSONArray("results");
            if (raw != null) {
                for (int i = 0; i < raw.length() && albums.length() < 18; i++) {
                    JSONObject r = raw.optJSONObject(i);
                    if (r == null) continue;
                    String cname = r.optString("collectionName", "").trim();
                    if (cname.isEmpty() || !seen.add(cname.toLowerCase(Locale.ROOT))) continue;
                    JSONObject a = new JSONObject();
                    a.put("id", String.valueOf(r.opt("collectionId")));
                    a.put("name", cname);
                    a.put("artist", r.optString("artistName", name));
                    a.put("coverUrl", r.optString("artworkUrl100", "").replace("100x100bb", "600x600bb"));
                    String rel = r.optString("releaseDate", "");
                    a.put("releaseYear", rel.length() >= 4 ? rel.substring(0, 4) : "");
                    if (r.has("primaryGenreName")) a.put("genre", r.optString("primaryGenreName"));
                    a.put("trackCount", r.optInt("trackCount", 0));
                    albums.put(a);
                }
            }
        } catch (Exception ignored) {}

        JSONArray topTracks = new JSONArray();
        try {
            String txt = HttpClientHelper.fetchText(
                    "https://api.i-meto.com/meting/api?server=netease&type=search&id=" + HttpClientHelper.urlEncode(name),
                    HttpClientHelper.headersOf("Accept", "application/json"),
                    7000);
            JSONArray raw = new JSONArray(txt);
            for (int i = 0; i < Math.min(25, raw.length()); i++) {
                JSONObject r = raw.optJSONObject(i);
                if (r == null) continue;
                String tName = r.optString("title", r.optString("name", "")).trim();
                String playUrl = r.optString("url", "").trim();
                if (tName.isEmpty() || playUrl.isEmpty()) continue;
                JSONObject t = new JSONObject();
                t.put("id", extractQueryId(playUrl, "artist_" + i));
                t.put("name", tName);
                t.put("artist", r.optString("author", r.optString("artist", name)).trim());
                t.put("album", "");
                t.put("source", "netease");
                if (r.has("pic")) t.put("coverUrl", r.optString("pic"));
                t.put("playUrl", playUrl);
                if (r.has("lrc")) t.put("lrcUrl", r.optString("lrc"));
                topTracks.put(t);
            }
        } catch (Exception ignored) {}

        String cover = albums.length() > 0
                ? albums.getJSONObject(0).optString("coverUrl", "")
                : (topTracks.length() > 0 ? topTracks.getJSONObject(0).optString("coverUrl", "") : "");
        JSONObject out = new JSONObject();
        out.put("artist", name);
        out.put("coverUrl", cover);
        out.put("albums", albums);
        out.put("topTracks", topTracks);
        String json = out.toString();
        JSON_CACHE.put(cacheKey, json, 600_000L);
        return json;
    }

    public static void handleMv(
            String method,
            Map<String, String> params,
            String rangeHeader,
            OutputStream clientOut) throws Exception {
        String id = params.containsKey("id") ? params.get("id").trim() : "";
        boolean stream = "1".equals(params.get("stream"));

        if (stream && !id.isEmpty()) {
            JSONObject detail = fetchMvDetail(id);
            if (detail == null || detail.optJSONArray("qualities") == null || detail.getJSONArray("qualities").length() == 0) {
                LuminaLocalServer.writeSimpleResponse(clientOut, 404, "application/json; charset=utf-8",
                        "{\"error\":\"未获取到可播 MV 视频流\"}".getBytes(StandardCharsets.UTF_8));
                return;
            }
            JSONArray quals = detail.getJSONArray("qualities");
            String reqBr = params.containsKey("br") ? params.get("br").trim() : "";
            String targetUrl = quals.getJSONObject(0).getString("url");
            if (!reqBr.isEmpty()) {
                for (int i = 0; i < quals.length(); i++) {
                    if (reqBr.equals(quals.getJSONObject(i).optString("br"))) {
                        targetUrl = quals.getJSONObject(i).getString("url");
                        break;
                    }
                }
            }
            Map<String, String> fwd = new HashMap<>();
            fwd.put("Referer", "https://music.163.com/");
            fwd.put("Accept", "*/*");
            if (rangeHeader != null && !rangeHeader.trim().isEmpty()) fwd.put("Range", rangeHeader.trim());

            HttpClientHelper.HttpResult res = HttpClientHelper.openRequest(
                    "HEAD".equalsIgnoreCase(method) ? "HEAD" : "GET",
                    targetUrl,
                    fwd,
                    7000,
                    15_000,
                    false,
                    0);
            try {
                boolean download = "1".equals(params.get("download"));
                String title = params.containsKey("title") ? params.get("title").trim() : ("MV-" + id);
                String safeName = title.replaceAll("[\\\\/:*?\"<>|]+", "_");
                String disp = download ? "attachment; filename*=UTF-8''" + HttpClientHelper.urlEncode(safeName + ".mp4") : null;
                writeStreamHeaders(clientOut, res.status, res.contentType != null ? res.contentType : "video/mp4",
                        res.contentLength, res.contentRange, "bytes", disp);
                if (!"HEAD".equalsIgnoreCase(method) && res.stream != null) {
                    byte[] buf = new byte[16 * 1024];
                    int n;
                    while ((n = res.stream.read(buf)) != -1) {
                        clientOut.write(buf, 0, n);
                    }
                }
                clientOut.flush();
            } finally {
                if (res.stream != null) try { res.stream.close(); } catch (Exception ignored) {}
                if (res.streamConn != null) try { res.streamConn.disconnect(); } catch (Exception ignored) {}
            }
            return;
        }

        if (!id.isEmpty()) {
            JSONObject detail = fetchMvDetail(id);
            if (detail == null) {
                LuminaLocalServer.writeSimpleResponse(clientOut, 404, "application/json; charset=utf-8",
                        "{\"error\":\"未找到该 MV 详情\"}".getBytes(StandardCharsets.UTF_8));
                return;
            }
            LuminaLocalServer.writeSimpleResponse(clientOut, 200, "application/json; charset=utf-8",
                    detail.toString().getBytes(StandardCharsets.UTF_8));
            return;
        }

        String mode = params.containsKey("mode") ? params.get("mode").trim() : "all";
        String area = params.containsKey("area") ? params.get("area").trim() : "全部";
        String q = params.containsKey("q") ? params.get("q").trim() : "";
        int limit = 36;
        int offset = 0;
        try { limit = Math.min(48, Math.max(6, Integer.parseInt(params.get("limit")))); } catch (Exception ignored) {}
        try { offset = Math.max(0, Integer.parseInt(params.get("offset"))); } catch (Exception ignored) {}

        String cacheKey = "mv:" + mode + ":" + area + ":" + q + ":" + limit + ":" + offset;
        String cached = JSON_CACHE.get(cacheKey);
        if (cached != null) {
            LuminaLocalServer.writeSimpleResponse(clientOut, 200, "application/json; charset=utf-8", cached.getBytes(StandardCharsets.UTF_8));
            return;
        }

        JSONArray list = new JSONArray();
        boolean hasMore = false;
        boolean validArea = AREA_PLAYLISTS.containsKey(area);
        String areaParam = validArea ? "&area=" + HttpClientHelper.urlEncode(area) : "";

        if ("search".equals(mode) && !q.isEmpty()) {
            String txt = HttpClientHelper.fetchText(
                    "https://music.163.com/api/search/get?s=" + HttpClientHelper.urlEncode(q) + "&type=1004&limit=" + limit + "&offset=" + offset,
                    neteaseHeaders(), 8000);
            JSONObject res = new JSONObject(txt).optJSONObject("result");
            if (res != null) {
                list = normalizeMvArray(res.optJSONArray("mvs"));
                hasMore = list.length() >= Math.min(limit, 20);
            }
        } else if ("exclusive".equals(mode)) {
            String txt = HttpClientHelper.fetchText(
                    "https://music.163.com/api/mv/exclusive/rcmd?limit=" + limit + "&offset=" + offset,
                    neteaseHeaders(), 8000);
            JSONObject obj = new JSONObject(txt);
            list = normalizeMvArray(obj.optJSONArray("data"));
            hasMore = obj.optBoolean("hasMore", list.length() >= limit);
        } else if ("toplist".equals(mode)) {
            String txt = HttpClientHelper.fetchText(
                    "https://music.163.com/api/mv/toplist?limit=" + limit + "&offset=" + offset + areaParam,
                    neteaseHeaders(), 8000);
            JSONObject obj = new JSONObject(txt);
            list = normalizeMvArray(obj.optJSONArray("data"));
            hasMore = obj.optBoolean("hasMore", offset + list.length() < 50 && list.length() > 0);
        } else if ("live".equals(mode)) {
            String lq = AREA_LIVE_QUERY.containsKey(area) ? AREA_LIVE_QUERY.get(area) : AREA_LIVE_QUERY.get("全部");
            String txt = HttpClientHelper.fetchText(
                    "https://music.163.com/api/search/get?s=" + HttpClientHelper.urlEncode(lq) + "&type=1004&limit=" + limit + "&offset=" + offset,
                    neteaseHeaders(), 8000);
            JSONObject res = new JSONObject(txt).optJSONObject("result");
            if (res != null) {
                list = normalizeMvArray(res.optJSONArray("mvs"));
                hasMore = list.length() >= Math.min(limit, 20);
            }
        } else {
            // all / default: 优先 mv/first 并融合歌单精选 mvid
            String txt = HttpClientHelper.fetchText(
                    "https://music.163.com/api/mv/first?limit=" + limit + areaParam,
                    neteaseHeaders(), 8000);
            JSONObject obj = new JSONObject(txt);
            list = normalizeMvArray(obj.optJSONArray("data"));
            if (validArea) {
                try {
                    String pTxt = HttpClientHelper.fetchText(
                            "https://music.163.com/api/playlist/detail?id=" + AREA_PLAYLISTS.get(area),
                            neteaseHeaders(), 7000);
                    JSONObject pRes = new JSONObject(pTxt).optJSONObject("result");
                    JSONArray tracks = pRes != null ? pRes.optJSONArray("tracks") : null;
                    if (tracks != null) {
                        Set<String> seen = new HashSet<>();
                        for (int i = 0; i < list.length(); i++) seen.add(list.getJSONObject(i).optString("id"));
                        for (int i = 0; i < tracks.length() && list.length() < 48; i++) {
                            JSONObject t = tracks.optJSONObject(i);
                            if (t == null) continue;
                            long mvid = t.optLong("mvid", 0);
                            if (mvid <= 0 || !seen.add(String.valueOf(mvid))) continue;
                            JSONObject item = new JSONObject();
                            item.put("id", String.valueOf(mvid));
                            item.put("name", t.optString("name", "").trim());
                            JSONArray arts = t.optJSONArray("artists");
                            item.put("artist", (arts != null && arts.length() > 0) ? arts.getJSONObject(0).optString("name", "未知歌手") : "未知歌手");
                            JSONObject al = t.optJSONObject("album");
                            item.put("coverUrl", al != null ? al.optString("picUrl", "") : "");
                            item.put("playCount", 0);
                            item.put("durationMs", t.optLong("duration", 0));
                            list.put(item);
                        }
                    }
                } catch (Exception ignored) {}
            }
            hasMore = obj.optBoolean("hasMore", list.length() >= limit);
        }

        JSONObject payload = new JSONObject();
        payload.put("list", list);
        payload.put("hasMore", hasMore);
        payload.put("offset", offset);
        String json = payload.toString();
        if (list.length() > 0) JSON_CACHE.put(cacheKey, json, 600_000L);
        LuminaLocalServer.writeSimpleResponse(clientOut, 200, "application/json; charset=utf-8", json.getBytes(StandardCharsets.UTF_8));
    }

    private static JSONArray normalizeMvArray(JSONArray raw) throws Exception {
        JSONArray list = new JSONArray();
        if (raw == null) return list;
        for (int i = 0; i < raw.length(); i++) {
            JSONObject r = raw.optJSONObject(i);
            if (r == null) continue;
            JSONObject item = normalizeMvRow(r);
            if (item != null) list.put(item);
        }
        return list;
    }

    private static JSONObject normalizeMvRow(JSONObject row) throws Exception {
        String id = String.valueOf(row.opt("id")).trim();
        String name = row.optString("name", "").trim();
        if (id.isEmpty() || "null".equals(id) || name.isEmpty()) return null;
        String artist = row.optString("artistName", "").trim();
        if (artist.isEmpty() && row.opt("artists") instanceof JSONArray) {
            JSONArray arts = row.getJSONArray("artists");
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < arts.length(); i++) {
                String n = arts.optJSONObject(i) != null ? arts.optJSONObject(i).optString("name", "").trim() : "";
                if (!n.isEmpty()) {
                    if (sb.length() > 0) sb.append(" / ");
                    sb.append(n);
                }
            }
            artist = sb.toString();
        }
        if (artist.isEmpty()) artist = "未知歌手";
        String cover = row.optString("cover", row.optString("imgurl16v9", row.optString("imgurl", ""))).trim();
        JSONObject item = new JSONObject();
        item.put("id", id);
        item.put("name", name);
        item.put("artist", artist);
        item.put("coverUrl", cover);
        item.put("playCount", row.optLong("playCount", 0));
        item.put("durationMs", row.optLong("duration", 0));
        String brief = row.optString("briefDesc", "").trim();
        if (!brief.isEmpty()) item.put("briefDesc", brief);
        return item;
    }

    private static JSONObject fetchMvDetail(String id) throws Exception {
        String cacheKey = "mv-d:" + id;
        String cached = JSON_CACHE.get(cacheKey);
        if (cached != null) return new JSONObject(cached);

        String txt = HttpClientHelper.fetchText(
                "https://music.163.com/api/mv/detail?id=" + HttpClientHelper.urlEncode(id) + "&type=mp4",
                neteaseHeaders(),
                8000);
        JSONObject d = new JSONObject(txt).optJSONObject("data");
        if (d == null) return null;
        JSONObject base = normalizeMvRow(d);
        if (base == null) return null;

        JSONObject brs = d.optJSONObject("brs");
        List<Integer> keys = new ArrayList<>();
        Map<Integer, String> urls = new HashMap<>();
        if (brs != null) {
            JSONArray names = brs.names();
            if (names != null) {
                for (int i = 0; i < names.length(); i++) {
                    String k = names.optString(i);
                    String u = brs.optString(k, "").trim();
                    if (HttpClientHelper.isValidHttpUrl(u)) {
                        try {
                            int num = Integer.parseInt(k);
                            keys.add(num);
                            urls.put(num, u);
                        } catch (Exception ignored) {}
                    }
                }
            }
        }
        Collections.sort(keys, Collections.reverseOrder());
        JSONArray qualities = new JSONArray();
        for (int br : keys) {
            String brStr = String.valueOf(br);
            JSONObject qObj = new JSONObject();
            qObj.put("br", brStr);
            qObj.put("label", BR_LABELS.containsKey(brStr) ? BR_LABELS.get(brStr) : (brStr + "P"));
            qObj.put("url", urls.get(br));
            qualities.put(qObj);
        }

        if (d.has("publishTime")) base.put("publishTime", d.optString("publishTime"));
        String desc = d.optString("desc", "").trim();
        if (!desc.isEmpty()) base.put("desc", desc);
        base.put("qualities", qualities);
        if (qualities.length() > 0) JSON_CACHE.put(cacheKey, base.toString(), 900_000L);
        return base;
    }

    private static void writeStreamHeaders(
            OutputStream out,
            int status,
            String contentType,
            long contentLength,
            String contentRange,
            String acceptRanges,
            String contentDisposition) throws IOException {
        StringBuilder sb = new StringBuilder();
        String reason = status == 206 ? "Partial Content" : "OK";
        sb.append("HTTP/1.1 ").append(status).append(' ').append(reason).append("\r\n");
        sb.append("Content-Type: ").append(contentType).append("\r\n");
        if (contentLength >= 0) sb.append("Content-Length: ").append(contentLength).append("\r\n");
        if (contentRange != null && !contentRange.isEmpty()) sb.append("Content-Range: ").append(contentRange).append("\r\n");
        if (acceptRanges != null && !acceptRanges.isEmpty()) sb.append("Accept-Ranges: ").append(acceptRanges).append("\r\n");
        if (contentDisposition != null && !contentDisposition.isEmpty()) sb.append("Content-Disposition: ").append(contentDisposition).append("\r\n");
        sb.append("Access-Control-Allow-Origin: *\r\n");
        sb.append("Cache-Control: public, max-age=1800\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.US_ASCII));
    }
}
