import crypto from 'node:crypto';
import { AUTO_PASSWORD } from './auth';
import { updateEnvFile } from './env-file';

export { AUTO_PASSWORD };

/** 去掉易混淆的 0/O、1/l/I，方便手工输入 */
const ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const LENGTH = 12;

/**
 * 安装包里只放占位符 PASSWORD=auto-generate，首次启动时为每台机器生成随机密码并写回 .env。
 * 用户已设置过密码（包括升级保留的旧配置）时不做任何改动。
 */
export async function ensureInitialPassword(): Promise<void> {
  if ((process.env.PASSWORD || '').trim() !== AUTO_PASSWORD) return;
  const password = Array.from({ length: LENGTH }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
  process.env.PASSWORD = password;
  process.env.PASSWORD_AUTO_GENERATED = '1';
  const saved = await updateEnvFile({ PASSWORD: password, PASSWORD_AUTO_GENERATED: '1' });
  console.log(
    saved
      ? '[LuminaTV] 已生成初始密码并写入 .env，请在本机打开「设置」查看'
      : '[LuminaTV] 已生成初始密码，但 .env 不可写，重启后会重新生成；请在本机打开「设置」查看'
  );
}

export function isInitialPasswordActive(): boolean {
  return process.env.PASSWORD_AUTO_GENERATED === '1';
}
