import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error 純 JS 模組
import { runUpdate, zipUrlFor } from '../scripts/updater.mjs';

describe('一鍵更新：私人 repo 金鑰', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules(); });

  it('沒有金鑰：照舊用公開網址、不帶 Authorization', async () => {
    const calls: [string, RequestInit | undefined][] = [];
    vi.stubGlobal('fetch', async (u: string, o?: RequestInit) => { calls.push([u, o]); return new Response("export const APP_VERSION = '2099-01-01a 版';"); });
    vi.stubEnv('GITHUB_TOKEN', '');
    const { latestVersion } = await import('../src/lib/updater');
    expect(await latestVersion(1_000_000)).toBe('2099-01-01a 版');
    expect(calls[0][0]).toContain('raw.githubusercontent.com');
    expect(JSON.stringify(calls[0][1] ?? {})).not.toContain('Authorization');
    expect(zipUrlFor('')).toContain('codeload.github.com');
  });

  it('有金鑰：查版本走 GitHub API 並帶金鑰', async () => {
    const calls: [string, RequestInit | undefined][] = [];
    vi.stubGlobal('fetch', async (u: string, o?: RequestInit) => { calls.push([u, o]); return new Response("export const APP_VERSION = '2099-01-02a 版';"); });
    vi.stubEnv('GITHUB_TOKEN', ' tok123 ');
    const { latestVersion } = await import('../src/lib/updater');
    expect(await latestVersion(2_000_000)).toBe('2099-01-02a 版');
    expect(calls[0][0]).toContain('api.github.com/repos/istevenyu-debug/TICCseating2026/contents/src/lib/version.ts');
    expect((calls[0][1]?.headers as Record<string, string>).Authorization).toBe('Bearer tok123');
    expect(zipUrlFor('x')).toBe('https://api.github.com/repos/istevenyu-debug/TICCseating2026/zipball/main');
  });

  it('有金鑰：下載帶金鑰；被拒時不停站、寫清楚原因', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'upd-'));
    try {
      const seen: [string, RequestInit | undefined][] = [];
      const stopWeb = vi.fn(); const startWeb = vi.fn();
      await expect(runUpdate({ root, stopWeb, startWeb, setStatus: () => {}, token: ' tok9 ', fetchImpl: async (u: string, o?: RequestInit) => { seen.push([u, o]); return new Response('', { status: 404 }); } }))
        .rejects.toThrow(/GITHUB_TOKEN/);
      expect(seen[0][0]).toContain('api.github.com/repos/istevenyu-debug/TICCseating2026/zipball/main');
      expect((seen[0][1]?.headers as Record<string, string>).Authorization).toBe('Bearer tok9');
      expect(stopWeb).not.toHaveBeenCalled();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('沒有金鑰但 repo 已私人（404）：提示加金鑰', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'upd-'));
    try {
      const stopWeb = vi.fn();
      await expect(runUpdate({ root, stopWeb, startWeb: vi.fn(), setStatus: () => {}, fetchImpl: async () => new Response('', { status: 404 }) }))
        .rejects.toThrow(/加 GITHUB_TOKEN/);
      expect(stopWeb).not.toHaveBeenCalled();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
