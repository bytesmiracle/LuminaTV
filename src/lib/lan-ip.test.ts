import type os from 'node:os';
import { describe, expect, it } from 'vitest';
import { pickBestLanIpv4 } from './lan-ip';

function netEntry(address: string, internal = false): os.NetworkInterfaceInfo {
  return {
    address,
    netmask: '255.255.255.0',
    family: 'IPv4',
    mac: '00:00:00:00:00:00',
    internal,
    cidr: `${address}/24`,
  };
}

describe('pickBestLanIpv4', () => {
  it('prefers physical Wi-Fi / Ethernet RFC1918 over VMware, Tailscale, WSL, and proxy fake IPs', () => {
    const chosen = pickBestLanIpv4({
      'VMware Network Adapter VMnet8': [netEntry('192.168.139.1')],
      'VMware Network Adapter VMnet1': [netEntry('192.168.66.1')],
      Tailscale: [netEntry('100.94.113.98')],
      'vEthernet (WSL)': [netEntry('172.25.16.1')],
      以太网: [netEntry('169.254.159.244')],
      本地连接: [netEntry('2.0.0.1')],
      WLAN: [netEntry('192.168.31.121')],
    });
    expect(chosen).toBe('192.168.31.121');
  });

  it('prefers wired Ethernet over Wi-Fi when both have valid LAN IPs', () => {
    const chosen = pickBestLanIpv4({
      WLAN: [netEntry('192.168.31.121')],
      以太网: [netEntry('192.168.31.88')],
    });
    expect(chosen).toBe('192.168.31.88');
  });
});
