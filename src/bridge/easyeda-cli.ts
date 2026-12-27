import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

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
  const override = process.env.EDAGIT_EDA_CLI?.trim();
  let executable = override;
  for (const candidate of CANDIDATES) {
    if (executable) break;
    executable = findBinaryInPath(candidate);
  }
  if (!executable || !fs.statSync(executable, { throwIfNoEntry: false })?.isFile()) {
    return { available: false };
  }
  // Old desktop releases launch the GUI even for CLI probes.
  const versionFile = path.join(path.dirname(executable), 'version');
  let version: string | undefined;
  try {
    if (fs.statSync(versionFile).isFile()) {
      version = fs.readFileSync(versionFile, 'utf8').trim().match(/^\d+\.\d+\.\d+(?:\.\d+)?/)?.[0];
    }
  } catch {
    // Not all platforms ship a version file.
  }
  const [major = 0, minor = 0, patch = 0] = version?.split('.').map(Number) ?? [];
  const outdated = version && (major < 4 || (major === 4 && (minor < 1 || (minor === 1 && patch < 70))));
  return { available: !outdated, executable, version };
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
export function runEasyEdaDrcCheck(projectDir: string): EasyEdaDrcResult {
  const skip = (summary: string): EasyEdaDrcResult => ({
    executed: false, passed: false, errorCount: 0, summary,
  });
  const cli = detectEasyEdaCli();
  if (!cli.available) return skip('EasyEDA Pro CLI v4.1.70+ unavailable.');
  const files = fs.readdirSync(projectDir).filter(file => file.toLowerCase().endsWith('.eprj3'));
  if (files.length !== 1) return skip('DRC requires a single .eprj3 project file.');
  const project = path.resolve(projectDir, files[0]!);
  const query = (args: string[]): unknown => {
    const result = runEasyEdaCli(args);
    if (!result.ok) return undefined;
    const response = JSON.parse(result.stdout) as { ok?: boolean; value?: unknown };
    return response?.ok === true ? response.value : undefined;
  };
  try {
    const sessions = query(['session', 'list']);
    if (!Array.isArray(sessions)) return skip('Unable to list editor sessions.');
    const matches = sessions.filter(s =>
      typeof s?.path === 'string' && path.relative(project, s.path) === '' && s.sessionId,
    );
    if (matches.length !== 1) {
      return skip('Open the target .eprj3 in exactly one session and activate its PCB. Git snapshots cannot use live DRC.');
    }
    const issues = query(['invoke', '--session', String(matches[0].sessionId),
      '--code', 'return await eda.pcb_Drc.check(true, true);']);
    if (!Array.isArray(issues)) return skip('No detailed DRC result. Activate the PCB in the target editor.');
    return {
      executed: true,
      passed: issues.length === 0,
      errorCount: issues.length,
      summary: issues.length === 0 ? 'Online DRC passed (0 errors).' : `Online DRC reported ${issues.length} issue(s).`,
      raw: issues,
    };
  } catch {
    return skip('Invalid EasyEDA CLI response. Check the active PCB session.');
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
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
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
