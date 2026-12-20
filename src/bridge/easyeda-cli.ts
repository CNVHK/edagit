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

export interface EasyEdaDrcResult {
  executed: boolean;
  passed: boolean;
  errorCount: number;
  summary: string;
  raw?: unknown;
}

/**
 * Trigger an online PCB DRC check through the installed EasyEDA Pro / LCEDA Pro CLI.
 * Gracefully degrades when the CLI is missing or no active editor session is running.
 */
export function runEasyEdaDrcCheck(_projectDir: string): EasyEdaDrcResult {
  const cli = detectEasyEdaCli();
  if (!cli.available || !cli.executable) {
    return {
      executed: false,
      passed: false,
      errorCount: 0,
      summary: 'EasyEDA Pro CLI not installed (offline mode).',
    };
  }

  const res = runEasyEdaCli(['invoke', 'eda.pcb_Drc.check', 'true', 'true']);
  const trimmed = res.stdout.trim();
  if (!res.ok || !trimmed) {
    return {
      executed: false,
      passed: false,
      errorCount: 0,
      summary:
        'EasyEDA Pro CLI detected, but no active editor session responded (start EasyEDA Pro with project open to run online DRC).',
    };
  }

  try {
    const parsed = JSON.parse(trimmed) as { ok?: boolean; value?: unknown };
    if (!parsed.ok) {
      return {
        executed: false,
        passed: false,
        errorCount: 0,
        summary:
          'EasyEDA Pro CLI detected, but no active editor session responded (start EasyEDA Pro with project open to run online DRC).',
        raw: parsed,
      };
    }

    const val = parsed.value;
    if (Array.isArray(val)) {
      return {
        executed: true,
        passed: val.length === 0,
        errorCount: val.length,
        summary: val.length === 0 ? 'Online DRC passed (0 errors).' : `Online DRC reported ${val.length} issue(s).`,
        raw: val,
      };
    }
    const passed = val === true || val === 0;
    return {
      executed: true,
      passed,
      errorCount: passed ? 0 : 1,
      summary: passed ? 'Online DRC passed (0 errors).' : 'Online DRC reported error(s).',
      raw: val,
    };
  } catch {
    return {
      executed: false,
      passed: false,
      errorCount: 0,
      summary:
        'EasyEDA Pro CLI detected, but no active editor session responded (start EasyEDA Pro with project open to run online DRC).',
    };
  }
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
