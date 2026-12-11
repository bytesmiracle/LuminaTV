import os from 'node:os';

const VIRTUAL_IFACE_RE =
  /vmware|vmnet|virtualbox|vbox|hyper-v|vethernet|wsl|docker|^br-|^veth|^virbr|tailscale|zerotier|wireguard|wintun|openvpn|^tun|^tap|^utun|^wg\d*|clash|mihomo|sing-box|nekoray|npcap|hamachi|radmin|bluetooth|蓝牙|isatap|teredo|6to4|awdl|llw|loopback/i;

export function scoreLanCandidate(ifaceName: string, ip: string): number {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return -1;
  const [a, b] = parts;
  if (a === 127 || (a === 169 && b === 254) || a === 0) return -1;
  // 排除 100.64.0.0/10（CGNAT / Tailscale 虚拟网段）与虚拟/VPN 网卡
  if (a === 100 && b >= 64 && b <= 127) return -1;
  if (VIRTUAL_IFACE_RE.test(ifaceName.trim())) return -1;

  let subnetScore = -1;
  if (a === 192 && b === 168) subnetScore = 300;
  else if (a === 10) subnetScore = 200;
  else if (a === 172 && b >= 16 && b <= 31) subnetScore = 150;
  if (subnetScore < 0) return -1;

  const low = ifaceName.trim().toLowerCase();
  let ifaceScore = 0;
  if (/以太网|ethernet|^eth|^enp|^eno|^ens/.test(low)) ifaceScore = 1200;
  else if (/wlan|wi-fi|wifi|wireless|无线|^wlp/.test(low)) ifaceScore = 1100;
  else if (/^en\d+$/.test(low)) ifaceScore = 1150;

  return ifaceScore + subnetScore;
}

export function pickBestLanIpv4(nets: NodeJS.Dict<os.NetworkInterfaceInfo[]>): string | null {
  let bestIp: string | null = null;
  let bestScore = -1;
  for (const [ifaceName, list] of Object.entries(nets)) {
    for (const info of list || []) {
      if (info.family === 'IPv4' && !info.internal) {
        const score = scoreLanCandidate(ifaceName, info.address);
        if (score > bestScore) {
          bestScore = score;
          bestIp = info.address;
        }
      }
    }
  }
  return bestIp;
}
