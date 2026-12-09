import os from 'node:os';
import { NextResponse } from 'next/server';

export const runtime = 'nodejs';

function detectLanIpv4(): string | null {
  const nets = os.networkInterfaces();
  const candidates: string[] = [];
  for (const list of Object.values(nets)) {
    for (const info of list || []) {
      if (info.family === 'IPv4' && !info.internal) {
        candidates.push(info.address);
      }
    }
  }
  // 优先局域网 192.168 / 10. / 172.16-31 地址，避免优先选到虚拟网卡
  return (
    candidates.find((ip) => ip.startsWith('192.168.')) ??
    candidates.find((ip) => ip.startsWith('10.')) ??
    candidates[0] ??
    null
  );
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const port = url.port || process.env.PORT || '2026';
  return NextResponse.json({
    lanIp: detectLanIpv4(),
    port,
  });
}
