package com.luminatv.app;

import android.content.Context;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;
import org.json.JSONTokener;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * 光影专属源订阅包加解密与多格式解析器（与 src/lib/source-crypto.ts 完全对齐）：
 * - 支持 AES-256-GCM 加密信封 (`LuminaTV-Encrypted-SourceList`) 透明解密；
 * - 支持明文 LibreTV-SourceList JSON 与 TVBox `sites`/`lives` 配置兼容解析。
 */
public final class SourceCrypto {

    public static final String ENCRYPTED_FORMAT = "LuminaTV-Encrypted-SourceList";
    private static final String DEFAULT_SEED = "LuminaTV::bytesmiracle::SourceVault::2026::v1-gcm-shield";

    private SourceCrypto() {}

    private static byte[] deriveKey() throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        return digest.digest(DEFAULT_SEED.getBytes(StandardCharsets.UTF_8));
    }

    public static boolean isEncryptedEnvelope(Object raw) {
        if (!(raw instanceof JSONObject)) return false;
        JSONObject obj = (JSONObject) raw;
        return ENCRYPTED_FORMAT.equals(obj.optString("format", ""))
                && "aes-256-gcm".equals(obj.optString("alg", ""))
                && obj.has("iv")
                && obj.has("tag")
                && obj.has("data");
    }

    public static String decryptEnvelopeText(JSONObject envelope) throws Exception {
        byte[] key = deriveKey();
        byte[] iv = Base64.decode(envelope.getString("iv"), Base64.URL_SAFE);
        byte[] tag = Base64.decode(envelope.getString("tag"), Base64.URL_SAFE);
        byte[] data = Base64.decode(envelope.getString("data"), Base64.URL_SAFE);

        byte[] cipherPlusTag = new byte[data.length + tag.length];
        System.arraycopy(data, 0, cipherPlusTag, 0, data.length);
        System.arraycopy(tag, 0, cipherPlusTag, data.length, tag.length);

        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(
                Cipher.DECRYPT_MODE,
                new SecretKeySpec(key, "AES"),
                new GCMParameterSpec(128, iv)
        );
        cipher.updateAAD(ENCRYPTED_FORMAT.getBytes(StandardCharsets.UTF_8));
        byte[] plain = cipher.doFinal(cipherPlusTag);
        return new String(plain, StandardCharsets.UTF_8);
    }

    public static final class ParsedSubscription {
        public final JSONArray sources = new JSONArray();
        public final JSONArray liveSources = new JSONArray();
        public String name = "";
        public boolean isProtected = false;
    }

    public static ParsedSubscription loadBundledSources(Context ctx) {
        try (InputStream in = ctx.getAssets().open("lumina-sources.json")) {
            String raw = HttpClientHelper.readUtf8(in, 4 * 1024 * 1024);
            return parseSubscriptionText(raw);
        } catch (Exception e) {
            return new ParsedSubscription();
        }
    }

    public static ParsedSubscription parseSubscriptionText(String rawText) throws Exception {
        String trimmed = rawText.trim();
        Object token = new JSONTokener(trimmed).nextValue();
        boolean encrypted = isEncryptedEnvelope(token);
        if (encrypted) {
            String plainText = decryptEnvelopeText((JSONObject) token);
            token = new JSONTokener(plainText).nextValue();
        }

        ParsedSubscription out = new ParsedSubscription();
        out.isProtected = encrypted;

        if (token instanceof JSONArray) {
            appendArrayVodSources(out, (JSONArray) token, encrypted);
            return out;
        }
        if (!(token instanceof JSONObject)) {
            throw new IllegalArgumentException("订阅内容格式不正确");
        }

        JSONObject obj = (JSONObject) token;
        out.name = obj.optString("name", "");

        if (obj.has("sources") && obj.opt("sources") instanceof JSONArray) {
            appendArrayVodSources(out, obj.getJSONArray("sources"), encrypted);
        }
        if (obj.has("liveSources") && obj.opt("liveSources") instanceof JSONArray) {
            appendArrayLiveSources(out, obj.getJSONArray("liveSources"), encrypted);
        }
        // 兼容 TVBox 格式 sites / lives
        if (out.sources.length() == 0 && obj.opt("sites") instanceof JSONArray) {
            JSONArray sites = obj.getJSONArray("sites");
            for (int i = 0; i < sites.length(); i++) {
                JSONObject s = sites.optJSONObject(i);
                if (s == null) continue;
                int type = s.optInt("type", 1);
                String api = s.optString("api", "").trim();
                if ((type == 0 || type == 1) && HttpClientHelper.isValidHttpUrl(api)) {
                    JSONObject item = new JSONObject();
                    item.put("name", s.optString("name", "TVBox站"));
                    item.put("url", api);
                    item.put("detail", s.optString("ext", ""));
                    item.put("isAdult", CmsApiHandler.isAdultSource(item.optString("name"), api, false));
                    if (encrypted) item.put("isProtected", true);
                    out.sources.put(item);
                }
            }
        }
        if (out.liveSources.length() == 0 && obj.opt("lives") instanceof JSONArray) {
            JSONArray lives = obj.getJSONArray("lives");
            for (int i = 0; i < lives.length(); i++) {
                JSONObject l = lives.optJSONObject(i);
                if (l == null) continue;
                String url = l.optString("url", "").trim();
                if (HttpClientHelper.isValidHttpUrl(url)) {
                    JSONObject item = new JSONObject();
                    item.put("name", l.optString("name", "直播源"));
                    item.put("url", url);
                    if (encrypted) item.put("isProtected", true);
                    out.liveSources.put(item);
                }
            }
        }
        return out;
    }

    private static void appendArrayVodSources(ParsedSubscription out, JSONArray arr, boolean encrypted) throws Exception {
        for (int i = 0; i < arr.length(); i++) {
            JSONObject s = arr.optJSONObject(i);
            if (s == null) continue;
            String url = s.optString("url", s.optString("baseUrl", "")).trim();
            if (!HttpClientHelper.isValidHttpUrl(url)) continue;
            JSONObject item = new JSONObject();
            String key = s.optString("key", "");
            if (!key.isEmpty()) item.put("key", key);
            item.put("name", s.optString("name", "资源站"));
            item.put("url", url);
            String detail = s.optString("detail", "");
            if (!detail.isEmpty()) item.put("detail", detail);
            boolean isAdult = s.optBoolean("isAdult", false)
                    || CmsApiHandler.isAdultSource(item.optString("name"), url, false);
            item.put("isAdult", isAdult);
            if (encrypted || s.optBoolean("isProtected", false)) {
                item.put("isProtected", true);
            }
            out.sources.put(item);
        }
    }

    private static void appendArrayLiveSources(ParsedSubscription out, JSONArray arr, boolean encrypted) throws Exception {
        for (int i = 0; i < arr.length(); i++) {
            JSONObject l = arr.optJSONObject(i);
            if (l == null) continue;
            String url = l.optString("url", "").trim();
            if (!HttpClientHelper.isValidHttpUrl(url)) continue;
            JSONObject item = new JSONObject();
            item.put("name", l.optString("name", "直播源"));
            item.put("url", url);
            String epg = l.optString("epg", "").trim();
            if (HttpClientHelper.isValidHttpUrl(epg)) item.put("epg", epg);
            if (encrypted || l.optBoolean("isProtected", false)) {
                item.put("isProtected", true);
            }
            out.liveSources.put(item);
        }
    }
}
