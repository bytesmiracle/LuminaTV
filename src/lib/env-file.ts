import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * 更新 .env 中的若干键（值为 null 表示删除），其余内容原样保留。
 * 优先使用启动器透传的 LUMINA_ENV_FILE，回退至当前工作目录 .env；不可写时返回 false。
 */
export async function updateEnvFile(updates: Record<string, string | null>): Promise<boolean> {
  const envPath = (process.env.LUMINA_ENV_FILE || '').trim() || path.join(process.cwd(), '.env');
  try {
    const content = await fs.readFile(envPath, 'utf8').catch(() => '');
    const pending = new Map(Object.entries(updates));
    const format = (key: string, value: string) =>
      `${key}=${/[\s#"']/.test(value) ? JSON.stringify(value) : value}`;

    const lines: string[] = [];
    for (const line of content ? content.split(/\r?\n/) : []) {
      const key = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/.exec(line)?.[1];
      if (!key || !(key in updates)) {
        lines.push(line);
        continue;
      }
      const value = updates[key];
      if (value !== null) lines.push(format(key, value));
      pending.delete(key);
    }
    for (const [key, value] of pending) {
      if (value !== null) lines.unshift(format(key, value));
    }
    await fs.writeFile(envPath, lines.join('\n').replace(/\n*$/, '\n'), 'utf8');
    return true;
  } catch {
    return false;
  }
}
