import { execFileSync } from 'node:child_process';

export interface EasyEdaCliInfo {
  available: boolean;
  executable?: string;
  version?: string;
}

const CANDIDATES =
  process.platform === 'win32'
    ? ['lceda-pro.exe', 'easyeda-pro.exe', 'lceda-pro', 'easyeda-pro']
    : ['lceda-pro', 'easyeda-pro'];

function findBinaryInPath(bin: string): string | undefined {
  const locator = process.platform === 'win32' ? 'where.exe' : 'which';
  try {
    const out = execFileSync(locator, [bin], {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const firstLine = out.split(/\r?\n/)[0]?.trim();
    return firstLine || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Detect installed EasyEDA Pro / LCEDA Pro CLI executable on the host machine.
 * Gracefully degrades to `{ available: false }` in headless CI containers.
 */
export function detectEasyEdaCli(): EasyEdaCliInfo {
  for (const bin of CANDIDATES) {
    const resolved = findBinaryInPath(bin);
    if (resolved) {
      return {
        available: true,
        executable: resolved,
      };
    }
  }
  return { available: false };
}

export function runEasyEdaCli(args: string[]): { ok: boolean; stdout: string; stderr: string } {
  const cli = detectEasyEdaCli();
  if (!cli.available || !cli.executable) {
    return {
      ok: false,
      stdout: '',
      stderr: 'EasyEDA Pro CLI (lceda-pro / easyeda-pro) is not installed or not in PATH.',
    };
  }
  try {
    const stdout = execFileSync(cli.executable, args, {
      encoding: 'utf8',
      timeout: 30000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, stdout, stderr: '' };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? e.message ?? String(err),
    };
  }
}
