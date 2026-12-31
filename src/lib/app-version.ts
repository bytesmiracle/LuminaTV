/** 光影 · LuminaTV 发行版本号与仓库信息（自动更新引擎与界面共用） */
export const LUMINA_APP_VERSION = '1.2.14';
export const LUMINA_GITHUB_REPO = 'bytesmiracle/LuminaTV';

export function getCurrentAppVersion(): string {
  return (process.env.LUMINA_APP_VERSION || LUMINA_APP_VERSION).trim().replace(/^v/i, '');
}
