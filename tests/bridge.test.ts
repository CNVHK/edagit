import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { detectEasyEdaCli, runEasyEdaDrcCheck } from '../src/bridge/easyeda-cli.js';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));
const run = vi.mocked(execFileSync);
let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edagit-cli-'));
  const exe = path.join(dir, 'lceda-pro.exe');
  vi.stubEnv('EDAGIT_EDA_CLI', exe);
  fs.writeFileSync(exe, '');
  fs.writeFileSync(path.join(dir, 'board.eprj3'), '{}');
  fs.writeFileSync(path.join(dir, 'version'), '4.1.70');
});
afterEach(() => {
  vi.unstubAllEnvs();
  run.mockReset();
  fs.rmSync(dir, { recursive: true, force: true });
});
const ok = (value: unknown) => JSON.stringify({ ok: true, value });

it('refuses a legacy GUI without starting it', () => {
  fs.writeFileSync(path.join(dir, 'version'), '2.2.44.12');
  expect(detectEasyEdaCli()).toMatchObject({ available: false, version: '2.2.44.12' });
  expect(runEasyEdaDrcCheck(dir).executed).toBe(false);
  expect(run).not.toHaveBeenCalled();
});

it('does not invoke DRC on another project or an ambiguous session', () => {
  const match = { path: path.join(dir, 'board.eprj3'), sessionId: 'abc' };
  run.mockReturnValueOnce(ok([{ ...match, path: path.join(dir, 'other.eprj3') }]))
    .mockReturnValueOnce(ok([match, match]));
  expect(runEasyEdaDrcCheck(dir).executed).toBe(false);
  expect(runEasyEdaDrcCheck(dir).executed).toBe(false);
  expect(run.mock.calls.map(call => call[1])).toEqual([['session', 'list'], ['session', 'list']]);
});

it('uses the matching editor and separates clean, failed and unavailable DRC results', () => {
  const sessions = ok([{ path: path.join(dir, 'board.eprj3'), sessionId: 'abc' }]);
  for (const [reply, executed, passed] of [[ok([]), true, true], [ok([{}]), true, false],
    [ok(null), false, false], ['invalid', false, false]] as const) {
    run.mockReturnValueOnce(sessions).mockReturnValueOnce(reply);
    expect(runEasyEdaDrcCheck(dir)).toMatchObject({ executed, passed });
    expect(run.mock.calls.at(-1)?.[1]).toEqual(['invoke', '--session', 'abc',
      '--code', 'return await eda.pcb_Drc.check(true, true);']);
  }
});
