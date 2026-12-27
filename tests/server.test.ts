import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createWorkbenchServer, parseEprj3Directory } from '../src/index.js';

const REAL_SAMPLE_DIR = path.resolve('projects/edagit_test');
const tempDirs: string[] = [];
const openServers: http.Server[] = [];

function cloneAsGitRepo(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  fs.cpSync(REAL_SAMPLE_DIR, dir, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@edagit.dev'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'edagit-test'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init real eprj3 baseline'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

afterEach(async () => {
  while (openServers.length > 0) {
    const s = openServers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('edagit Desktop Workbench Server (HTTP API)', () => {
  it('serves UI, status, live real-PCB diff, checkpoint, rollback, and undo over HTTP', async () => {
    const repoDir = cloneAsGitRepo('edagit-serve-');

    // Introduce a schematic component mutation (R1 value -> 4.7k) in working tree
    const baseIR = parseEprj3Directory(repoDir);
    const r1 = baseIR.components.get('R1')!;
    const p1Path = path.join(repoDir, 'sch/Schematic1/P1.esch2');
    const maxT = baseIR.files.get('sch/Schematic1/P1.esch2')!.sections.at(-1)!.maxTicket;
    const orig = fs.readFileSync(p1Path, 'utf8').trimEnd();
    const sep = orig.endsWith('|') ? '\n' : '|\n';
    fs.writeFileSync(
      p1Path,
      `${orig}${sep}{"type":"ATTR","ticket":${maxT + 1},"id":"srv_r1_val"}||{"key":"Value","value":"4.7k","parentId":"${r1.recordId}"}|\n`,
      'utf8',
    );

    const server = createWorkbenchServer({ projectDir: repoDir, port: 0 });
    openServers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected TCP address');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. GET /
    const uiRes = await fetch(`${baseUrl}/`);
    expect(uiRes.status).toBe(200);
    const uiHtml = await uiRes.text();
    expect(uiHtml).toContain('edagit Desktop');
    expect(uiHtml).toContain('Commit to');

    // 2. GET /api/status
    const statusRes = await fetch(`${baseUrl}/api/status`);
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as {
      branch: string;
      inGitRepo: boolean;
      commits: Array<{ hash: string; subject: string }>;
    };
    expect(status.branch).toBe('main');
    expect(status.inGitRepo).toBe(true);
    expect(status.commits.length).toBeGreaterThanOrEqual(1);

    // 3. GET /api/diff?base=HEAD&target=WORKTREE
    const diffRes = await fetch(`${baseUrl}/api/diff?base=HEAD&target=WORKTREE`);
    expect(diffRes.status).toBe(200);
    const diffData = (await diffRes.json()) as {
      diff: { summary: { componentsModified: number } };
      svg: string;
      viewBox: { width: number; height: number };
    };
    expect(diffData.diff.summary.componentsModified).toBe(1);
    expect(diffData.svg).toContain('pcb-svg');
    expect(diffData.viewBox.width).toBeGreaterThan(0);

    // 4. POST /api/checkpoint
    const cpRes = await fetch(`${baseUrl}/api/checkpoint`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'before-rb' }),
    });
    expect(cpRes.status).toBe(200);
    const cpData = (await cpRes.json()) as { ok: boolean; checkpoint: { name: string } };
    expect(cpData.ok).toBe(true);
    expect(cpData.checkpoint.name).toBe('before-rb');

    // 5. POST /api/rollback (restore R1)
    const rbRes = await fetch(`${baseUrl}/api/rollback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base: 'HEAD', components: ['R1'] }),
    });
    expect(rbRes.status).toBe(200);
    const rbData = (await rbRes.json()) as { ok: boolean; result: { restoredComponents: string[] } };
    expect(rbData.ok).toBe(true);
    expect(rbData.result.restoredComponents).toContain('R1');
    expect(parseEprj3Directory(repoDir).components.get('R1')?.value).toBe('10K');

    // 6. POST /api/undo (re-apply R1 -> 4.7k)
    const undoRes = await fetch(`${baseUrl}/api/undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(undoRes.status).toBe(200);
    const undoData = (await undoRes.json()) as { ok: boolean; result: { revertedComponents: string[] } };
    expect(undoData.ok).toBe(true);
    expect(undoData.result.revertedComponents).toContain('R1');
    expect(parseEprj3Directory(repoDir).components.get('R1')?.value).toBe('4.7k');

    // 7. GET /api/diff?base=EMPTY&target=HEAD (earliest commit baseline)
    const emptyDiffRes = await fetch(`${baseUrl}/api/diff?base=EMPTY&target=HEAD`);
    expect(emptyDiffRes.status).toBe(200);
    const emptyDiffData = (await emptyDiffRes.json()) as {
      diff: { summary: { componentsAdded: number } };
      svg: string;
    };
    expect(emptyDiffData.diff.summary.componentsAdded).toBeGreaterThanOrEqual(5);
    expect(emptyDiffData.svg).toContain('pcb-svg');

    // 8. GET /api/events (SSE stream returns connected event)
    const ac = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/events`, { signal: ac.signal });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');
    const reader = sseRes.body!.getReader();
    const firstChunk = await reader.read();
    const firstText = new TextDecoder().decode(firstChunk.value);
    expect(firstText).toContain('"type":"connected"');
    const timer = setTimeout(() => ac.abort(), 6000);
    try {
      fs.appendFileSync(path.join(repoDir, 'panel/Panel1.epan2'), '\n');
      let data = firstText;
      while (!data.includes('"type":"changed"')) {
        const next = await reader.read();
        if (next.done) throw new Error('SSE closed before the save event');
        data += new TextDecoder().decode(next.value);
      }
      expect(data).toContain('"type":"changed"');
    } finally {
      clearTimeout(timer);
      ac.abort();
    }
  }, 20000);
});
