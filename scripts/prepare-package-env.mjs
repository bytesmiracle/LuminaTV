#!/usr/bin/env node
/**
 * 打包前清理 app/.env：把密码换成占位符（首次启动时每台机器各自生成），并去掉签名密钥。
 * 用法：node scripts/prepare-package-env.mjs <app 目录>
 * Windows / macOS 打包脚本会自动调用；手动制作 Linux 或便携包时，请先执行本脚本。
 */
import fs from 'node:fs';
import path from 'node:path';

const appDir = process.argv[2];
if (!appDir) {
  console.error('用法：node scripts/prepare-package-env.mjs <app 目录>');
  process.exit(1);
}
// 旧版程序不认识占位符，会把它当成真密码，必须先换成新构建的程序
if (!fs.existsSync(path.join(appDir, '.next', 'server', 'instrumentation.js'))) {
  console.error(`${appDir} 中的程序版本过旧，不支持自动生成初始密码，请先放入最新构建结果`);
  process.exit(1);
}

const file = path.join(appDir, '.env');
const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
const kept = raw
  ? raw
      .split(/\r?\n/)
      .filter((line) => !/^\s*(export\s+)?(PASSWORD|PASSWORD_AUTO_GENERATED|PROXY_SECRET)\s*=/.test(line))
  : [];
fs.writeFileSync(file, ['PASSWORD=auto-generate', ...kept].join('\n').replace(/\n*$/, '\n'));
console.log(`已清理 ${file}`);
