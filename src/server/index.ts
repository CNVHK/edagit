import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { parseEprj3Directory } from '../parser/eprj3.js';
import { diffCircuits } from '../diff/engine.js';
import { loadGuardPolicy } from '../guard/policy.js';
import { evaluateGuard } from '../guard/engine.js';
import {
  listUndoHistory,
  parseRollbackDomain,
  performScopedRollback,
  undoLastRollback,
} from '../rollback/engine.js';
import {
  createCheckpoint,
  getGitVersionTree,
  resolveSnapshot,
} from '../vcs/git.js';
import { renderRealPcbSvg, renderRealSchematicSvg } from '../report/html.js';
import { detectEasyEdaCli } from '../bridge/easyeda-cli.js';
import { renderDesktopWorkbenchHtml } from './ui.js';
import type { CircuitIR, GuardPolicy, RollbackScope } from '../types.js';

function createEmptyIR(label: string): CircuitIR {
  return {
    rootDir: label,
    projectName: label,
    components: new Map(),
    nets: new Map(),
    rules: new Map(),
    pcb: {
      outlines: new Map(),
      tracks: new Map(),
      vias: new Map(),
      pads: new Map(),
      pours: new Map(),
      keepouts: new Map(),
      cutouts: new Map(),
      silks: new Map(),
      teardrops: new Map(),
      footprints: new Map(),
      layers: new Map(),
      stackup: new Map(),
      boards: [],
    },
    schematic: {
      wires: new Map(),
    },
    panel: {
      files: new Map(),
    },
    files: new Map(),
    diagnostics: [],
  };
}

export interface ServeOptions {
  projectDir: string;
  policyPath?: string;
  port?: number;
  host?: string;
}

interface CommitEntry {
  hash: string;
  date: string;
  refs: string;
  subject: string;
}

function getCurrentBranch(projectDir: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: path.resolve(projectDir),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'local';
  }
}

function getStructuredCommits(projectDir: string, limit = 30): CommitEntry[] {
  const absProject = path.resolve(projectDir);
  try {
    const gitRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: absProject,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const relProject = path.relative(gitRoot, absProject).replace(/\\/g, '/');
    const args = [
      'log',
      '--date=short',
      '--pretty=format:%h\t%ad\t%D\t%s',
      '-n',
      String(limit),
    ];
    if (relProject) args.push('--', relProject);
    const out = execFileSync('git', args, {
      cwd: gitRoot,
      encoding: 'utf8',
      maxBuffer: 128 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!out) return [];
    return out.split(/\r?\n/).map((line) => {
      const [hash = '', date = '', refs = '', ...rest] = line.split('\t');
      return { hash, date, refs, subject: rest.join('\t') };
    });
  } catch {
    return [];
  }
}

function commitProjectChanges(
  projectDir: string,
  message: string,
): { commitHash: string; message: string } {
  const absProject = path.resolve(projectDir);
  const gitRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    cwd: absProject,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  const relProject = path.relative(gitRoot, absProject).replace(/\\/g, '/') || '.';

  execFileSync('git', ['add', '--', relProject], {
    cwd: gitRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  execFileSync('git', ['commit', '-m', message], {
    cwd: gitRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const commitHash = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
    cwd: gitRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  return { commitHash, message };
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw) as Record<string, unknown>);
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, data: unknown) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(body);
}

function computeProjectFingerprint(absProject: string): string {
  const entries: string[] = [];
  const walk = (dir: string) => {
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const it of items) {
      if (it.name === '.git' || it.name === 'node_modules' || it.name === '.edagit') continue;
      const full = path.join(dir, it.name);
      if (it.isDirectory()) {
        walk(full);
      } else if (
        it.name.endsWith('.esch2') ||
        it.name.endsWith('.epcb2') ||
        it.name.endsWith('.epan2') ||
        it.name.endsWith('.ecfg') ||
        it.name.endsWith('.eprj3') ||
        it.name === 'eda-guard.yaml'
      ) {
        try {
          const st = fs.statSync(full);
          const rel = path.relative(absProject, full).replace(/\\/g, '/');
          entries.push(`${rel}:${st.mtimeMs}:${st.size}`);
        } catch {
          // ignore transient save errors
        }
      }
    }
  };
  walk(absProject);
  // Include .git/HEAD mtime if present
  try {
    const gitHead = path.join(absProject, '.git', 'HEAD');
    if (fs.existsSync(gitHead)) {
      const st = fs.statSync(gitHead);
      entries.push(`.git/HEAD:${st.mtimeMs}:${st.size}`);
    }
  } catch {
    // ignore
  }
  entries.sort();
  return entries.join('|');
}

export function createWorkbenchServer(options: ServeOptions): http.Server {
  const absProject = path.resolve(options.projectDir);
  const defaultPolicy =
    options.policyPath ?? path.join(absProject, 'eda-guard.yaml');

  let revision = 0;
  let lastFingerprint = computeProjectFingerprint(absProject);
  const sseClients = new Set<http.ServerResponse>();
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;

  const checkAndBroadcast = () => {
    const next = computeProjectFingerprint(absProject);
    if (next === lastFingerprint) return;
    lastFingerprint = next;
    revision += 1;
    const payload = `data: ${JSON.stringify({ type: 'changed', revision })}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  const cachedCli = detectEasyEdaCli();
  const baseIRCache = new Map<string, CircuitIR>();
  const worktreeIRCache = new Map<string, CircuitIR>();

  const setBoundedCache = (cache: Map<string, CircuitIR>, key: string, val: CircuitIR, max = 6) => {
    if (cache.has(key)) cache.delete(key);
    cache.set(key, val);
    if (cache.size > max) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  };

  const resolveGitSha = (spec: string): string | undefined => {
    try {
      return execFileSync('git', ['rev-parse', '--verify', `${spec}^{commit}`], {
        cwd: absProject,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      return undefined;
    }
  };

  const parseWithRetry = async (
    dir: string,
    opts?: { boardFile?: string },
    retries = 4,
  ): Promise<CircuitIR> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return parseEprj3Directory(dir, opts);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code;
        const msg = err instanceof Error ? err.message : String(err);
        const isTransient =
          code === 'EBUSY' ||
          code === 'EPERM' ||
          code === 'ENOENT' ||
          code === 'EACCES' ||
          /EBUSY|EPERM|ENOENT|EACCES/i.test(msg);
        if (!isTransient || attempt >= retries) throw err;
        await new Promise((r) => setTimeout(r, 180 * (attempt + 1)));
      }
    }
  };

  let watcher: fs.FSWatcher | undefined;
  try {
    watcher = fs.watch(absProject, { recursive: true }, () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(checkAndBroadcast, 650);
    });
    watcher.on('error', () => {
      // Fallback interval still handles polling
    });
  } catch {
    // recursive watch may be unsupported on some platforms
  }

  const pollTimer = setInterval(checkAndBroadcast, 1500);
  if (typeof pollTimer.unref === 'function') pollTimer.unref();

  const loadOptionalPolicy = (): GuardPolicy | undefined => {
    if (!options.policyPath && !fs.existsSync(defaultPolicy)) return undefined;
    const loaded = loadGuardPolicy(defaultPolicy);
    if (!loaded.policy) throw new Error(loaded.error);
    return loaded.policy;
  };

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    const pathname = url.pathname;

    try {
      // Serve main GitHub Desktop-style PCB Workbench UI
      if (req.method === 'GET' && pathname === '/') {
        const html = renderDesktopWorkbenchHtml(path.basename(absProject));
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
        });
        res.end(html);
        return;
      }

      // GET /api/events — Server-Sent Events for live auto-refresh on save
      if (req.method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'Access-Control-Allow-Origin': '*',
        });
        res.write(`data: ${JSON.stringify({ type: 'connected', revision })}\n\n`);
        sseClients.add(res);
        req.on('close', () => {
          sseClients.delete(res);
        });
        return;
      }

      // GET /api/status — project metadata, branch, commits, checkpoints, undo stack, CLI status
      if (req.method === 'GET' && pathname === '/api/status') {
        const tree = getGitVersionTree(absProject, 30);
        const commits = getStructuredCommits(absProject, 30);
        const undos = listUndoHistory(absProject);
        const policy = loadOptionalPolicy();
        const cli = cachedCli;
        const boards: string[] = [];
        const walkBoards = (dir: string) => {
          try {
            for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
              if (ent.name === '.git' || ent.name === 'node_modules' || ent.name === '.edagit') continue;
              const full = path.join(dir, ent.name);
              if (ent.isDirectory()) walkBoards(full);
              else if (ent.name.endsWith('.epcb2')) {
                boards.push(path.relative(absProject, full).replace(/\\/g, '/'));
              }
            }
          } catch {
            // ignore
          }
        };
        walkBoards(absProject);
        const rankBoard = (b: string) => {
          const lower = b.toLowerCase();
          if (/^pcb\/[^/]+\.epcb2$/i.test(lower)) return 0;
          if (lower.startsWith('pcb/')) return 1;
          if (lower.includes('snapshot') || lower.includes('backup') || lower.includes('evidence')) return 3;
          return 2;
        };
        boards.sort((a, b) => rankBoard(a) - rankBoard(b) || a.localeCompare(b));
        sendJson(res, 200, {
          projectName: path.basename(absProject),
          projectDir: absProject,
          branch: getCurrentBranch(absProject),
          inGitRepo: tree.inGitRepo,
          commits,
          checkpoints: tree.checkpoints,
          undos,
          boards,
          hasPolicy: Boolean(policy),
          lockedModules: policy?.lockedModules ?? [],
          easyedaCli: cli,
        });
        return;
      }

      // GET /api/diff?base=HEAD&target=WORKTREE&board=pcb/PCB1.epcb2
      if (req.method === 'GET' && pathname === '/api/diff') {
        const baseSpec = url.searchParams.get('base') || 'HEAD';
        const targetSpec = url.searchParams.get('target') || 'WORKTREE';
        const boardParam = url.searchParams.get('board') || undefined;
        const resolvedTargetSpec = targetSpec === 'WORKTREE' ? absProject : targetSpec;

        let baseSnap: ReturnType<typeof resolveSnapshot> | undefined;
        let targetSnap: ReturnType<typeof resolveSnapshot> | undefined;
        try {
          let baseIR: CircuitIR;
          if (baseSpec === 'EMPTY') {
            baseIR = createEmptyIR('EMPTY');
          } else {
            const baseSha = resolveGitSha(baseSpec);
            const baseCacheKey = baseSha ? `${baseSha}|${boardParam ?? ''}` : undefined;
            const cachedBase = baseCacheKey ? baseIRCache.get(baseCacheKey) : undefined;
            if (cachedBase) {
              baseIR = cachedBase;
            } else {
              try {
                baseSnap = resolveSnapshot(baseSpec, absProject);
                baseIR = await parseWithRetry(baseSnap.dir, { boardFile: boardParam });
                if (baseCacheKey) setBoundedCache(baseIRCache, baseCacheKey, baseIR, 8);
              } catch (err) {
                if (baseSpec.endsWith('~1')) {
                  baseIR = createEmptyIR(baseSpec);
                } else {
                  throw err;
                }
              }
            }
          }

          let targetIR: CircuitIR;
          if (targetSpec === 'WORKTREE') {
            const fp = computeProjectFingerprint(absProject);
            const wtKey = `${fp}|${boardParam ?? ''}`;
            const cachedWt = worktreeIRCache.get(wtKey);
            if (cachedWt) {
              targetIR = cachedWt;
            } else {
              targetIR = await parseWithRetry(absProject, { boardFile: boardParam });
              setBoundedCache(worktreeIRCache, wtKey, targetIR, 4);
            }
          } else {
            const targetSha = resolveGitSha(targetSpec);
            const targetCacheKey = targetSha ? `${targetSha}|${boardParam ?? ''}` : undefined;
            const cachedTarget = targetCacheKey ? baseIRCache.get(targetCacheKey) : undefined;
            if (cachedTarget) {
              targetIR = cachedTarget;
            } else {
              targetSnap = resolveSnapshot(resolvedTargetSpec, absProject);
              targetIR = await parseWithRetry(targetSnap.dir, { boardFile: boardParam });
              if (targetCacheKey) setBoundedCache(baseIRCache, targetCacheKey, targetIR, 8);
            }
          }
          const diff = diffCircuits(baseIR, targetIR, {
            baseLabel: baseSpec,
            targetLabel: targetSpec,
          });
          const policy = loadOptionalPolicy();
          const guard = policy
            ? evaluateGuard(baseIR, targetIR, policy, {
                baseRefLabel: baseSpec,
                targetRefLabel: targetSpec,
              })
            : undefined;
          const { svg, viewBox } = renderRealPcbSvg(baseIR, targetIR, diff, {
            boardFile: boardParam,
          });
          const schRender = renderRealSchematicSvg(baseIR, targetIR, diff, {
            sheetFile: url.searchParams.get('sheet') || undefined,
          });
          const netSheets = new Map<string, string>();
          for (const ir of [targetIR, baseIR]) for (const w of ir.schematic.wires.values()) {
            if (w.netName && !netSheets.has(w.netName)) netSheets.set(w.netName, w.filePath);
          }

          sendJson(res, 200, {
            base: baseSpec,
            target: targetSpec,
            diff,
            guard: guard
              ? {
                  passed: guard.passed,
                  violations: guard.violations,
                  suggestedCommands: guard.suggestedCommands,
                }
              : null,
            svg,
            viewBox,
            schSvg: schRender.svg,
            schViewBox: schRender.viewBox,
            sheetBox: schRender.sheetBox,
            sheets: schRender.sheets,
            selectedSheet: schRender.file,
            missingSymbols: schRender.unresolved,
            netSheets: [...netSheets],
          });
        } finally {
          baseSnap?.cleanup();
          targetSnap?.cleanup();
        }
        return;
      }

      // POST /api/checkpoint
      if (req.method === 'POST' && pathname === '/api/checkpoint') {
        const body = await readJsonBody(req);
        const name = typeof body.name === 'string' ? body.name : undefined;
        const cp = createCheckpoint(absProject, name);
        sendJson(res, 200, { ok: true, checkpoint: cp });
        return;
      }

      // POST /api/rollback
      if (req.method === 'POST' && pathname === '/api/rollback') {
        const body = await readJsonBody(req);
        const baseSpec = typeof body.base === 'string' ? body.base : 'HEAD';
        const policy = loadOptionalPolicy();
        const scope: RollbackScope = {
          module: typeof body.module === 'string' ? body.module : undefined,
          components: Array.isArray(body.components) ? body.components.map(String) : undefined,
          nets: Array.isArray(body.nets) ? body.nets.map(String) : undefined,
          rules: Boolean(body.rules),
          domain: parseRollbackDomain(body.domain),
        };
        const baseSnap = resolveSnapshot(baseSpec, absProject);
        try {
          const boardFile = typeof body.board === 'string' && body.board || undefined;
          const baseIR = parseEprj3Directory(baseSnap.dir, { boardFile });
          const targetIR = parseEprj3Directory(absProject, { boardFile });
          if (boardFile && (!baseIR.pcb.boards.length || !targetIR.pcb.boards.length)) {
            throw new Error('所选 PCB 在基线或当前工程中缺失，无法安全回滚。');
          }
          const result = performScopedRollback(baseIR, targetIR, scope, {
            policy,
            dryRun: Boolean(body.dryRun),
          });
          worktreeIRCache.clear();
          sendJson(res, 200, { ok: true, result });
        } finally {
          baseSnap.cleanup();
        }
        return;
      }

      // POST /api/undo
      if (req.method === 'POST' && pathname === '/api/undo') {
        const body = await readJsonBody(req);
        const undoId = typeof body.undoId === 'string' ? body.undoId : undefined;
        const result = undoLastRollback(absProject, { undoId });
        worktreeIRCache.clear();
        sendJson(res, 200, { ok: true, result });
        return;
      }

      // POST /api/commit
      if (req.method === 'POST' && pathname === '/api/commit') {
        const body = await readJsonBody(req);
        const message = typeof body.message === 'string' ? body.message.trim() : '';
        if (!message) {
          sendJson(res, 400, { ok: false, error: 'Commit message is required.' });
          return;
        }
        const result = commitProjectChanges(absProject, message);
        worktreeIRCache.clear();
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      sendJson(res, 404, { ok: false, error: `Not found: ${pathname}` });
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  server.on('close', () => {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = undefined;
    }
    clearInterval(pollTimer);
    try {
      watcher?.close();
    } catch {
      // ignore
    }
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
  });

  return server;
}

export function startWorkbenchServer(options: ServeOptions): Promise<{
  server: http.Server;
  url: string;
}> {
  const port = options.port ?? 19876;
  const host = options.host ?? '127.0.0.1';
  const server = createWorkbenchServer(options);

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      resolve({ server, url: `http://${host}:${port}` });
    });
  });
}
