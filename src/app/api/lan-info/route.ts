import os from 'node:os';
import { NextResponse } from 'next/server';
import { pickBestLanIpv4 } from '@/lib/lan-ip';

export const runtime = 'nodejs';

export async function GET(req: Request) {
  const url = new URL(req.url);
  const port = url.port || process.env.PORT || '2026';
  return NextResponse.json({
    lanIp: pickBestLanIpv4(os.networkInterfaces()),
    port,
  });
}
