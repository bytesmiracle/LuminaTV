package com.luminatv.app;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 苹果 CMS (MacCMS v10) 原生处理器：
 * - /api/search（含 ?stream=1 NDJSON 逐源流式回传）、/api/detail、/api/latest、/api/shorts、/api/source/test；
 * - 完全运行于手机/电视盒本机，不依赖任何电脑或 NAS 后端。
 */
public final class CmsApiHandler {

    private static final ExecutorService POOL = Executors.newFixedThreadPool(16);
    /** 独立分页池，避免 search 主池 >=16 源同时抓分页时发生线程池饥饿死锁 */
    private static final ExecutorService PAGE_POOL = Executors.newFixedThreadPool(16);

    private static final HttpClientHelper.TtlCache<JSONObject> SEARCH_CACHE = new HttpClientHelper.TtlCache<>(64);
    private static final HttpClientHelper.TtlCache<JSONObject> DETAIL_CACHE = new HttpClientHelper.TtlCache<>(128);
    private static final HttpClientHelper.TtlCache<JSONObject> LATEST_CACHE = new HttpClientHelper.TtlCache<>(48);
    private static final HttpClientHelper.TtlCache<JSONObject> SHORTS_CACHE = new HttpClientHelper.TtlCache<>(64);
    private static final HttpClientHelper.TtlCache<List<VodClass>> CLASS_CACHE = new HttpClientHelper.TtlCache<>(128);

    private static final Pattern ADULT_SOURCE_NAME_RE = Pattern.compile(
            "成人|色情|伦理|倫理|福利|麻豆|探花|黑料|杏吧|色播|番号|黄仓|老色逼|大奶|奶香|玉兔|森林|辣椒|鲨鱼|乐播|草榴|老鸭|抖阴|糖心|奥斯卡|91md|hsck|lsbzy|jkun|yutu|ddapi|douapi|155api|slapibf|danaizi|jipinvip|xingba|fhapi|heiliao|naixx|apilj|shayuapi|jingpinx|fqzy|ckzy|thzy|lbapi|semao|aosikazy|porn|xxx",
            Pattern.CASE_INSENSITIVE);

    private static final Pattern ADULT_SOURCE_HOST_RE = Pattern.compile(
            "(?:hsckzy|lsbzy|jkunzy|apiyutu|ddapi|douapi|155api|slapibf|danaizi|jipinvip|xingba|fhapi|heiliao|naixx|apilj|shayuapi|jingpinx|fqzy|ckzy|thzy|lbapi|91md|semao|madou|tangxin|laoya|caoliu|senlin|aosikazy|porn|xxx)",
            Pattern.CASE_INSENSITIVE);

    private static final Pattern ADULT_CONTENT_RE = Pattern.compile(
            "伦理|倫理|福利|色情|成人|情色|里番|肉番|写真|寫真|三级|午夜|无码|無碼|有码|有碼|av解说|\\bav\\b|探花|网曝|主播视讯|主播秀色|国产主播|国产专区|国产自拍|国产传媒|反差|母狗|精品网红|教师学生|偷拍|乱伦|人妻|熟女|少妇|丝袜|制服|调教|中出|内射|颜射|口爆|群p|3p|麻豆|精东|糖心|蜜桃|天美|果冻|抖阴|91|黑料|吃瓜|萝莉|onlyfans|porn|xxx",
            Pattern.CASE_INSENSITIVE);

    private static final Pattern NON_SHORT_DRAMA_RE = Pattern.compile(
            "国产剧|港台剧|香港剧|台湾剧|欧美剧|韩国剧|日本剧|海外剧|泰剧|连续剧|电视剧|电影|动作片|喜剧片|爱情片|科幻片|恐怖片|剧情片|战争片|纪录片|综艺|真人秀|体育|足球|篮球|解说|预告|演唱会|日韩动漫|欧美动漫|港台动漫|海外动漫");

    private static final Pattern LIVE_ACTION_DRAMA_RE = Pattern.compile(
            "短剧|微短剧|爽文|反转|女频|脑洞|现代都市|古装仙侠|年代穿越|逆袭|重生|战神|霸总|甜宠|萌宝|赘婿|神豪|复仇|情感短剧|都市短剧|古装短剧");
    private static final Pattern ANCIENT_DRAMA_RE = Pattern.compile("古装|仙侠|穿越|重生|玄幻|宫斗|年代|民国|修仙|武侠");
    private static final Pattern URBAN_DRAMA_RE = Pattern.compile("都市|甜宠|女频|恋爱|霸总|逆袭|战神|萌宝|赘婿|神豪|闪婚|职场|家庭|现代|爽文|反转");
    private static final Pattern ANIME_2D3D_RE = Pattern.compile("漫剧|动态漫|沙雕动画|沙雕漫|2d|3d|国漫短剧|动漫短剧|泡面番", Pattern.CASE_INSENSITIVE);
    private static final Pattern ADULT_AI_RE = Pattern.compile("ai短剧|ai漫剧|ai动画|ai剧", Pattern.CASE_INSENSITIVE);
    private static final Pattern ADULT_DRAMA_RE = Pattern.compile("短剧|剧情|传媒|麻豆|糖心|天美|果冻|蜜桃|精东|星空|大象|皇家|兔子|国产", Pattern.CASE_INSENSITIVE);
    private static final Pattern COMMENTARY_RE = Pattern.compile("影视解说|电影解说|剧集解说|短片解说|解说");

    private static final Pattern M3U8_HTML_RE = Pattern.compile("\\$(https?://[^\"'\\s]+?\\.m3u8)");
    private static final Pattern M3U8_FALLBACK_RE = Pattern.compile("\\$(https?://[^\"'\\s]+?/\\d{8}/\\d+_[a-f0-9]+/index\\.m3u8)");
    private static final Pattern PLAYABLE_LINK_RE = Pattern.compile("https?://[^$#\\s]+?\\.(?:m3u8|mp4)(?:\\?[^$#\\s]*)?", Pattern.CASE_INSENSITIVE);
    private static final Pattern TEXT_M3U8_RE = Pattern.compile("\\$https?://[^\"'\\s]+?\\.m3u8");

    private CmsApiHandler() {}

    public static boolean isAdultSource(String name, String url, boolean isAdultFlag) {
        if (isAdultFlag) return true;
        if (name != null && ADULT_SOURCE_NAME_RE.matcher(name.trim()).find()) return true;
        return url != null && ADULT_SOURCE_HOST_RE.matcher(url.trim()).find();
    }

    private static Map<String, String> cmsHeaders() {
        return HttpClientHelper.headersOf(
                "User-Agent", HttpClientHelper.DEFAULT_UA,
                "Accept", "application/json"
        );
    }

    private static String normalizeTitle(String s) {
        if (s == null) return "";
        return s.toLowerCase(Locale.ROOT).replaceAll("[\\s\\p{Punct}\\u3000-\\u303F\\uFF00-\\uFFEF]", "");
    }

    private static String joinApi(String baseUrl, String query) {
        String clean = baseUrl.trim().replaceAll("/+$", "");
        String sep = clean.contains("?") ? "&" : "?";
        return clean + sep + query;
    }

    private static List<JSONObject> parseSearchItems(JSONObject data, JSONObject source) {
        List<JSONObject> out = new ArrayList<>();
        JSONArray list = data.optJSONArray("list");
        if (list == null) return out;
        String srcKey = source.optString("key", "");
        String srcName = source.optString("name", "");
        String srcUrl = source.optString("url", "");
        boolean srcAdult = source.optBoolean("isAdult", false);
        for (int i = 0; i < list.length(); i++) {
            JSONObject vod = list.optJSONObject(i);
            if (vod == null) continue;
            String vodName = vod.optString("vod_name", "").trim();
            if (vodName.isEmpty()) continue;
            JSONObject item = new JSONObject();
            try {
                item.put("sourceKey", srcKey);
                item.put("sourceName", srcName);
                item.put("vodId", String.valueOf(vod.opt("vod_id")));
                item.put("name", vodName);
                String pic = vod.optString("vod_pic", "");
                if (!pic.isEmpty()) item.put("pic", pic);
                String typeName = vod.optString("type_name", "");
                if (!typeName.isEmpty()) item.put("typeName", typeName);
                String year = vod.optString("vod_year", "");
                if (!year.isEmpty()) item.put("year", year);
                String area = vod.optString("vod_area", "");
                if (!area.isEmpty()) item.put("area", area);
                String remarks = vod.optString("vod_remarks", "");
                if (!remarks.isEmpty()) item.put("remarks", remarks);
                item.put("sourceUrl", srcUrl);
                if (srcAdult) item.put("isAdult", true);
                out.add(item);
            } catch (Exception ignored) {}
        }
        return out;
    }

    private static List<JSONObject> applyAdultFilter(List<JSONObject> items, boolean filterAdult) {
        if (!filterAdult) return items;
        List<JSONObject> filtered = new ArrayList<>();
        for (JSONObject item : items) {
            if (item.optBoolean("isAdult", false)) continue;
            String text = item.optString("name", "") + " " + item.optString("typeName", "");
            if (ADULT_CONTENT_RE.matcher(text).find()) continue;
            filtered.add(item);
        }
        return filtered;
    }

    private static void sortSearchResults(List<JSONObject> list, final String wd) {
        final String exact = normalizeTitle(wd);
        Collections.sort(list, new Comparator<JSONObject>() {
            private int rank(String name) {
                String n = normalizeTitle(name);
                if (n.equals(exact)) return 0;
                if (n.contains(exact) || name.toLowerCase(Locale.ROOT).contains(wd.toLowerCase(Locale.ROOT))) return 1;
                return 2;
            }
            @Override
            public int compare(JSONObject a, JSONObject b) {
                int r = rank(a.optString("name", "")) - rank(b.optString("name", ""));
                if (r != 0) return r;
                return a.optString("name", "").compareTo(b.optString("name", ""));
            }
        });
    }

    /**
     * 点播聚合搜索（支持一次性 JSON 与 ?stream=1 NDJSON 逐源推送）。
     */
    public static JSONObject handleSearch(JSONObject body, boolean streamNdjson, OutputStream ndjsonOut) throws Exception {
        final String wd = body.optString("wd", "").trim();
        if (wd.isEmpty() || wd.length() > 100) {
            throw new IllegalArgumentException("搜索关键词无效");
        }
        JSONArray rawSources = body.optJSONArray("sources");
        if (rawSources == null || rawSources.length() == 0) {
            throw new IllegalArgumentException("请至少选择一个点播源");
        }
        final boolean filterAdult = !body.has("filterAdult") || body.optBoolean("filterAdult", true);

        List<JSONObject> sources = new ArrayList<>();
        List<String> cacheUrlList = new ArrayList<>();
        int maxSrc = Math.min(50, rawSources.length());
        for (int i = 0; i < maxSrc; i++) {
            JSONObject s = rawSources.optJSONObject(i);
            if (s != null && HttpClientHelper.isValidHttpUrl(s.optString("url", ""))) {
                sources.add(s);
                cacheUrlList.add(s.optString("url", "").replaceAll("/+$", ""));
            }
        }
        Collections.sort(cacheUrlList);
        String cacheKey = "s:" + wd + "|" + (filterAdult ? 1 : 0) + "|" + cacheUrlList.toString();
        JSONObject cached = SEARCH_CACHE.get(cacheKey);
        if (cached != null) {
            if (streamNdjson && ndjsonOut != null) {
                JSONObject ev = new JSONObject();
                ev.put("type", "done");
                ev.put("list", cached.optJSONArray("list"));
                ev.put("failures", cached.optJSONArray("failures"));
                writeNdjsonLine(ndjsonOut, ev);
            }
            return cached;
        }

        final Object writeLock = new Object();
        List<Future<JSONObject>> futures = new ArrayList<>();
        for (final JSONObject src : sources) {
            futures.add(POOL.submit(new Callable<JSONObject>() {
                @Override
                public JSONObject call() throws Exception {
                    long start = System.currentTimeMillis();
                    JSONObject outcome = new JSONObject();
                    String sourceKey = src.optString("key", "");
                    String sourceUrl = src.optString("url", "");
                    outcome.put("sourceKey", sourceKey);
                    try {
                        String page1Text = HttpClientHelper.fetchText(
                                joinApi(sourceUrl, "ac=videolist&wd=" + HttpClientHelper.urlEncode(wd) + "&pg=1"),
                                cmsHeaders(),
                                8000);
                        JSONObject page1 = new JSONObject(page1Text);
                        List<JSONObject> items = parseSearchItems(page1, src);
                        int pageCount = Math.min(5, Math.max(1, page1.optInt("pagecount", 1)));
                        if (pageCount > 1) {
                            List<Future<List<JSONObject>>> extra = new ArrayList<>();
                            for (int p = 2; p <= pageCount; p++) {
                                final int pageNum = p;
                                extra.add(PAGE_POOL.submit(new Callable<List<JSONObject>>() {
                                    @Override
                                    public List<JSONObject> call() {
                                        try {
                                            String txt = HttpClientHelper.fetchText(
                                                    joinApi(sourceUrl, "ac=videolist&wd=" + HttpClientHelper.urlEncode(wd) + "&pg=" + pageNum),
                                                    cmsHeaders(),
                                                    7000);
                                            return parseSearchItems(new JSONObject(txt), src);
                                        } catch (Exception e) {
                                            return Collections.emptyList();
                                        }
                                    }
                                }));
                            }
                            for (Future<List<JSONObject>> f : extra) {
                                try {
                                    items.addAll(f.get(8500, TimeUnit.MILLISECONDS));
                                } catch (Exception ignored) {
                                    f.cancel(true);
                                }
                            }
                        }
                        List<JSONObject> filtered = applyAdultFilter(items, filterAdult);
                        outcome.put("ok", true);
                        outcome.put("list", new JSONArray(filtered));
                        outcome.put("ms", System.currentTimeMillis() - start);
                    } catch (Exception e) {
                        outcome.put("ok", false);
                        outcome.put("list", new JSONArray());
                        outcome.put("error", e.getMessage() != null ? e.getMessage() : "请求失败");
                        outcome.put("ms", System.currentTimeMillis() - start);
                    }

                    if (streamNdjson && ndjsonOut != null) {
                        JSONObject ev = new JSONObject(outcome.toString());
                        ev.put("type", "source");
                        synchronized (writeLock) {
                            writeNdjsonLine(ndjsonOut, ev);
                        }
                    }
                    return outcome;
                }
            }));
        }

        Set<String> seen = new HashSet<>();
        List<JSONObject> merged = new ArrayList<>();
        JSONArray failures = new JSONArray();

        for (Future<JSONObject> f : futures) {
            try {
                JSONObject o = f.get(16_000, TimeUnit.MILLISECONDS);
                if (o.optBoolean("ok", false)) {
                    JSONArray arr = o.optJSONArray("list");
                    if (arr != null) {
                        for (int i = 0; i < arr.length(); i++) {
                            JSONObject item = arr.optJSONObject(i);
                            if (item == null) continue;
                            String k = item.optString("sourceKey") + "_" + item.optString("vodId");
                            if (seen.add(k)) merged.add(item);
                        }
                    }
                } else {
                    JSONObject fail = new JSONObject();
                    fail.put("sourceKey", o.optString("sourceKey"));
                    fail.put("error", o.optString("error", "请求失败"));
                    failures.put(fail);
                }
            } catch (Exception ignored) {}
        }

        List<JSONObject> finalList = applyAdultFilter(merged, filterAdult);
        sortSearchResults(finalList, wd);

        JSONObject result = new JSONObject();
        result.put("list", new JSONArray(finalList));
        result.put("failures", failures);
        SEARCH_CACHE.put(cacheKey, result, 60_000L);

        if (streamNdjson && ndjsonOut != null) {
            JSONObject ev = new JSONObject();
            ev.put("type", "done");
            ev.put("list", result.getJSONArray("list"));
            ev.put("failures", failures);
            synchronized (writeLock) {
                writeNdjsonLine(ndjsonOut, ev);
            }
        }
        return result;
    }

    private static List<String> extractEpisodes(String playUrl) {
        if (playUrl == null || playUrl.trim().isEmpty()) return Collections.emptyList();
        String[] groupsRaw = playUrl.split("\\$\\$\\$");
        List<String> firstFallback = null;
        for (String group : groupsRaw) {
            List<String> urls = new ArrayList<>();
            boolean hasM3u8 = false;
            for (String ep : group.split("#")) {
                int dollar = ep.indexOf('$');
                String link = dollar >= 0 ? ep.substring(dollar + 1).trim() : "";
                if (HttpClientHelper.isValidHttpUrl(link)) {
                    urls.add(link);
                    if (link.contains(".m3u8")) hasM3u8 = true;
                }
            }
            if (!urls.isEmpty()) {
                if (hasM3u8) return urls;
                if (firstFallback == null) firstFallback = urls;
            }
        }
        return firstFallback != null ? firstFallback : Collections.emptyList();
    }

    public static JSONObject handleDetail(Map<String, String> params) throws Exception {
        String id = params.get("id");
        String sourceRaw = params.get("source");
        String baseUrl = params.containsKey("baseUrl") ? params.get("baseUrl").trim() : "";
        if (id == null || !id.trim().matches("[\\w-]+")) {
            throw new IllegalArgumentException("无效的视频ID");
        }
        id = id.trim();
        if (sourceRaw == null || sourceRaw.trim().isEmpty()) {
            throw new IllegalArgumentException("无效的点播源配置");
        }
        JSONObject source = new JSONObject(sourceRaw);
        String sourceUrl = source.optString("url", "").trim();
        if (!HttpClientHelper.isValidHttpUrl(sourceUrl)) {
            throw new IllegalArgumentException("无效的点播源配置");
        }

        String detailRoot = source.optString("detail", "").trim();
        if (detailRoot.isEmpty()) detailRoot = baseUrl;
        if (detailRoot.isEmpty()) detailRoot = new URL(sourceUrl).getProtocol() + "://" + new URL(sourceUrl).getAuthority();
        detailRoot = detailRoot.replaceAll("/+$", "");

        String cacheKey = "d:" + sourceUrl + "|" + detailRoot + "|" + id;
        JSONObject cached = DETAIL_CACHE.get(cacheKey);
        if (cached != null) return cached;

        JSONObject resolved = null;
        try {
            String jsonText = HttpClientHelper.fetchText(
                    joinApi(sourceUrl, "ac=videolist&ids=" + HttpClientHelper.urlEncode(id)),
                    cmsHeaders(),
                    10_000);
            JSONObject d = new JSONObject(jsonText);
            JSONArray list = d.optJSONArray("list");
            if (list != null && list.length() > 0) {
                JSONObject vod = list.getJSONObject(0);
                List<String> episodes = extractEpisodes(vod.optString("vod_play_url", ""));
                if (episodes.isEmpty()) {
                    Matcher m = TEXT_M3U8_RE.matcher(vod.optString("vod_content", ""));
                    while (m.find()) episodes.add(m.group().substring(1));
                }
                if (!episodes.isEmpty()) {
                    JSONObject info = new JSONObject();
                    putNonEmpty(info, "title", vod.optString("vod_name", ""));
                    putNonEmpty(info, "cover", vod.optString("vod_pic", ""));
                    putNonEmpty(info, "desc", vod.optString("vod_content", ""));
                    putNonEmpty(info, "typeName", vod.optString("type_name", ""));
                    putNonEmpty(info, "year", vod.optString("vod_year", ""));
                    putNonEmpty(info, "area", vod.optString("vod_area", ""));
                    putNonEmpty(info, "director", vod.optString("vod_director", ""));
                    putNonEmpty(info, "actor", vod.optString("vod_actor", ""));
                    putNonEmpty(info, "remarks", vod.optString("vod_remarks", ""));
                    info.put("sourceKey", source.optString("key", ""));
                    info.put("sourceName", source.optString("name", ""));
                    info.put("sourceUrl", sourceUrl);

                    resolved = new JSONObject();
                    resolved.put("episodes", new JSONArray(episodes));
                    resolved.put("videoInfo", info);
                }
            }
        } catch (Exception ignored) {}

        if (resolved == null && HttpClientHelper.isValidHttpUrl(detailRoot)) {
            String html = HttpClientHelper.fetchTextSafe(
                    detailRoot + "/index.php/vod/detail/id/" + id + ".html",
                    HttpClientHelper.headersOf("User-Agent", HttpClientHelper.DEFAULT_UA),
                    10_000);
            if (html != null) {
                List<String> eps = new ArrayList<>();
                Set<String> seen = new HashSet<>();
                Matcher m = M3U8_HTML_RE.matcher(html);
                while (m.find()) {
                    String link = cleanDetailMatch(m.group(1));
                    if (seen.add(link)) eps.add(link);
                }
                if (eps.isEmpty()) {
                    m = M3U8_FALLBACK_RE.matcher(html);
                    while (m.find()) {
                        String link = cleanDetailMatch(m.group(1));
                        if (seen.add(link)) eps.add(link);
                    }
                }
                if (!eps.isEmpty()) {
                    JSONObject info = new JSONObject();
                    info.put("sourceKey", source.optString("key", ""));
                    info.put("sourceName", source.optString("name", ""));
                    info.put("sourceUrl", sourceUrl);
                    Matcher tm = Pattern.compile("<h1[^>]*>([^<]+)</h1>").matcher(html);
                    if (tm.find()) info.put("title", tm.group(1).trim());
                    resolved = new JSONObject();
                    resolved.put("episodes", new JSONArray(eps));
                    resolved.put("videoInfo", info);
                }
            }
        }

        if (resolved == null) {
            throw new IllegalStateException("未找到播放资源");
        }
        DETAIL_CACHE.put(cacheKey, resolved, 60_000L);
        return resolved;
    }

    private static String cleanDetailMatch(String u) {
        int paren = u.indexOf('(');
        return paren > 0 ? u.substring(0, paren) : u;
    }

    private static void putNonEmpty(JSONObject obj, String key, String val) throws Exception {
        if (val != null && !val.trim().isEmpty()) obj.put(key, val.trim());
    }

    public static JSONObject handleSourceTest(JSONObject body) {
        String url = body.optString("url", "").trim().replaceAll("/+$", "");
        JSONObject out = new JSONObject();
        long start = System.currentTimeMillis();
        try {
            if (!HttpClientHelper.isValidHttpUrl(url)) {
                out.put("ok", false);
                out.put("ms", 0);
                out.put("error", "无效的源地址");
                return out;
            }
            String txt = HttpClientHelper.fetchText(joinApi(url, "ac=videolist&wd=test"), cmsHeaders(), 6000);
            JSONObject data = new JSONObject(txt);
            JSONObject stub = new JSONObject();
            stub.put("key", "test");
            stub.put("name", "test");
            stub.put("url", url);
            List<JSONObject> list = parseSearchItems(data, stub);
            out.put("ok", true);
            out.put("ms", System.currentTimeMillis() - start);
            out.put("count", list.size());
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("ms", System.currentTimeMillis() - start);
                out.put("error", e.getMessage() != null ? e.getMessage() : "请求失败");
            } catch (Exception ignored) {}
        }
        return out;
    }

    public static JSONObject handleLatest(JSONObject body) throws Exception {
        final String mode = "commentary".equals(body.optString("mode")) ? "commentary" : "latest";
        final boolean filterAdult = !body.has("filterAdult") || body.optBoolean("filterAdult", true);
        final int page = Math.min(20, Math.max(1, body.optInt("page", 1)));
        JSONArray rawSources = body.optJSONArray("sources");
        List<JSONObject> candidates = new ArrayList<>();
        if (rawSources != null) {
            for (int i = 0; i < rawSources.length(); i++) {
                JSONObject s = rawSources.optJSONObject(i);
                if (s == null || !HttpClientHelper.isValidHttpUrl(s.optString("url", ""))) continue;
                if (filterAdult && isAdultSource(s.optString("name"), s.optString("url"), s.optBoolean("isAdult", false))) continue;
                candidates.add(s);
            }
        }
        int limit = "commentary".equals(mode) ? Math.min(14, candidates.size()) : Math.min(10, candidates.size());
        List<JSONObject> active = candidates.subList(0, limit);
        if (active.isEmpty()) {
            JSONObject empty = new JSONObject();
            empty.put("items", new JSONArray());
            empty.put("hasMore", false);
            return empty;
        }

        StringBuilder keySb = new StringBuilder(mode + ":" + page + ":" + (filterAdult ? 1 : 0));
        for (JSONObject s : active) keySb.append('|').append(s.optString("key"));
        JSONObject cached = LATEST_CACHE.get(keySb.toString());
        if (cached != null) return cached;

        List<Future<List<JSONObject>>> futures = new ArrayList<>();
        for (final JSONObject src : active) {
            futures.add(POOL.submit(new Callable<List<JSONObject>>() {
                @Override
                public List<JSONObject> call() {
                    try {
                        String url = src.optString("url");
                        String tid = null;
                        if ("commentary".equals(mode)) {
                            for (VodClass c : fetchClasses(url)) {
                                if (COMMENTARY_RE.matcher(c.typeName).find()) {
                                    tid = c.typeId;
                                    break;
                                }
                            }
                            if (tid == null) return Collections.emptyList();
                        }
                        String api = joinApi(url, "ac=videolist&pg=" + page + (tid != null ? "&t=" + HttpClientHelper.urlEncode(tid) : ""));
                        String txt = HttpClientHelper.fetchText(api, cmsHeaders(), 6000);
                        JSONArray list = new JSONObject(txt).optJSONArray("list");
                        if (list == null) return Collections.emptyList();
                        List<JSONObject> out = new ArrayList<>();
                        for (int i = 0; i < list.length(); i++) {
                            JSONObject vod = list.optJSONObject(i);
                            if (vod == null) continue;
                            String name = vod.optString("vod_name", "").trim();
                            if (name.isEmpty()) continue;
                            JSONObject item = new JSONObject();
                            item.put("sourceKey", src.optString("key"));
                            item.put("sourceName", src.optString("name"));
                            item.put("vodId", String.valueOf(vod.opt("vod_id")));
                            item.put("name", name);
                            item.put("pic", vod.optString("vod_pic", ""));
                            item.put("typeName", vod.optString("type_name", ""));
                            item.put("year", vod.optString("vod_year", ""));
                            item.put("area", vod.optString("vod_area", ""));
                            item.put("remarks", vod.optString("vod_remarks", ""));
                            item.put("updatedText", vod.optString("vod_time", ""));
                            out.add(item);
                        }
                        return out;
                    } catch (Exception e) {
                        return Collections.emptyList();
                    }
                }
            }));
        }

        Map<String, JSONObject> byTitle = new LinkedHashMap<>();
        for (Future<List<JSONObject>> f : futures) {
            try {
                for (JSONObject item : applyAdultFilter(f.get(10_000, TimeUnit.MILLISECONDS), filterAdult)) {
                    String title = item.optString("name");
                    String norm = normalizeTitle(title);
                    if (norm.isEmpty()) norm = title;
                    JSONObject prev = byTitle.get(norm);
                    if (prev == null) {
                        JSONObject row = new JSONObject();
                        row.put("id", item.optString("sourceKey") + "_" + item.optString("vodId"));
                        row.put("sourceKey", item.optString("sourceKey"));
                        row.put("vodId", item.optString("vodId"));
                        row.put("title", title);
                        row.put("cover", item.optString("pic", ""));
                        putNonEmpty(row, "remarks", item.optString("remarks", ""));
                        putNonEmpty(row, "typeName", item.optString("typeName", ""));
                        putNonEmpty(row, "year", item.optString("year", ""));
                        putNonEmpty(row, "area", item.optString("area", ""));
                        row.put("updatedAt", System.currentTimeMillis());
                        putNonEmpty(row, "updatedText", item.optString("updatedText", ""));
                        row.put("sourceName", item.optString("sourceName"));
                        row.put("sourceCount", 1);
                        byTitle.put(norm, row);
                    } else {
                        prev.put("sourceCount", prev.optInt("sourceCount", 1) + 1);
                        if (prev.optString("cover", "").isEmpty() && !item.optString("pic", "").isEmpty()) {
                            prev.put("cover", item.optString("pic"));
                        }
                    }
                }
            } catch (Exception ignored) {}
        }

        List<JSONObject> items = new ArrayList<>(byTitle.values());
        JSONObject res = new JSONObject();
        res.put("items", new JSONArray(items));
        res.put("hasMore", items.size() >= 15 && page < 20);
        if (!items.isEmpty()) LATEST_CACHE.put(keySb.toString(), res, 180_000L);
        return res;
    }

    private static final class VodClass {
        final String typeId;
        final String typeName;
        VodClass(String typeId, String typeName) {
            this.typeId = typeId;
            this.typeName = typeName;
        }
    }

    private static List<VodClass> fetchClasses(String url) {
        String key = "cls:" + url.replaceAll("/+$", "");
        List<VodClass> cached = CLASS_CACHE.get(key);
        if (cached != null) return cached;
        List<VodClass> list = new ArrayList<>();
        try {
            String txt = HttpClientHelper.fetchText(joinApi(url, "ac=list"), cmsHeaders(), 4500);
            JSONArray arr = new JSONObject(txt).optJSONArray("class");
            if (arr != null) {
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject c = arr.optJSONObject(i);
                    if (c == null) continue;
                    String tid = String.valueOf(c.opt("type_id"));
                    String tname = c.optString("type_name", "").trim();
                    if (!tid.isEmpty() && !tname.isEmpty()) list.add(new VodClass(tid, tname));
                }
            }
            if (!list.isEmpty()) CLASS_CACHE.put(key, list, 3600_000L);
        } catch (Exception ignored) {}
        return list;
    }

    private static boolean matchShortCategory(String typeName, String category) {
        if (ADULT_CONTENT_RE.matcher(typeName).find()) return false;
        if (NON_SHORT_DRAMA_RE.matcher(typeName).find() && !Pattern.compile("短剧|漫剧|动态漫|沙雕").matcher(typeName).find()) {
            return false;
        }
        if ("anime2d3d".equals(category)) return ANIME_2D3D_RE.matcher(typeName).find();
        if ("liveaction".equals(category)) return LIVE_ACTION_DRAMA_RE.matcher(typeName).find() && !ANIME_2D3D_RE.matcher(typeName).find();
        if ("ancient".equals(category)) return ANCIENT_DRAMA_RE.matcher(typeName).find() || LIVE_ACTION_DRAMA_RE.matcher(typeName).find();
        if ("urban".equals(category)) return URBAN_DRAMA_RE.matcher(typeName).find() || LIVE_ACTION_DRAMA_RE.matcher(typeName).find();
        return LIVE_ACTION_DRAMA_RE.matcher(typeName).find() || ANIME_2D3D_RE.matcher(typeName).find();
    }

    public static JSONObject handleShorts(JSONObject body) throws Exception {
        final String category = body.optString("category", "all");
        final boolean allowAdult = body.optBoolean("allowAdult", false);
        final boolean isAdultAi = "adult_ai".equals(category) && allowAdult;
        final boolean isAdultTab = ("adult".equals(category) || "adult_ai".equals(category)) && allowAdult;
        final int page = Math.min(20, Math.max(1, body.optInt("page", 1)));

        JSONArray rawSources = body.optJSONArray("sources");
        List<JSONObject> targets = new ArrayList<>();
        if (rawSources != null) {
            for (int i = 0; i < rawSources.length() && targets.size() < 16; i++) {
                JSONObject s = rawSources.optJSONObject(i);
                if (s == null || !HttpClientHelper.isValidHttpUrl(s.optString("url", ""))) continue;
                boolean adultSrc = isAdultSource(s.optString("name"), s.optString("url"), s.optBoolean("isAdult", false));
                if (isAdultTab == adultSrc) targets.add(s);
            }
        }

        StringBuilder keySb = new StringBuilder("sh:" + category + ":" + allowAdult + ":" + page);
        for (JSONObject s : targets) keySb.append('|').append(s.optString("key"));
        JSONObject cached = SHORTS_CACHE.get(keySb.toString());
        if (cached != null) return cached;

        List<Future<List<JSONObject>>> futures = new ArrayList<>();
        for (final JSONObject src : targets) {
            futures.add(POOL.submit(new Callable<List<JSONObject>>() {
                @Override
                public List<JSONObject> call() {
                    List<JSONObject> out = new ArrayList<>();
                    String srcUrl = src.optString("url");
                    List<VodClass> classes = fetchClasses(srcUrl);
                    List<VodClass> matched = new ArrayList<>();
                    for (VodClass c : classes) {
                        if (isAdultAi) {
                            if (ADULT_AI_RE.matcher(c.typeName).find() && !c.typeName.contains("换脸")) {
                                matched.add(c);
                            }
                        } else if (isAdultTab) {
                            if (ADULT_DRAMA_RE.matcher(c.typeName).find() && !c.typeName.contains("换脸")) {
                                matched.add(c);
                            }
                        } else {
                            if (matchShortCategory(c.typeName, category)) matched.add(c);
                        }
                        if (matched.size() >= 3) break;
                    }
                    if (isAdultTab && !isAdultAi && matched.isEmpty()) {
                        for (int i = 0; i < Math.min(3, classes.size()); i++) matched.add(classes.get(i));
                    }
                    for (VodClass cls : matched) {
                        try {
                            String txt = HttpClientHelper.fetchText(
                                    joinApi(srcUrl, "ac=videolist&t=" + HttpClientHelper.urlEncode(cls.typeId) + "&pg=" + page),
                                    cmsHeaders(),
                                    6000);
                            JSONArray list = new JSONObject(txt).optJSONArray("list");
                            if (list == null) continue;
                            for (int i = 0; i < Math.min(12, list.length()); i++) {
                                JSONObject v = list.optJSONObject(i);
                                if (v == null) continue;
                                String title = v.optString("vod_name", "").trim();
                                String tname = v.optString("type_name", cls.typeName).trim();
                                if (title.isEmpty()) continue;
                                if (!isAdultTab && ADULT_CONTENT_RE.matcher(title + " " + tname).find()) continue;
                                if (!isAdultTab && "ancient".equals(category) && !ANCIENT_DRAMA_RE.matcher(title + " " + tname).find()) continue;
                                if (!isAdultTab && "urban".equals(category) && !URBAN_DRAMA_RE.matcher(title + " " + tname).find()) continue;

                                List<String> eps = extractPlayableUrls(v.optString("vod_play_url", ""));
                                if (eps.isEmpty()) continue;
                                JSONObject item = new JSONObject();
                                item.put("id", src.optString("key") + "_" + v.opt("vod_id") + "_" + page);
                                item.put("title", title);
                                item.put("videoUrl", eps.get(0));
                                putNonEmpty(item, "cover", v.optString("vod_pic", ""));
                                putNonEmpty(item, "typeName", tname);
                                putNonEmpty(item, "remarks", v.optString("vod_remarks", ""));
                                item.put("sourceKey", src.optString("key"));
                                item.put("sourceName", src.optString("name"));
                                item.put("sourceUrl", srcUrl);
                                item.put("vodId", String.valueOf(v.opt("vod_id")));
                                item.put("episodeCount", eps.size());
                                if (eps.size() > 1) item.put("episodes", new JSONArray(eps));
                                out.add(item);
                            }
                        } catch (Exception ignored) {}
                    }
                    return out;
                }
            }));
        }

        List<List<JSONObject>> buckets = new ArrayList<>();
        int maxBucket = 0;
        for (Future<List<JSONObject>> f : futures) {
            try {
                List<JSONObject> b = f.get();
                buckets.add(b);
                if (b.size() > maxBucket) maxBucket = b.size();
            } catch (Exception ignored) {}
        }

        List<JSONObject> interleaved = new ArrayList<>();
        Map<String, JSONObject> byTitle = new HashMap<>();
        for (int i = 0; i < maxBucket; i++) {
            for (List<JSONObject> b : buckets) {
                if (i >= b.size()) continue;
                JSONObject item = b.get(i);
                String tk = item.optString("title").toLowerCase(Locale.ROOT).trim();
                if (tk.isEmpty()) continue;
                JSONObject existing = byTitle.get(tk);
                if (existing == null) {
                    JSONArray alts = new JSONArray();
                    alts.put(new JSONObject(item.toString()));
                    item.put("altSources", alts);
                    byTitle.put(tk, item);
                    interleaved.add(item);
                } else {
                    JSONArray alts = existing.optJSONArray("altSources");
                    if (alts != null) {
                        String sk = item.optString("sourceKey", "");
                        boolean dup = false;
                        for (int k = 0; k < alts.length(); k++) {
                            if (sk.equals(alts.getJSONObject(k).optString("sourceKey", ""))) {
                                dup = true;
                                break;
                            }
                        }
                        if (!dup) alts.put(new JSONObject(item.toString()));
                    }
                }
            }
        }
        for (JSONObject it : interleaved) {
            JSONArray alts = it.optJSONArray("altSources");
            if (alts != null && alts.length() <= 1) it.remove("altSources");
        }

        JSONObject res = new JSONObject();
        res.put("items", new JSONArray(interleaved));
        res.put("page", page);
        res.put("hasMore", !interleaved.isEmpty() && page < 20);
        if (!interleaved.isEmpty()) SHORTS_CACHE.put(keySb.toString(), res, 120_000L);
        return res;
    }

    private static List<String> extractPlayableUrls(String playUrl) {
        List<String> urls = new ArrayList<>();
        if (playUrl == null || playUrl.isEmpty()) return urls;
        Set<String> seen = new HashSet<>();
        Matcher m = PLAYABLE_LINK_RE.matcher(playUrl);
        while (m.find()) {
            String u = m.group();
            if (seen.add(u)) urls.add(u);
        }
        return urls;
    }

    private static void writeNdjsonLine(OutputStream out, JSONObject obj) throws Exception {
        byte[] bytes = (obj.toString() + "\n").getBytes(StandardCharsets.UTF_8);
        out.write(bytes);
        out.flush();
    }
}
