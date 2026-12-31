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
import java.util.Iterator;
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

    private static final String[] NETEASE_METING_NODES = {
            "https://api.injahow.cn/meting/",
            "https://api.i-meto.com/meting/api",
    };
    private static final String[] KUGOU_METING_NODES = {
            "https://api.qijieya.cn/meting/",
    };
    private static final String[] METING_NODES = NETEASE_METING_NODES;

    private static final Map<String, String> CHART_PLAYLISTS = new HashMap<>();
    private static final Map<String, String> AREA_PLAYLISTS = new HashMap<>();
    private static final Map<String, String> AREA_LIVE_QUERY = new HashMap<>();
    private static final Map<String, String> BR_LABELS = new HashMap<>();

    static {
        CHART_PLAYLISTS.put("hot", "3778678");
        CHART_PLAYLISTS.put("soar", "19723756");
        CHART_PLAYLISTS.put("new", "3779629");
        CHART_PLAYLISTS.put("douyin", "2250011882");
        CHART_PLAYLISTS.put("rap", "991319590");
        CHART_PLAYLISTS.put("elec", "1978921795");
        CHART_PLAYLISTS.put("dj", "1978921795");
        CHART_PLAYLISTS.put("guofeng", "5059642708");
        CHART_PLAYLISTS.put("classic", "3778678");
        CHART_PLAYLISTS.put("cantonese", "71385702");
        CHART_PLAYLISTS.put("west", "2809513713");
        CHART_PLAYLISTS.put("jp", "5059644681");
        CHART_PLAYLISTS.put("kr", "745956260");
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
    private static final HttpClientHelper.TtlCache<Integer> FEE_CACHE = new HttpClientHelper.TtlCache<>(512);

    private static boolean isKnownTrialAudioUrl(String url) {
        if (url == null) return false;
        String lower = url.toLowerCase(Locale.ROOT);
        return lower.contains("/jd-musicrep-ts/")
                || lower.contains("/rs02")
                || lower.contains("itunes.apple.com")
                || lower.contains("mzstatic.com");
    }

    private static Set<String> fetchNeteaseTrialIds(List<String> numericIds) {
        Set<String> trialIds = new HashSet<>();
        List<String> missing = new ArrayList<>();
        Set<String> seenMissing = new HashSet<>();
        for (String id : numericIds) {
            if (id == null || !id.matches("\\d+")) continue;
            Integer cachedFee = FEE_CACHE.get(id);
            if (cachedFee != null) {
                if (cachedFee == 1 || cachedFee == 4) trialIds.add(id);
            } else if (seenMissing.add(id)) {
                missing.add(id);
            }
        }
        for (int start = 0; start < missing.size(); start += 100) {
            List<String> chunk = missing.subList(start, Math.min(missing.size(), start + 100));
            StringBuilder idsJoined = new StringBuilder("[");
            for (int i = 0; i < chunk.size(); i++) {
                if (i > 0) idsJoined.append(',');
                idsJoined.append(chunk.get(i));
            }
            idsJoined.append(']');
            try {
                String txt = HttpClientHelper.fetchText(
                        "https://music.163.com/api/song/detail/?ids=" + idsJoined,
                        neteaseHeaders(),
                        4500);
                JSONArray songs = new JSONObject(txt).optJSONArray("songs");
                if (songs != null) {
                    for (int i = 0; i < songs.length(); i++) {
                        JSONObject s = songs.optJSONObject(i);
                        if (s == null || !s.has("id")) continue;
                        String sid = String.valueOf(s.opt("id"));
                        int fee = s.optInt("fee", 0);
                        FEE_CACHE.put(sid, fee, 7_200_000L);
                        if (fee == 1 || fee == 4) trialIds.add(sid);
                    }
                }
            } catch (Exception ignored) {}
        }
        return trialIds;
    }

    private static String cleanBilibiliTitle(String raw) {
        if (raw == null) return "";
        return raw.replaceAll("<[^>]+>", "")
                .replace("&amp;", "&")
                .replace("&lt;", "<")
                .replace("&gt;", ">")
                .replace("&quot;", "\"")
                .replace("&#39;", "'")
                .replace("&apos;", "'")
                .replaceAll("\\s+", " ")
                .trim();
    }

    private static String upgradeHttps(String url) {
        if (url == null) return "";
        String trimmed = url.trim();
        if (trimmed.isEmpty()) return "";
        if (trimmed.startsWith("//")) return "https:" + trimmed;
        return trimmed.replaceFirst("(?i)^http://", "https://");
    }

    private static boolean isBilibiliHost(String rawUrl) {
        if (rawUrl == null || rawUrl.isEmpty()) return false;
        try {
            String host = new URL(rawUrl).getHost().toLowerCase(Locale.ROOT);
            return host.endsWith("bilivideo.com")
                    || host.endsWith("bilivideo.cn")
                    || host.endsWith("bilibili.com")
                    || host.endsWith("bilibili.cn")
                    || host.endsWith("hdslb.com");
        } catch (Exception e) {
            return false;
        }
    }

    private static JSONArray fetchBilibiliChart() {
        JSONArray out = new JSONArray();
        try {
            String txt = HttpClientHelper.fetchText(
                    "https://api.bilibili.com/x/web-interface/ranking/v2?rid=3&type=all",
                    HttpClientHelper.headersOf("Referer", "https://www.bilibili.com/", "Accept", "application/json"),
                    8000);
            JSONObject obj = new JSONObject(txt);
            if (obj.optInt("code", -1) != 0) return out;
            JSONObject data = obj.optJSONObject("data");
            JSONArray list = data != null ? data.optJSONArray("list") : null;
            if (list == null) return out;
            for (int i = 0; i < list.length() && out.length() < 50; i++) {
                JSONObject item = list.optJSONObject(i);
                if (item == null) continue;
                String bvid = item.optString("bvid", "").trim();
                String title = cleanBilibiliTitle(item.optString("title", ""));
                if (bvid.isEmpty() || title.isEmpty()) continue;
                long cid = item.optLong("cid", 0);
                JSONObject owner = item.optJSONObject("owner");
                JSONObject t = new JSONObject();
                t.put("id", cid > 0 ? bvid + ":" + cid : bvid);
                t.put("name", title);
                t.put("artist", owner != null ? owner.optString("name", "B站音乐人").trim() : "B站音乐人");
                t.put("album", item.optString("tname", "B站音乐区").trim());
                t.put("source", "bilibili");
                String pic = upgradeHttps(item.optString("pic", ""));
                if (!pic.isEmpty()) t.put("coverUrl", pic);
                out.put(t);
            }
        } catch (Exception ignored) {}
        return out;
    }

    private static JSONArray fetchAudiusTrending(String genre) {
        JSONArray out = new JSONArray();
        try {
            String url = "https://api.audius.co/v1/tracks/trending?app_name=LuminaTV&limit=45";
            if (genre != null && !genre.isEmpty() && !"全部".equals(genre) && !"All".equals(genre)) {
                url += "&genre=" + HttpClientHelper.urlEncode(genre);
            }
            String txt = HttpClientHelper.fetchText(url, HttpClientHelper.headersOf("Accept", "application/json"), 8000);
            JSONArray data = new JSONObject(txt).optJSONArray("data");
            if (data == null) return out;
            for (int i = 0; i < data.length(); i++) {
                JSONObject item = data.optJSONObject(i);
                if (item == null) continue;
                String id = item.optString("id", "").trim();
                String title = item.optString("title", "").trim();
                if (id.isEmpty() || title.isEmpty()) continue;
                JSONObject user = item.optJSONObject("user");
                JSONObject art = item.optJSONObject("artwork");
                String cov = "";
                if (art != null) {
                    cov = upgradeHttps(art.optString("480x480", art.optString("1000x1000", art.optString("150x150", ""))));
                }
                JSONObject t = new JSONObject();
                t.put("id", id);
                t.put("name", title);
                t.put("artist", user != null ? user.optString("name", "Audius Artist").trim() : "Audius Artist");
                t.put("album", item.optString("genre", "Audius 开放音乐").trim());
                t.put("source", "audius");
                if (!cov.isEmpty()) t.put("coverUrl", cov);
                out.put(t);
            }
        } catch (Exception ignored) {}
        return out;
    }

    private static JSONArray searchBilibiliMusic(String q) {
        JSONArray out = new JSONArray();
        try {
            String txt = HttpClientHelper.fetchText(
                    "https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword="
                            + HttpClientHelper.urlEncode(q) + "&tids=3&page=1",
                    HttpClientHelper.headersOf(
                            "Referer", "https://search.bilibili.com/",
                            "Cookie", "buvid3=luminatv-12345678-music-search-infoc;",
                            "Accept", "application/json"),
                    7000);
            JSONObject obj = new JSONObject(txt);
            if (obj.optInt("code", -1) != 0) return out;
            JSONObject data = obj.optJSONObject("data");
            JSONArray res = data != null ? data.optJSONArray("result") : null;
            if (res == null) return out;
            for (int i = 0; i < res.length() && out.length() < 16; i++) {
                JSONObject item = res.optJSONObject(i);
                if (item == null) continue;
                String bvid = item.optString("bvid", "").trim();
                String title = cleanBilibiliTitle(item.optString("title", ""));
                if (bvid.isEmpty() || title.isEmpty()) continue;
                JSONObject t = new JSONObject();
                t.put("id", bvid);
                t.put("name", title);
                t.put("artist", item.optString("author", "B站UP主").trim());
                t.put("album", item.optString("typename", "B站音乐").trim());
                t.put("source", "bilibili");
                String pic = upgradeHttps(item.optString("pic", ""));
                if (!pic.isEmpty()) t.put("coverUrl", pic);
                out.put(t);
            }
        } catch (Exception ignored) {}
        return out;
    }

    private static JSONArray searchAudiusMusic(String q) {
        JSONArray out = new JSONArray();
        try {
            String txt = HttpClientHelper.fetchText(
                    "https://api.audius.co/v1/tracks/search?query="
                            + HttpClientHelper.urlEncode(q) + "&app_name=LuminaTV&limit=15",
                    HttpClientHelper.headersOf("Accept", "application/json"),
                    6500);
            JSONArray data = new JSONObject(txt).optJSONArray("data");
            if (data == null) return out;
            for (int i = 0; i < data.length(); i++) {
                JSONObject item = data.optJSONObject(i);
                if (item == null) continue;
                String id = item.optString("id", "").trim();
                String title = item.optString("title", "").trim();
                if (id.isEmpty() || title.isEmpty()) continue;
                JSONObject user = item.optJSONObject("user");
                JSONObject art = item.optJSONObject("artwork");
                String cov = "";
                if (art != null) {
                    cov = upgradeHttps(art.optString("480x480", art.optString("1000x1000", art.optString("150x150", ""))));
                }
                JSONObject t = new JSONObject();
                t.put("id", id);
                t.put("name", title);
                t.put("artist", user != null ? user.optString("name", "Audius Artist").trim() : "Audius Artist");
                t.put("album", item.optString("genre", "Audius").trim());
                t.put("source", "audius");
                if (!cov.isEmpty()) t.put("coverUrl", cov);
                out.put(t);
            }
        } catch (Exception ignored) {}
        return out;
    }

    private static JSONArray filterOutTrialTracks(JSONArray list, int maxCount, boolean keepVipForLx) {
        List<String> ids = new ArrayList<>();
        for (int i = 0; i < list.length(); i++) {
            JSONObject t = list.optJSONObject(i);
            if (t == null) continue;
            if ("netease".equals(t.optString("source")) && t.optString("id").matches("\\d+")) {
                ids.add(t.optString("id"));
            }
        }
        Set<String> trials = fetchNeteaseTrialIds(ids);
        JSONArray out = new JSONArray();
        for (int i = 0; i < list.length() && out.length() < maxCount; i++) {
            JSONObject t = list.optJSONObject(i);
            if (t == null) continue;
            if (!keepVipForLx && isKnownTrialAudioUrl(t.optString("playUrl", ""))) continue;
            boolean isTrial = "netease".equals(t.optString("source")) && trials.contains(t.optString("id"));
            if (!keepVipForLx && isTrial) continue;
            if (keepVipForLx && isTrial) {
                try { t.put("isVip", true); } catch (Exception ignored) {}
            }
            out.put(t);
        }
        return out;
    }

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

    private static JSONArray fetchKugouRank(String rankId) {
        JSONArray out = new JSONArray();
        try {
            // 与 PC 端完全一致：mobilecdn.kugou.com 仅 HTTP 证书有效（HTTPS 会触发 TLS 握手失败导致误回退旧网易云榜）
            String api = "http://mobilecdn.kugou.com/api/v3/rank/song?rankid="
                    + rankId + "&page=1&pagesize=50&plat=0&version=9108";
            String txt = HttpClientHelper.fetchText(
                    api,
                    HttpClientHelper.headersOf(
                            "User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"),
                    7500);
            JSONObject data = new JSONObject(txt).optJSONObject("data");
            JSONArray info = data != null ? data.optJSONArray("info") : null;
            if (info == null) return out;
            int cap = Math.min(50, info.length());
            for (int i = 0; i < cap; i++) {
                JSONObject s = info.optJSONObject(i);
                if (s == null) continue;
                String filename = s.optString("filename", "").trim();
                String songname = s.optString("songname", "").trim();
                String hash = s.optString("hash", "").trim();
                if (filename.isEmpty() && songname.isEmpty()) continue;
                String raw = !filename.isEmpty() ? filename : songname;
                String artist = "未知歌手";
                String name = raw;
                int sep = raw.indexOf(" - ");
                if (sep > 0) {
                    artist = raw.substring(0, sep).trim();
                    name = !songname.isEmpty() ? songname : raw.substring(sep + 3).trim();
                } else if (!songname.isEmpty()) {
                    name = songname;
                }
                String cover = s.optString("album_sizable_cover", "");
                if (cover.isEmpty()) {
                    JSONObject tp = s.optJSONObject("trans_param");
                    if (tp != null) cover = tp.optString("union_cover", "");
                }
                if (!cover.isEmpty()) {
                    cover = upgradeHttps(cover.replace("{size}", "400"));
                }
                JSONObject t = new JSONObject();
                t.put("id", !hash.isEmpty() ? hash : ("kugou_dy_" + rankId + "_" + i));
                t.put("name", name);
                t.put("artist", artist);
                t.put("album", s.optString("remark", "酷狗抖音热歌榜").trim());
                t.put("source", "kugou");
                if (!cover.isEmpty()) t.put("coverUrl", cover);
                out.put(t);
            }
        } catch (Exception ignored) {}
        return out;
    }

    public static String handleChart(Map<String, String> params) throws Exception {
        String type = params.containsKey("type") ? params.get("type").trim() : "hot";
        String genre = params.containsKey("genre") ? params.get("genre").trim() : "";
        boolean hasLx = "1".equals(params.get("hasLx"));
        if ("radio".equals(type)) {
            return new JSONObject().put("list", curatedRadioArray()).toString();
        }
        if ("douyin".equals(type)) {
            String cacheKey = "mc:douyin:kg24971";
            String cached = JSON_CACHE.get(cacheKey);
            if (cached != null) return cached;
            JSONArray list = fetchKugouRank("24971");
            if (list.length() == 0) list = fetchKugouRank("52144");
            if (list.length() > 0) {
                String json = new JSONObject().put("list", list).toString();
                JSON_CACHE.put(cacheKey, json, 900_000L);
                return json;
            }
        }
        if ("bilibili".equals(type)) {
            String cacheKey = "mc:bilibili";
            String cached = JSON_CACHE.get(cacheKey);
            if (cached != null) return cached;
            JSONArray list = fetchBilibiliChart();
            String json = new JSONObject().put("list", list).toString();
            if (list.length() > 0) JSON_CACHE.put(cacheKey, json, 600_000L);
            return json;
        }
        if ("audius".equals(type)) {
            String cacheKey = "mc:audius:" + genre;
            String cached = JSON_CACHE.get(cacheKey);
            if (cached != null) return cached;
            JSONArray list = fetchAudiusTrending(genre);
            String json = new JSONObject().put("list", list).toString();
            if (list.length() > 0) JSON_CACHE.put(cacheKey, json, 600_000L);
            return json;
        }
        String cacheKey = "mc:" + type + ":" + (hasLx ? "lx" : "std");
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
                int cap = Math.min(100, raw.length());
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
                JSONArray filtered = filterOutTrialTracks(list, 40, hasLx);
                if (filtered.length() > 0) {
                    String json = new JSONObject().put("list", filtered).toString();
                    JSON_CACHE.put(cacheKey, json, 600_000L);
                    return json;
                }
            } catch (Exception ignored) {}
        }
        return new JSONObject().put("list", curatedRadioArray()).toString();
    }

    private static JSONArray searchTencentVkeys(String q) {
        JSONArray out = new JSONArray();
        try {
            String txt = HttpClientHelper.fetchText(
                    "https://api.vkeys.cn/v2/music/tencent?word=" + HttpClientHelper.urlEncode(q) + "&num=20",
                    HttpClientHelper.headersOf("Accept", "application/json"),
                    6500);
            JSONObject obj = new JSONObject(txt);
            if (obj.optInt("code", 0) != 200) return out;
            JSONArray data = obj.optJSONArray("data");
            if (data == null) return out;
            for (int i = 0; i < data.length(); i++) {
                JSONObject r = data.optJSONObject(i);
                if (r == null) continue;
                String name = r.optString("song", "").trim();
                String mid = r.optString("mid", "").trim();
                if (mid.isEmpty()) mid = String.valueOf(r.opt("id"));
                if (name.isEmpty() || mid.isEmpty() || "null".equals(mid)) continue;
                JSONObject t = new JSONObject();
                t.put("id", mid);
                t.put("name", name);
                t.put("artist", r.optString("singer", "未知歌手").trim());
                t.put("album", r.optString("album", "").trim());
                t.put("source", "tencent");
                t.put("lyricId", mid);
                String cov = r.optString("cover", "").replaceFirst("^http://", "https://");
                if (!cov.isEmpty()) t.put("coverUrl", cov);
                out.put(t);
            }
        } catch (Exception ignored) {}
        return out;
    }

    private static JSONObject resolveTencentVkeysUrl(String idOrMid, String title, String artist, String br) {
        boolean isMid = idOrMid != null && idOrMid.matches("[0-9A-Za-z]{10,20}") && !idOrMid.matches("\\d+");
        String word = ((title != null ? title : "") + " " + (artist != null ? artist : "")).trim();
        if (!isMid && word.isEmpty()) return null;
        int[] quals = "999".equals(br) ? new int[]{10, 8, 4} : ("320".equals(br) ? new int[]{8, 4} : new int[]{4});
        List<String> queries = new ArrayList<>();
        if (isMid) {
            for (int qVal : quals) {
                queries.add("https://api.vkeys.cn/v2/music/tencent?mid=" + HttpClientHelper.urlEncode(idOrMid) + "&quality=" + qVal);
            }
        }
        if (!word.isEmpty()) {
            for (int qVal : quals) {
                queries.add("https://api.vkeys.cn/v2/music/tencent?word=" + HttpClientHelper.urlEncode(word) + "&choose=1&quality=" + qVal);
            }
        }
        for (String apiUrl : queries) {
            try {
                String txt = HttpClientHelper.fetchText(apiUrl, HttpClientHelper.headersOf("Accept", "application/json"), 5500);
                JSONObject obj = new JSONObject(txt);
                if (obj.optInt("code", 0) != 200) continue;
                JSONObject data = obj.optJSONObject("data");
                if (data == null) continue;
                String u = data.optString("url", "").trim();
                String qLabel = data.optString("quality", "").trim();
                if (HttpClientHelper.isValidHttpUrl(u) && !isKnownTrialAudioUrl(u) && !"音乐试听".equals(qLabel)) {
                    JSONObject res = new JSONObject();
                    res.put("url", u);
                    res.put("mid", data.optString("mid", isMid ? idOrMid : ""));
                    res.put("quality", !qLabel.isEmpty() ? qLabel : "HQ");
                    String cov = data.optString("cover", "").replaceFirst("^http://", "https://");
                    if (!cov.isEmpty()) res.put("coverUrl", cov);
                    return res;
                }
            } catch (Exception ignored) {}
        }
        return null;
    }

    public static String handleSearch(Map<String, String> params) throws Exception {
        String q = params.containsKey("q") ? params.get("q").trim() : "";
        if (q.isEmpty()) return "{\"list\":[]}";
        if (q.length() > 80) q = q.substring(0, 80);
        String source = params.containsKey("source") ? params.get("source").trim() : "all";
        String customApi = params.containsKey("api") ? params.get("api").trim() : "";
        boolean hasLx = "1".equals(params.get("hasLx"));

        String cacheKey = "ms:" + source + ":" + customApi + ":" + (hasLx ? "lx:" : "") + q;
        String cached = JSON_CACHE.get(cacheKey);
        if (cached != null) return cached;

        List<String> platforms = "all".equals(source)
                ? Arrays.asList("netease", "bilibili", "audius")
                : Collections.singletonList(source);

        List<JSONArray> buckets = new ArrayList<>();
        for (String srv : platforms) {
            if ("radio".equals(srv)) continue;
            if ("bilibili".equals(srv)) {
                buckets.add(searchBilibiliMusic(q));
                continue;
            }
            if ("audius".equals(srv)) {
                buckets.add(searchAudiusMusic(q));
                continue;
            }
            if (!"netease".equals(srv)) continue;
            JSONArray bucket = new JSONArray();
            boolean handledCustom = false;
            if (HttpClientHelper.isValidHttpUrl(customApi)) {
                try {
                    String sep = customApi.contains("?") ? "&" : "?";
                    String txt = HttpClientHelper.fetchText(
                            customApi + sep + "server=" + HttpClientHelper.urlEncode(srv) + "&type=search&id=" + HttpClientHelper.urlEncode(q),
                            HttpClientHelper.headersOf("Accept", "application/json"),
                            8000);
                    JSONArray raw = new JSONArray(txt);
                    for (int i = 0; i < raw.length(); i++) {
                        JSONObject r = raw.optJSONObject(i);
                        if (r == null) continue;
                        String name = r.optString("title", r.optString("name", "")).trim();
                        String playUrl = r.optString("url", "").trim();
                        if (name.isEmpty() || playUrl.isEmpty() || playUrl.contains("id=undefined")) continue;
                        JSONObject t = new JSONObject();
                        t.put("id", extractQueryId(playUrl, srv + "_" + i + "_" + name));
                        t.put("name", name);
                        t.put("artist", r.optString("author", r.optString("artist", "未知歌手")).trim());
                        t.put("album", "");
                        t.put("source", srv);
                        if (r.has("pic")) t.put("coverUrl", r.optString("pic"));
                        t.put("playUrl", playUrl);
                        if (r.has("lrc")) t.put("lrcUrl", r.optString("lrc"));
                        bucket.put(t);
                    }
                    if (bucket.length() > 0) handledCustom = true;
                } catch (Exception ignored) {}
            }
            if (!handledCustom) {
                for (String node : NETEASE_METING_NODES) {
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
                            if (name.isEmpty() || playUrl.isEmpty() || playUrl.contains("id=undefined")) continue;
                            JSONObject t = new JSONObject();
                            t.put("id", extractQueryId(playUrl, srv + "_" + i + "_" + name));
                            t.put("name", name);
                            t.put("artist", r.optString("author", r.optString("artist", "未知歌手")).trim());
                            t.put("album", "");
                            t.put("source", srv);
                            String pic = r.optString("pic", "");
                            if (!pic.isEmpty()) t.put("coverUrl", pic);
                            t.put("playUrl", playUrl);
                            String lrc = r.optString("lrc", "");
                            if (!lrc.isEmpty()) t.put("lrcUrl", lrc);
                            bucket.put(t);
                        }
                        if (bucket.length() > 0) break;
                    } catch (Exception ignored) {}
                }
            }
            buckets.add(bucket);
        }

        JSONArray merged = new JSONArray();
        Set<String> seen = new HashSet<>();
        int maxBucket = 0;
        for (JSONArray b : buckets) if (b.length() > maxBucket) maxBucket = b.length();
        for (int i = 0; i < maxBucket; i++) {
            for (JSONArray b : buckets) {
                JSONObject t = b.optJSONObject(i);
                if (t == null) continue;
                String dk = (t.optString("name") + "|" + t.optString("artist") + "|" + t.optString("source")).toLowerCase(Locale.ROOT);
                if (seen.add(dk)) merged.put(t);
            }
        }

        JSONArray filtered = filterOutTrialTracks(merged, 60, hasLx);
        String out = new JSONObject().put("list", filtered).toString();
        if (filtered.length() > 0) JSON_CACHE.put(cacheKey, out, 300_000L);
        return out;
    }

    private static JSONObject resolveBilibiliAudio(String rawId, String br) {
        if (rawId == null || rawId.isEmpty()) return null;
        String[] parts = rawId.split(":", 2);
        String bvid = parts[0].trim();
        String cid = parts.length > 1 ? parts[1].trim() : "";
        if (bvid.isEmpty()) return null;

        String cover = "";
        if (cid.isEmpty()) {
            try {
                String vTxt = HttpClientHelper.fetchText(
                        "https://api.bilibili.com/x/web-interface/view?bvid=" + HttpClientHelper.urlEncode(bvid),
                        HttpClientHelper.headersOf("Referer", "https://www.bilibili.com/", "Accept", "application/json"),
                        5500);
                JSONObject vObj = new JSONObject(vTxt);
                JSONObject vData = vObj.optInt("code", -1) == 0 ? vObj.optJSONObject("data") : null;
                if (vData != null && vData.has("cid")) {
                    cid = String.valueOf(vData.optLong("cid", 0));
                    cover = upgradeHttps(vData.optString("pic", ""));
                }
            } catch (Exception ignored) {}
        }
        if (cid.isEmpty() || "0".equals(cid)) return null;

        try {
            String pTxt = HttpClientHelper.fetchText(
                    "https://api.bilibili.com/x/player/playurl?bvid=" + HttpClientHelper.urlEncode(bvid)
                            + "&cid=" + HttpClientHelper.urlEncode(cid) + "&fnval=16",
                    HttpClientHelper.headersOf("Referer", "https://www.bilibili.com/", "Accept", "application/json"),
                    6500);
            JSONObject dash = new JSONObject(pTxt).optJSONObject("data");
            JSONObject dashObj = dash != null ? dash.optJSONObject("dash") : null;
            JSONArray audios = dashObj != null ? dashObj.optJSONArray("audio") : null;
            if (audios == null || audios.length() == 0) return null;

            List<JSONObject> sorted = new ArrayList<>();
            for (int i = 0; i < audios.length(); i++) {
                JSONObject a = audios.optJSONObject(i);
                if (a == null) continue;
                String baseUrl = a.optString("baseUrl", a.optString("base_url", "")).trim();
                if (HttpClientHelper.isValidHttpUrl(baseUrl)) sorted.add(a);
            }
            if (sorted.isEmpty()) return null;
            Collections.sort(sorted, new Comparator<JSONObject>() {
                @Override
                public int compare(JSONObject a, JSONObject b) {
                    return Long.compare(a.optLong("bandwidth", 0), b.optLong("bandwidth", 0));
                }
            });

            JSONObject picked = sorted.get(sorted.size() - 1);
            if ("128".equals(br)) {
                for (JSONObject a : sorted) {
                    if (a.optLong("bandwidth", 0) > 80_000) {
                        picked = a;
                        break;
                    }
                }
            }
            JSONArray urls = new JSONArray();
            urls.put(picked.optString("baseUrl", picked.optString("base_url", "")).trim());
            JSONArray bk = picked.optJSONArray("backupUrl");
            if (bk == null) bk = picked.optJSONArray("backup_url");
            if (bk != null) {
                for (int i = 0; i < bk.length(); i++) {
                    String bu = bk.optString(i, "").trim();
                    if (HttpClientHelper.isValidHttpUrl(bu)) urls.put(bu);
                }
            }
            JSONObject res = new JSONObject();
            res.put("urls", urls);
            res.put("quality", "128".equals(br) ? "B站 128K AAC" : "B站 Hi-Res AAC");
            if (!cover.isEmpty()) res.put("coverUrl", cover);
            return res;
        } catch (Exception ignored) {
            return null;
        }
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
        boolean isLxResolved = "1".equals(params.get("lxResolved"));
        boolean allowShortTrack = "bilibili".equals(source) || "audius".equals(source) || "radio".equals(source) || isLxResolved;

        String brParam = params.containsKey("br") ? params.get("br").trim() : "320";
        List<String> candidates = new ArrayList<>();
        String matchedLrcUrl = lrcUrlParam;
        String resolvedTencentMid = "tencent".equals(source) && !id.matches("\\d+") ? id : "";
        String resolvedCover = "";
        String resolvedQuality = "HQ";
        boolean isPreviewOnly = isKnownTrialAudioUrl(playUrlParam);
        boolean neteaseBlockedTrial = false;

        if (isLxResolved && HttpClientHelper.isValidHttpUrl(playUrlParam) && !isPreviewOnly) {
            candidates.add(playUrlParam);
            resolvedQuality = "999".equals(brParam) ? "洛雪无损" : ("320".equals(brParam) ? "洛雪 320K" : "洛雪 128K");
        }

        if (!isLxResolved && "netease".equals(source) && id.matches("\\d+") && !isPreviewOnly) {
            Set<String> tIds = fetchNeteaseTrialIds(Collections.singletonList(id));
            if (tIds.contains(id)) neteaseBlockedTrial = true;
        }

        boolean freshDirectStream = false;
        if ("bilibili".equals(source) && !HttpClientHelper.isValidHttpUrl(playUrlParam)) {
            JSONObject bili = resolveBilibiliAudio(id, brParam);
            if (bili != null) {
                JSONArray uArr = bili.optJSONArray("urls");
                if (uArr != null) {
                    for (int i = 0; i < uArr.length(); i++) {
                        String u = uArr.optString(i, "");
                        if (!u.isEmpty()) candidates.add(u);
                    }
                }
                resolvedQuality = bili.optString("quality", "B站 Hi-Res AAC");
                if (!bili.optString("coverUrl").isEmpty()) resolvedCover = bili.optString("coverUrl");
                freshDirectStream = !candidates.isEmpty();
            }
        } else if ("audius".equals(source) && !HttpClientHelper.isValidHttpUrl(playUrlParam) && !id.isEmpty()) {
            candidates.add("https://api.audius.co/v1/tracks/" + HttpClientHelper.urlEncode(id) + "/stream?app_name=LuminaTV");
            resolvedQuality = "Audius MP3";
            freshDirectStream = true;
        }

        if (!isLxResolved && (isPreviewOnly || neteaseBlockedTrial) && !titleParam.isEmpty() && isPreviewOnly) {
            try {
                String q = (titleParam + " " + artistParam).trim();
                String txt = HttpClientHelper.fetchText(
                        "https://api.injahow.cn/meting/?server=netease&type=search&id=" + HttpClientHelper.urlEncode(q),
                        HttpClientHelper.headersOf("Accept", "application/json"),
                        5000);
                JSONArray rows = new JSONArray(txt);
                List<String> rowIds = new ArrayList<>();
                for (int i = 0; i < rows.length(); i++) {
                    JSONObject r = rows.optJSONObject(i);
                    if (r == null) continue;
                    String rid = extractQueryId(r.optString("url", ""), "");
                    if (rid.matches("\\d+")) rowIds.add(rid);
                }
                Set<String> trialRowIds = fetchNeteaseTrialIds(rowIds);
                for (int i = 0; i < rows.length(); i++) {
                    JSONObject r = rows.optJSONObject(i);
                    if (r == null) continue;
                    String u = r.optString("url", "").trim();
                    String rid = extractQueryId(u, "");
                    if (!u.isEmpty() && !isKnownTrialAudioUrl(u) && !trialRowIds.contains(rid)) {
                        candidates.add(u);
                        String l = r.optString("lrc", "").trim();
                        if (!l.isEmpty() && matchedLrcUrl.isEmpty()) matchedLrcUrl = l;
                        break;
                    }
                }
            } catch (Exception ignored) {}
        }

        if (HttpClientHelper.isValidHttpUrl(playUrlParam) && !isPreviewOnly && !neteaseBlockedTrial && !isLxResolved) candidates.add(playUrlParam);
        if (!id.isEmpty() && !isPreviewOnly && !neteaseBlockedTrial && "netease".equals(source)) {
            for (String node : NETEASE_METING_NODES) {
                String sep = node.contains("?") ? "&" : "?";
                candidates.add(node + sep + "server=" + HttpClientHelper.urlEncode(source) + "&type=url&id=" + HttpClientHelper.urlEncode(id));
            }
        }

        if (candidates.isEmpty()) {
            LuminaLocalServer.writeSimpleResponse(clientOut, (neteaseBlockedTrial || isPreviewOnly) ? 404 : 400,
                    "application/json; charset=utf-8",
                    (neteaseBlockedTrial || isPreviewOnly
                            ? "{\"error\":\"该曲目仅含 30 秒试听片段，已自动剔除\"}"
                            : "{\"error\":\"缺少音频地址或歌曲 ID\"}").getBytes(StandardCharsets.UTF_8));
            return;
        }

        if (isStream || isDownload) {
            for (String target : candidates) {
                if (isKnownTrialAudioUrl(target)) continue;
                Map<String, String> fwd = new HashMap<>();
                fwd.put("Accept", "*/*");
                if (rangeHeader != null && !rangeHeader.trim().isEmpty()) fwd.put("Range", rangeHeader.trim());
                if (isBilibiliHost(target)) {
                    fwd.put("Referer", "https://www.bilibili.com/");
                    fwd.put("Origin", "https://www.bilibili.com");
                }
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
                    boolean tooSmallFullTrack = !allowShortTrack
                            && (rangeHeader == null || rangeHeader.isEmpty())
                            && res.contentLength > 0 && res.contentLength < 650_000L;
                    if (res.status >= 400 || ct.contains("text/html") || ct.contains("application/json")
                            || isKnownTrialAudioUrl(res.finalUrl) || tooSmallFullTrack) {
                        if (res.stream != null) try { res.stream.close(); } catch (Exception ignored) {}
                        if (res.streamConn != null) try { res.streamConn.disconnect(); } catch (Exception ignored) {}
                        continue;
                    }
                    if ("bilibili".equals(source) || isBilibiliHost(target) || isBilibiliHost(res.finalUrl)) {
                        if (ct.contains("video/mp4") || ct.contains("octet-stream")) ct = "audio/mp4";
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

        // 元数据模式：Audius/B站新鲜直链免重复 HEAD 探活；其他曲目剔除 30s 试听片段后解析同步歌词
        String okCandidate = "";
        if (freshDirectStream && !candidates.isEmpty()) {
            okCandidate = candidates.get(0);
        } else {
            for (String c : candidates) {
                if (isKnownTrialAudioUrl(c)) continue;
                Map<String, String> headHeaders = isBilibiliHost(c)
                        ? HttpClientHelper.headersOf("Referer", "https://www.bilibili.com/", "Origin", "https://www.bilibili.com")
                        : null;
                try {
                    HttpClientHelper.HttpResult head = HttpClientHelper.openRequest("HEAD", c, headHeaders, 5000, 6000, false, 0);
                    if (head.stream != null) try { head.stream.close(); } catch (Exception ignored) {}
                    if (head.streamConn != null) try { head.streamConn.disconnect(); } catch (Exception ignored) {}
                    String ct = head.contentType != null ? head.contentType : "";
                    boolean tooSmall = !allowShortTrack && head.contentLength > 0 && head.contentLength < 650_000L;
                    if (head.status >= 200 && head.status < 400 && !ct.contains("text/html") && !ct.contains("application/json")
                            && !isKnownTrialAudioUrl(head.finalUrl) && !tooSmall) {
                        okCandidate = c;
                        break;
                    }
                    if (head.status == 405) {
                        okCandidate = c;
                        break;
                    }
                } catch (Exception ignored) {}
            }
        }
        if (okCandidate.isEmpty()) {
            LuminaLocalServer.writeSimpleResponse(clientOut, 404, "application/json; charset=utf-8",
                    "{\"error\":\"该曲目仅含 30 秒试听片段或暂无可用完整音源\"}".getBytes(StandardCharsets.UTF_8));
            return;
        }

        JSONArray lyrics = ("audius".equals(source) || "radio".equals(source))
                ? new JSONArray()
                : resolveLrcLines(id, source, matchedLrcUrl, titleParam, artistParam, isPreviewOnly, resolvedTencentMid);
        String streamUrl = "/api/music/url?id=" + HttpClientHelper.urlEncode(id)
                + "&source=" + HttpClientHelper.urlEncode(source)
                + "&stream=1&playUrl=" + HttpClientHelper.urlEncode(okCandidate)
                + (isLxResolved ? "&lxResolved=1" : "");
        JSONObject out = new JSONObject();
        out.put("url", streamUrl);
        out.put("br", resolvedQuality);
        if (!resolvedCover.isEmpty()) out.put("coverUrl", resolvedCover);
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
            boolean isPreviewOnly,
            String resolvedTencentMid) {
        if (!resolvedTencentMid.isEmpty()) {
            try {
                String txt = HttpClientHelper.fetchText(
                        "https://api.vkeys.cn/v2/music/tencent/lyric?mid=" + HttpClientHelper.urlEncode(resolvedTencentMid),
                        HttpClientHelper.headersOf("Accept", "application/json"),
                        4500);
                JSONObject dataObj = new JSONObject(txt).optJSONObject("data");
                if (dataObj != null) {
                    JSONArray parsed = parseLrcToJson(dataObj.optString("lrc", ""));
                    if (parsed.length() > 0) return parsed;
                }
            } catch (Exception ignored) {}
        }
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
        if (!id.isEmpty() && !isPreviewOnly && !"tencent".equals(source)
                && !"bilibili".equals(source) && !"audius".equals(source) && !"radio".equals(source)) {
            String[] nodes = "kugou".equals(source) ? KUGOU_METING_NODES : NETEASE_METING_NODES;
            for (String node : nodes) {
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
                try {
                    probe.setInstanceFollowRedirects(false);
                    probe.setConnectTimeout(4500);
                    probe.setReadTimeout(4500);
                    probe.setRequestProperty("User-Agent", HttpClientHelper.DEFAULT_UA);
                    String loc = probe.getHeaderField("Location");
                    if (HttpClientHelper.isValidHttpUrl(loc)) {
                        target = upgradeCoverUrl(loc);
                    }
                } finally {
                    probe.disconnect();
                }
            }
            Map<String, String> imgHeaders = isBilibiliHost(target)
                    ? HttpClientHelper.headersOf("Accept", "image/*,*/*;q=0.8", "Referer", "https://www.bilibili.com/")
                    : HttpClientHelper.headersOf("Accept", "image/*,*/*;q=0.8");
            HttpClientHelper.HttpResult res = HttpClientHelper.openRequest(
                    "GET",
                    target,
                    imgHeaders,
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

        JSONArray rawTopTracks = new JSONArray();
        try {
            String txt = HttpClientHelper.fetchText(
                    "https://api.i-meto.com/meting/api?server=netease&type=search&id=" + HttpClientHelper.urlEncode(name),
                    HttpClientHelper.headersOf("Accept", "application/json"),
                    7000);
            JSONArray raw = new JSONArray(txt);
            for (int i = 0; i < Math.min(40, raw.length()); i++) {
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
                rawTopTracks.put(t);
            }
        } catch (Exception ignored) {}
        JSONArray topTracks = filterOutTrialTracks(rawTopTracks, 20, false);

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

    public static void handleLxProxy(
            String method,
            Map<String, String> query,
            byte[] bodyBytes,
            OutputStream clientOut) throws Exception {
        if ("GET".equalsIgnoreCase(method)) {
            String action = query.containsKey("action") ? query.get("action").trim() : "";
            String targetUrl = query.containsKey("url") ? query.get("url").trim() : "";
            if (!"fetch-script".equals(action) || !HttpClientHelper.isValidHttpUrl(targetUrl)) {
                LuminaLocalServer.writeSimpleResponse(clientOut, 400, "application/json; charset=utf-8",
                        "{\"error\":\"无效的脚本地址\"}".getBytes(StandardCharsets.UTF_8));
                return;
            }
            if (HttpClientHelper.isPrivateOrLoopbackHost(targetUrl)) {
                LuminaLocalServer.writeSimpleResponse(clientOut, 403, "application/json; charset=utf-8",
                        "{\"error\":\"该脚本地址不在允许的网络范围内\"}".getBytes(StandardCharsets.UTF_8));
                return;
            }
            HttpClientHelper.HttpResult res = HttpClientHelper.openRequest(
                    "GET",
                    targetUrl,
                    HttpClientHelper.headersOf("Accept", "text/plain,application/javascript,*/*"),
                    6000,
                    10_000,
                    true,
                    512 * 1024);
            if (res.status < 200 || res.status >= 300) {
                LuminaLocalServer.writeSimpleResponse(clientOut, 502, "application/json; charset=utf-8",
                        ("{\"error\":\"脚本下载失败 (HTTP " + res.status + ")\"}").getBytes(StandardCharsets.UTF_8));
                return;
            }
            String ct = res.contentType != null ? res.contentType.toLowerCase(Locale.ROOT) : "";
            if (ct.contains("text/html")) {
                LuminaLocalServer.writeSimpleResponse(clientOut, 400, "application/json; charset=utf-8",
                        "{\"error\":\"请提供 Raw .js 直链而非网页 HTML\"}".getBytes(StandardCharsets.UTF_8));
                return;
            }
            String code = new String(res.body != null ? res.body : new byte[0], StandardCharsets.UTF_8);
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("code", code);
            LuminaLocalServer.writeSimpleResponse(clientOut, 200, "application/json; charset=utf-8",
                    out.toString().getBytes(StandardCharsets.UTF_8));
            return;
        }

        if (!"POST".equalsIgnoreCase(method)) {
            LuminaLocalServer.writeSimpleResponse(clientOut, 405, "application/json; charset=utf-8",
                    "{\"error\":\"Method Not Allowed\"}".getBytes(StandardCharsets.UTF_8));
            return;
        }

        JSONObject payload = bodyBytes != null && bodyBytes.length > 0
                ? new JSONObject(new String(bodyBytes, StandardCharsets.UTF_8))
                : new JSONObject();
        String targetUrl = payload.optString("url", "").trim();
        if (!HttpClientHelper.isValidHttpUrl(targetUrl)) {
            LuminaLocalServer.writeSimpleResponse(clientOut, 400, "application/json; charset=utf-8",
                    "{\"error\":\"非法的上游请求地址\"}".getBytes(StandardCharsets.UTF_8));
            return;
        }
        if (HttpClientHelper.isPrivateOrLoopbackHost(targetUrl)) {
            LuminaLocalServer.writeSimpleResponse(clientOut, 403, "application/json; charset=utf-8",
                    "{\"error\":\"目标地址受安全策略限制\"}".getBytes(StandardCharsets.UTF_8));
            return;
        }

        JSONObject opts = payload.optJSONObject("options");
        if (opts == null) opts = new JSONObject();
        String reqMethod = opts.optString("method", "GET").toUpperCase(Locale.ROOT);
        if (!"GET".equals(reqMethod) && !"POST".equals(reqMethod) && !"HEAD".equals(reqMethod)) {
            LuminaLocalServer.writeSimpleResponse(clientOut, 405, "application/json; charset=utf-8",
                    "{\"error\":\"不支持的请求方法\"}".getBytes(StandardCharsets.UTF_8));
            return;
        }

        int timeoutMs = Math.min(12_000, Math.max(2000, opts.optInt("timeout", 8500)));
        HttpURLConnection conn = (HttpURLConnection) new URL(targetUrl).openConnection();
        try {
            conn.setInstanceFollowRedirects(false);
            conn.setRequestMethod(reqMethod);
            conn.setConnectTimeout(Math.min(timeoutMs, 6000));
            conn.setReadTimeout(timeoutMs);
            conn.setRequestProperty("User-Agent", HttpClientHelper.DEFAULT_UA);
            JSONObject hdrs = opts.optJSONObject("headers");
            if (hdrs != null) {
                Iterator<String> keys = hdrs.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    String kl = k.toLowerCase(Locale.ROOT);
                    if ("host".equals(kl) || "connection".equals(kl) || "content-length".equals(kl)
                            || "origin".equals(kl) || "cookie".equals(kl)) continue;
                    String v = hdrs.optString(k, "");
                    if (!v.isEmpty()) conn.setRequestProperty(k, v);
                }
            }

            if ("POST".equals(reqMethod)) {
                String reqBody = null;
                JSONObject formObj = opts.optJSONObject("formUrlEncoded");
                if (formObj == null) formObj = opts.optJSONObject("form");
                if (formObj != null) {
                    StringBuilder sb = new StringBuilder();
                    Iterator<String> fk = formObj.keys();
                    while (fk.hasNext()) {
                        String k = fk.next();
                        if (sb.length() > 0) sb.append('&');
                        sb.append(HttpClientHelper.urlEncode(k)).append('=').append(HttpClientHelper.urlEncode(formObj.optString(k, "")));
                    }
                    reqBody = sb.toString();
                    if (conn.getRequestProperty("Content-Type") == null) {
                        conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
                    }
                } else if (opts.has("body") && !opts.isNull("body")) {
                    Object bObj = opts.opt("body");
                    if (bObj instanceof String) {
                        reqBody = (String) bObj;
                    } else {
                        reqBody = String.valueOf(bObj);
                        if (conn.getRequestProperty("Content-Type") == null) {
                            conn.setRequestProperty("Content-Type", "application/json");
                        }
                    }
                }
                if (reqBody != null) {
                    conn.setDoOutput(true);
                    try (OutputStream os = conn.getOutputStream()) {
                        os.write(reqBody.getBytes(StandardCharsets.UTF_8));
                    }
                }
            }

            int status = conn.getResponseCode();
            java.io.InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            byte[] respBytes = in != null ? HttpClientHelper.readAll(in, 2 * 1024 * 1024) : new byte[0];
            String text = new String(respBytes, StandardCharsets.UTF_8);

            JSONObject out = new JSONObject();
            out.put("statusCode", status);
            out.put("statusMessage", conn.getResponseMessage() != null ? conn.getResponseMessage() : "OK");
            JSONObject respHdrs = new JSONObject();
            for (Map.Entry<String, List<String>> e : conn.getHeaderFields().entrySet()) {
                if (e.getKey() != null && e.getValue() != null && !e.getValue().isEmpty()) {
                    respHdrs.put(e.getKey().toLowerCase(Locale.ROOT), e.getValue().get(0));
                }
            }
            out.put("headers", respHdrs);
            String trimmed = text.trim();
            if (trimmed.startsWith("{")) {
                try { out.put("body", new JSONObject(trimmed)); } catch (Exception ignored) { out.put("body", text); }
            } else if (trimmed.startsWith("[")) {
                try { out.put("body", new JSONArray(trimmed)); } catch (Exception ignored) { out.put("body", text); }
            } else {
                out.put("body", text);
            }
            LuminaLocalServer.writeSimpleResponse(clientOut, 200, "application/json; charset=utf-8",
                    out.toString().getBytes(StandardCharsets.UTF_8));
        } finally {
            conn.disconnect();
        }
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
