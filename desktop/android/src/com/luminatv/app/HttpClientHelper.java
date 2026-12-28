package com.luminatv.app;

import android.os.Build;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.security.cert.X509Certificate;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.zip.GZIPInputStream;
import java.util.zip.InflaterInputStream;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * 轻量 HTTP 客户端与 TTL 内存缓存工具（纯 JDK + minSdk 23 安全实现）。
 */
public final class HttpClientHelper {

    public static final String DEFAULT_UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                    + "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

    private HttpClientHelper() {}

    private static volatile SSLSocketFactory legacySslFactory;

    /**
     * Android 6.0/7.1 老旧电视盒子内置的 Let's Encrypt 根证书（DST Root CA X3）已于 2021 年过期，
     * 导致绝大多数 HTTPS 采集站/直播源握手失败；仅在 Android <= 7.1 时启用兼容 SSLSocketFactory。
     */
    private static void applyLegacyTlsIfNeeded(HttpURLConnection conn) {
        if (Build.VERSION.SDK_INT > Build.VERSION_CODES.N_MR1 || !(conn instanceof HttpsURLConnection)) {
            return;
        }
        try {
            if (legacySslFactory == null) {
                TrustManager[] tm = new TrustManager[]{
                        new X509TrustManager() {
                            @Override public void checkClientTrusted(X509Certificate[] c, String a) {}
                            @Override public void checkServerTrusted(X509Certificate[] c, String a) {}
                            @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
                        }
                };
                SSLContext sc = SSLContext.getInstance("TLS");
                sc.init(null, tm, new SecureRandom());
                legacySslFactory = sc.getSocketFactory();
            }
            ((HttpsURLConnection) conn).setSSLSocketFactory(legacySslFactory);
        } catch (Exception ignored) {}
    }

    public static final class HttpResult {
        public final int status;
        public final String finalUrl;
        public final String contentType;
        public final String contentRange;
        public final String acceptRanges;
        public final long contentLength;
        public final byte[] body;
        public final HttpURLConnection streamConn;
        public final InputStream stream;

        public HttpResult(
                int status,
                String finalUrl,
                String contentType,
                String contentRange,
                String acceptRanges,
                long contentLength,
                byte[] body,
                HttpURLConnection streamConn,
                InputStream stream) {
            this.status = status;
            this.finalUrl = finalUrl;
            this.contentType = contentType;
            this.contentRange = contentRange;
            this.acceptRanges = acceptRanges;
            this.contentLength = contentLength;
            this.body = body;
            this.streamConn = streamConn;
            this.stream = stream;
        }
    }

    public static byte[] readAll(InputStream in, int maxBytes) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        int total = 0;
        while ((n = in.read(buf)) != -1) {
            total += n;
            if (maxBytes > 0 && total > maxBytes) {
                throw new IOException("响应内容超出上限");
            }
            out.write(buf, 0, n);
        }
        return out.toByteArray();
    }

    public static String readUtf8(InputStream in, int maxBytes) throws IOException {
        return new String(readAll(in, maxBytes), StandardCharsets.UTF_8);
    }

    public static String urlEncode(String s) {
        try {
            return URLEncoder.encode(s, "UTF-8").replace("+", "%20");
        } catch (Exception e) {
            return s;
        }
    }

    public static String urlDecode(String s) {
        try {
            return URLDecoder.decode(s, "UTF-8");
        } catch (Exception e) {
            return s;
        }
    }

    public static boolean isValidHttpUrl(String raw) {
        if (raw == null) return false;
        String s = raw.trim();
        return s.startsWith("http://") || s.startsWith("https://");
    }

    public static boolean isPrivateOrLoopbackHost(String rawUrl) {
        try {
            URL u = new URL(rawUrl);
            String host = u.getHost().toLowerCase(Locale.ROOT);
            if ("localhost".equals(host) || host.endsWith(".local")) return true;
            InetAddress addr = InetAddress.getByName(host);
            return addr.isAnyLocalAddress()
                    || addr.isLoopbackAddress()
                    || addr.isLinkLocalAddress()
                    || addr.isSiteLocalAddress();
        } catch (Exception e) {
            return true;
        }
    }

    public static HttpResult openRequest(
            String method,
            String rawUrl,
            Map<String, String> headers,
            int connectTimeoutMs,
            int readTimeoutMs,
            boolean bufferBody,
            int maxBodyBytes) throws IOException {
        String current = rawUrl;
        for (int hop = 0; hop <= 5; hop++) {
            URL url = new URL(current);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            applyLegacyTlsIfNeeded(conn);
            boolean streamReturned = false;
            try {
                conn.setInstanceFollowRedirects(false);
                conn.setRequestMethod(method);
                conn.setConnectTimeout(connectTimeoutMs);
                conn.setReadTimeout(readTimeoutMs);
                conn.setRequestProperty("User-Agent", DEFAULT_UA);
                conn.setRequestProperty("Accept-Encoding", bufferBody ? "gzip" : "identity");
                if (headers != null) {
                    for (Map.Entry<String, String> entry : headers.entrySet()) {
                        if (entry.getKey() != null && entry.getValue() != null) {
                            conn.setRequestProperty(entry.getKey(), entry.getValue());
                        }
                    }
                }

                int status = conn.getResponseCode();
                if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                    String loc = conn.getHeaderField("Location");
                    if (loc == null || loc.trim().isEmpty()) {
                        throw new IOException("重定向缺少 Location");
                    }
                    current = new URL(url, loc).toString();
                    continue;
                }

                String contentType = conn.getContentType();
                String contentRange = conn.getHeaderField("Content-Range");
                String acceptRanges = conn.getHeaderField("Accept-Ranges");
                long contentLength = -1;
                try {
                    String cl = conn.getHeaderField("Content-Length");
                    if (cl != null && !cl.trim().isEmpty()) {
                        contentLength = Long.parseLong(cl.trim());
                    }
                } catch (Exception ignored) {}

                InputStream rawStream = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                if (rawStream == null) {
                    return new HttpResult(status, current, contentType, contentRange, acceptRanges, contentLength, new byte[0], null, null);
                }

                String enc = conn.getContentEncoding();
                InputStream decoded = rawStream;
                if ("gzip".equalsIgnoreCase(enc)) {
                    decoded = new GZIPInputStream(rawStream);
                } else if ("deflate".equalsIgnoreCase(enc)) {
                    decoded = new InflaterInputStream(rawStream);
                }

                if (bufferBody) {
                    try {
                        byte[] body = readAll(decoded, maxBodyBytes);
                        return new HttpResult(status, current, contentType, contentRange, acceptRanges, body.length, body, null, null);
                    } finally {
                        try { decoded.close(); } catch (Exception ignored) {}
                    }
                } else {
                    streamReturned = true;
                    return new HttpResult(status, current, contentType, contentRange, acceptRanges, contentLength, null, conn, decoded);
                }
            } finally {
                if (!streamReturned) {
                    conn.disconnect();
                }
            }
        }
        throw new IOException("重定向次数过多");
    }

    public static String fetchText(String url, Map<String, String> headers, int timeoutMs) throws IOException {
        HttpResult res = openRequest("GET", url, headers, Math.min(timeoutMs, 6000), timeoutMs, true, 4 * 1024 * 1024);
        if (res.status < 200 || res.status >= 300) {
            throw new IOException("HTTP " + res.status);
        }
        return new String(res.body, StandardCharsets.UTF_8);
    }

    public static String fetchTextSafe(String url, Map<String, String> headers, int timeoutMs) {
        try {
            return fetchText(url, headers, timeoutMs);
        } catch (Exception e) {
            return null;
        }
    }

    public static final class TtlCache<V> {
        private static final class CacheNode<V> {
            final V value;
            final long expiresAt;
            CacheNode(V value, long expiresAt) {
                this.value = value;
                this.expiresAt = expiresAt;
            }
        }

        private final Map<String, CacheNode<V>> map;

        public TtlCache(final int maxEntries) {
            this.map = Collections.synchronizedMap(new LinkedHashMap<String, CacheNode<V>>(64, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, CacheNode<V>> eldest) {
                    return size() > maxEntries;
                }
            });
        }

        public V get(String key) {
            CacheNode<V> e = map.get(key);
            if (e == null) return null;
            if (System.currentTimeMillis() > e.expiresAt) {
                map.remove(key);
                return null;
            }
            return e.value;
        }

        public void put(String key, V value, long ttlMs) {
            map.put(key, new CacheNode<>(value, System.currentTimeMillis() + ttlMs));
        }
    }

    public static Map<String, String> headersOf(String... kv) {
        Map<String, String> m = new ConcurrentHashMap<>();
        for (int i = 0; i + 1 < kv.length; i += 2) {
            m.put(kv[i], kv[i + 1]);
        }
        return m;
    }
}
