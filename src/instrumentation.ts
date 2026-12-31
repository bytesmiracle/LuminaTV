/** Next 启动钩子：在处理第一个请求之前完成 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { installPeerStamp } = await import('./lib/local-request');
    const { ensureInitialPassword } = await import('./lib/initial-password');
    installPeerStamp();
    await ensureInitialPassword();
  }
}
