import { describe, it, expect } from 'vitest';
import { buildDownloadCandidates, detectInstallTarget, expectedAssetName, isNewerVersion } from './auto-updater';

describe('auto-updater', () => {
  it('compares semantic versions accurately', () => {
    expect(isNewerVersion('v1.2.0', '1.1.0')).toBe(true);
    expect(isNewerVersion('1.1.1', '1.1.0')).toBe(true);
    expect(isNewerVersion('2.0.0', '1.9.9')).toBe(true);
    expect(isNewerVersion('v1.1.0', '1.1.0')).toBe(false);
    expect(isNewerVersion('1.0.9', '1.1.0')).toBe(false);
  });

  it('picks the right platform release asset', () => {
    expect(expectedAssetName('darwin')).toBe('LuminaTV-macOS-arm64.dmg');
    expect(expectedAssetName('win32')).toBe('LuminaTV-Setup-Windows-x64.exe');
    expect(expectedAssetName('linux')).toBe('LuminaTV-Linux-Deploy.tar.gz');
  });

  it('builds GitHub mirror fallback candidates for release downloads', () => {
    const raw = 'https://github.com/bytesmiracle/LuminaTV/releases/download/v1.2.11/LuminaTV-Setup-Windows-x64.exe';
    const list = buildDownloadCandidates(raw);
    expect(list[0]).toBe(raw);
    expect(list.some((u) => u.startsWith('https://gh-proxy.com/https://github.com/'))).toBe(true);
    expect(buildDownloadCandidates('https://cdn.example.com/app.dmg')).toEqual(['https://cdn.example.com/app.dmg']);
  });

  it('detects dev environment cleanly without falsely enabling self-update', () => {
    const t = detectInstallTarget('/tmp/nonexistent-dev-dir', 'darwin');
    expect(t.kind).toBe('dev');
    expect(t.canSelfUpdate).toBe(false);
  });
});
