import crypto from 'node:crypto';

export const ENCRYPTED_SOURCE_FORMAT = 'LuminaTV-Encrypted-SourceList';
export const ENCRYPTED_SOURCE_VERSION = 1;

export interface EncryptedSourceEnvelope {
  format: typeof ENCRYPTED_SOURCE_FORMAT;
  version: number;
  alg: 'aes-256-gcm';
  iv: string;
  tag: string;
  data: string;
  updatedAt?: string;
}

/**
 * 派生 32 字节 AES-256 密钥：
 * - 仅在 Node 服务端与巡检脚本侧运行，不打入浏览器前端 bundle；
 * - 支持通过环境变量 LUMINA_SOURCE_KEY 覆写私有密钥（GitHub Actions Secrets 与自托管实例可配成一致）。
 */
function deriveKey(customSecret?: string): Buffer {
  const override = (customSecret ?? process.env.LUMINA_SOURCE_KEY ?? '').trim();
  const seed = override || [
    'LuminaTV',
    'bytesmiracle',
    'SourceVault',
    '2026',
    'v1-gcm-shield',
  ].join('::');
  return crypto.createHash('sha256').update(seed, 'utf8').digest();
}

export function isEncryptedSourceEnvelope(raw: unknown): raw is EncryptedSourceEnvelope {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const o = raw as Record<string, unknown>;
  return (
    o.format === ENCRYPTED_SOURCE_FORMAT &&
    o.alg === 'aes-256-gcm' &&
    typeof o.iv === 'string' &&
    typeof o.tag === 'string' &&
    typeof o.data === 'string'
  );
}

export function encryptSourcePayload(
  payload: unknown,
  options?: { secret?: string; updatedAt?: string }
): EncryptedSourceEnvelope {
  const key = deriveKey(options?.secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(ENCRYPTED_SOURCE_FORMAT, 'utf8'));
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    format: ENCRYPTED_SOURCE_FORMAT,
    version: ENCRYPTED_SOURCE_VERSION,
    alg: 'aes-256-gcm',
    iv: iv.toString('base64url'),
    tag: tag.toString('base64url'),
    data: encrypted.toString('base64url'),
    ...(options?.updatedAt ? { updatedAt: options.updatedAt } : {}),
  };
}

export function decryptSourcePayload(
  envelope: EncryptedSourceEnvelope,
  secret?: string
): unknown {
  const key = deriveKey(secret);
  const iv = Buffer.from(envelope.iv, 'base64url');
  const tag = Buffer.from(envelope.tag, 'base64url');
  const data = Buffer.from(envelope.data, 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(ENCRYPTED_SOURCE_FORMAT, 'utf8'));
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
  return JSON.parse(decrypted.toString('utf8'));
}

/**
 * 若远程订阅是 LuminaTV 专属加密信封，则透明解密返回明文 JSON 对象；
 * 普通第三方明文订阅原样透传，保证完全向后兼容。
 */
export function unwrapSourceJson(raw: unknown, secret?: string): unknown {
  if (!isEncryptedSourceEnvelope(raw)) return raw;
  try {
    return decryptSourcePayload(raw, secret);
  } catch {
    throw new Error('加密订阅校验失败：密钥不匹配或内容已被篡改');
  }
}
