import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ResolvedSnapshot {
  dir: string;
  label: string;
  cleanup: () => void;
}

function copyProjectFiles(srcDir: string, destDir: string) {
  fs.mkdirSync(destDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.edagit') {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyProjectFiles(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function checkpointPath(projectDir: string, name: string): string {
  if (!name || name !== name.trim() || /[\\/:*?"<>|\x00-\x1F]|\.$/.test(name)) {
    throw new Error('Invalid checkpoint name. Use a single directory name.');
  }
  return path.join(projectDir, '.edagit', 'checkpoints', name);
}

export function createCheckpoint(projectDir: string, name?: string): { name: string; dir: string } {
  const absProject = path.resolve(projectDir);
  const cpName =
    name?.trim() ||
    `cp-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const cpDir = checkpointPath(absProject, cpName);
  fs.mkdirSync(path.dirname(cpDir), { recursive: true });
  // Exclusive creation protects an earlier baseline, including concurrent requests.
  fs.mkdirSync(cpDir);
  try {
    copyProjectFiles(absProject, cpDir);
  } catch (error) {
    fs.rmSync(cpDir, { recursive: true, force: true });
    throw error;
  }
  return { name: cpName, dir: cpDir };
}

export function listCheckpoints(projectDir: string): string[] {
  const cpRoot = path.join(path.resolve(projectDir), '.edagit', 'checkpoints');
  if (!fs.existsSync(cpRoot)) return [];
  return fs
    .readdirSync(cpRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

function isGitRepo(cwd: string): boolean {
  try {
    execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return true;
  } catch {
    return false;
  }
}

function getGitRoot(cwd: string): string {
  return execFileSync('git', ['rev-parse', '--show-toplevel'], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}

/**
 * Resolve a target specifier into a readable directory:
 * 1. Existing directory path on disk
 * 2. `checkpoint:<name>` inside `<projectDir>/.edagit/checkpoints/<name>`
 * 3. Git ref (`HEAD`, `HEAD~1`, branch, tag, commit sha) materialized via `git ls-tree` + `git show`
 *    into a temporary directory without touching the working tree.
 */
export function resolveSnapshot(specifier: string, projectDir = '.'): ResolvedSnapshot {
  const absProject = path.resolve(projectDir);

  // 1. Checkpoint specifier
  if (specifier.startsWith('checkpoint:')) {
    const cpName = specifier.slice('checkpoint:'.length);
    const cpDir = checkpointPath(absProject, cpName);
    if (!fs.existsSync(cpDir)) {
      throw new Error(`Checkpoint '${cpName}' not found under ${cpDir}`);
    }
    return { dir: cpDir, label: specifier, cleanup: () => {} };
  }

  // 2. Existing directory on disk
  const asPath = path.resolve(specifier);
  if (fs.existsSync(asPath) && fs.statSync(asPath).isDirectory()) {
    return {
      dir: asPath,
      label: path.basename(asPath),
      cleanup: () => {},
    };
  }

  // 3. Git ref (materialized cleanly into a temp dir)
  if (!isGitRepo(absProject)) {
    throw new Error(`'${specifier}' is neither an existing directory nor inside a Git repository.`);
  }

  const gitRoot = getGitRoot(absProject);
  const relProject = path.relative(gitRoot, absProject).replace(/\\/g, '/');
  const treeSpec = relProject ? `${specifier}:${relProject}` : specifier;

  let fileListRaw: string;
  try {
    fileListRaw = execFileSync('git', ['ls-tree', '-r', '-z', '--name-only', '--', treeSpec], {
      cwd: gitRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    throw new Error(
      `Failed to resolve Git ref '${specifier}' for project '${relProject || '.'}': ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edagit-ref-'));
  const relFiles = fileListRaw.split('\0').filter(Boolean);

  for (const relFile of relFiles) {
    const gitObjPath = relProject ? `${specifier}:${relProject}/${relFile}` : `${specifier}:${relFile}`;
    const content = execFileSync('git', ['show', gitObjPath], {
      cwd: gitRoot,
      maxBuffer: 128 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const outPath = path.join(tmpDir, relFile);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, content);
  }

  return {
    dir: tmpDir,
    label: specifier,
    cleanup: () => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

export function getGitVersionTree(projectDir = '.', limit = 20): {
  inGitRepo: boolean;
  graphLines: string[];
  checkpoints: string[];
} {
  const absProject = path.resolve(projectDir);
  const checkpoints = listCheckpoints(absProject);
  if (!isGitRepo(absProject)) {
    return { inGitRepo: false, graphLines: [], checkpoints };
  }

  const gitRoot = getGitRoot(absProject);
  const relProject = path.relative(gitRoot, absProject).replace(/\\/g, '/');
  const args = [
    'log',
    '--graph',
    '--decorate',
    '--date=short',
    '--pretty=format:%h %ad %d %s',
    '--all',
    '-n',
    String(limit),
  ];
  if (relProject) {
    args.push('--', relProject);
  }

  try {
    const out = execFileSync('git', args, {
      cwd: gitRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trimEnd();
    return {
      inGitRepo: true,
      graphLines: out ? out.split(/\r?\n/) : [],
      checkpoints,
    };
  } catch {
    return { inGitRepo: true, graphLines: [], checkpoints };
  }
}
