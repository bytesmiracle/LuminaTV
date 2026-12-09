import { describe, it, expect } from 'vitest';
import {
  ENCRYPTED_SOURCE_FORMAT,
  encryptSourcePayload,
  decryptSourcePayload,
  isEncryptedSourceEnvelope,
  unwrapSourceJson,
} from './source-crypto';

describe('source-crypto', () => {
  it('encrypts and decrypts a source list payload cleanly', () => {
    const sample = {
      name: 'LibreTV-SourceList',
      version: 2,
      sources: [{ key: 'auto_1', name: '测试源', url: 'https://example.com/api.php/provide/vod' }],
      liveSources: [{ name: '测试直播', url: 'https://example.com/live.m3u' }],
    };

    const envelope = encryptSourcePayload(sample, { updatedAt: '2026-12-08T00:00:00Z' });
    expect(envelope.format).toBe(ENCRYPTED_SOURCE_FORMAT);
    expect(isEncryptedSourceEnvelope(envelope)).toBe(true);
    expect(JSON.stringify(envelope)).not.toContain('example.com');

    const decoded = decryptSourcePayload(envelope);
    expect(decoded).toEqual(sample);
    expect(unwrapSourceJson(envelope)).toEqual(sample);
  });

  it('passes through normal plaintext payloads untouched', () => {
    const plain = { name: 'Plain', sources: [] };
    expect(isEncryptedSourceEnvelope(plain)).toBe(false);
    expect(unwrapSourceJson(plain)).toBe(plain);
  });

  it('rejects tampered ciphertext or wrong secret', () => {
    const envelope = encryptSourcePayload({ sources: [{ url: 'https://a.test' }] });
    const tampered = { ...envelope, data: `${envelope.data.slice(0, -2)}AA` };
    expect(() => unwrapSourceJson(tampered)).toThrow('加密订阅校验失败');
    expect(() => unwrapSourceJson(envelope, 'wrong-key')).toThrow('加密订阅校验失败');
  });
});
