#!/usr/bin/env node
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Command, Option } from 'commander';
import YAML from 'yaml';
import { parseEprj3Directory } from '../parser/eprj3.js';
import { diffCircuits } from '../diff/engine.js';
import { loadGuardPolicy } from '../guard/policy.js';
import { evaluateGuard } from '../guard/engine.js';
import {
  listUndoHistory,
  performScopedRollback,
  undoLastRollback,
} from '../rollback/engine.js';
import {
  formatDiffMarkdown,
  formatDiffTerminal,
  formatGuardTerminal,
} from '../report/formatter.js';
import { renderHtmlDiffReport } from '../report/html.js';
import { writeReleaseBundle } from '../report/ecn.js';
import {
  createCheckpoint,
  getGitVersionTree,
  listCheckpoints,
  resolveSnapshot,
} from '../vcs/git.js';
import { detectEasyEdaCli, runEasyEdaDrcCheck } from '../bridge/easyeda-cli.js';
import { startMcpStdioServer } from '../mcp/server.js';
import { startWorkbenchServer } from '../server/index.js';
import { explainHardwareDiff, getLlmProviderStatus } from '../llm/explain.js';
import type { GuardPolicy, RollbackScope } from '../types.js';

const program = new Command();

program
  .name('edagit')
  .description(
    'Semantic Git diff, guardrail policy checks, scoped rollback, and MCP server for EasyEDA Pro (.eprj3).',
  )
  .version('0.3.0');

program
  .command('doctor')
  .description('Check local Git and EasyEDA Pro CLI (lceda-pro / easyeda-pro) availability')
  .action(() => {
    const cli = detectEasyEdaCli();
    console.log(
      JSON.stringify(
        {
          node: process.version,
          easyedaCli: cli,
        },
        null,
        2,
      ),
    );
  });

program
  .command('init')
  .description('Scan an .eprj3 project directory and generate an eda-guard.yaml policy template')
  .argument('[projectDir]', 'Path to .eprj3 project directory', '.')
  .option('-o, --output <file>', 'Output policy file path', 'eda-guard.yaml')
  .action((projectDir: string, opts: { output: string }) => {
    const ir = parseEprj3Directory(projectDir);
    const modules: Record<string, { components: string[]; nets: string[] }> = {};

    for (const comp of ir.components.values()) {
      const mod = comp.module ?? comp.sheet ?? 'default';
      modules[mod] ??= { components: [], nets: [] };
      modules[mod]!.components.push(comp.designator);
    }
    for (const net of ir.nets.values()) {
      const mod = net.module ?? net.sheet ?? 'default';
      modules[mod] ??= { components: [], nets: [] };
      modules[mod]!.nets.push(net.name);
    }

    const template: GuardPolicy = {
      version: 1,
      modules,
      lockedModules: [],
      checks: {
        preventScopeViolation: true,
        preventNetDisconnect: true,
        preventDanglingNets: true,
        preventRuleDowngrade: true,
        requireBomMetadata: true,
      },
    };

    const outPath = path.resolve(opts.output);
    fs.writeFileSync(outPath, YAML.stringify(template), 'utf8');
    console.log(
      `Generated guard policy at ${outPath} (${Object.keys(modules).length} module(s), ${ir.components.size} component(s), ${ir.nets.size} net(s)).`,
    );
  });

program
  .command('checkpoint')
  .description('Create or list lightweight local checkpoints for an .eprj3 project')
  .argument('[projectDir]', 'Path to .eprj3 project directory', '.')
  .option('-n, --name <name>', 'Checkpoint name')
  .option('-l, --list', 'List existing checkpoints')
  .action((projectDir: string, opts: { name?: string; list?: boolean }) => {
    if (opts.list) {
      const list = listCheckpoints(projectDir);
      console.log(list.length > 0 ? list.join('\n') : '(no checkpoints)');
      return;
    }
    const cp = createCheckpoint(projectDir, opts.name);
    console.log(`Created checkpoint: checkpoint:${cp.name} (${cp.dir})`);
  });

program
  .command('diff')
  .description('Compute circuit semantic diff between two directories, checkpoints, or Git refs')
  .argument('<base>', 'Base directory, checkpoint:<name>, or Git ref (e.g. HEAD~1)')
  .argument('[target]', 'Target directory, checkpoint:<name>, or Git ref')
  .option('--project <dir>', 'Project root used when resolving Git refs or checkpoints', '.')
  .option('--json', 'Output machine-readable JSON')
  .option('--md', 'Output PR-ready Markdown report')
  .option('--html <file>', 'Write standalone interactive HTML visual diff report')
  .action(
    (
      base: string,
      target: string | undefined,
      opts: { project: string; json?: boolean; md?: boolean; html?: string },
    ) => {
      const baseSnap = resolveSnapshot(base, opts.project);
      const targetSnap = resolveSnapshot(target ?? opts.project, opts.project);
      try {
        const baseIR = parseEprj3Directory(baseSnap.dir);
        const targetIR = parseEprj3Directory(targetSnap.dir);
        const diff = diffCircuits(baseIR, targetIR, {
          baseLabel: baseSnap.label,
          targetLabel: targetSnap.label,
        });

        if (opts.html) {
          const html = renderHtmlDiffReport(baseIR, targetIR, diff);
          const outPath = path.resolve(opts.html);
          fs.writeFileSync(outPath, html, 'utf8');
          if (!opts.json && !opts.md) console.log(`Wrote HTML visual diff report to ${outPath}`);
        }

        if (opts.json) {
          console.log(JSON.stringify({ diff, diagnostics: targetIR.diagnostics }, null, 2));
        } else if (opts.md) {
          console.log(formatDiffMarkdown(diff));
        } else {
          console.log(formatDiffTerminal(diff));
        }
      } finally {
        baseSnap.cleanup();
        targetSnap.cleanup();
      }
    },
  );

program
  .command('check')
  .description('Run guardrail policy & electrical integrity checks between base and target')
  .argument('<base>', 'Base directory, checkpoint:<name>, or Git ref (e.g. HEAD)')
  .argument('[target]', 'Target directory or Git ref')
  .option('--project <dir>', 'Project root used when resolving Git refs or checkpoints', '.')
  .option('-p, --policy <file>', 'Path to policy (default: <project>/eda-guard.yaml)')
  .option('--html <file>', 'Write standalone interactive HTML report with guardrail findings')
  .option('--drc', 'Also attempt online PCB DRC check via installed EasyEDA Pro CLI')
  .option('--json', 'Output machine-readable JSON report')
  .action(
    (
      base: string,
      target: string | undefined,
      opts: { project: string; policy?: string; html?: string; drc?: boolean; json?: boolean },
    ) => {
      const loaded = loadGuardPolicy(opts.policy ?? path.join(opts.project, 'eda-guard.yaml'));
      if (!loaded.policy) {
        if (opts.json) {
          console.log(JSON.stringify({ passed: false, error: loaded.error }, null, 2));
        } else {
          console.error(`Policy Error: ${loaded.error}`);
        }
        process.exitCode = 2;
        return;
      }

      const baseSnap = resolveSnapshot(base, opts.project);
      const targetSnap = resolveSnapshot(target ?? opts.project, opts.project);
      try {
        const baseIR = parseEprj3Directory(baseSnap.dir);
        const targetIR = parseEprj3Directory(targetSnap.dir);
        const report = evaluateGuard(baseIR, targetIR, loaded.policy, {
          baseRefLabel: baseSnap.label,
          targetRefLabel: targetSnap.label,
        });

        if (opts.html) {
          const html = renderHtmlDiffReport(baseIR, targetIR, report.diff, report);
          const outPath = path.resolve(opts.html);
          fs.writeFileSync(outPath, html, 'utf8');
        }

        const drcResult = opts.drc ? runEasyEdaDrcCheck(targetSnap.dir) : undefined;

        if (opts.json) {
          console.log(JSON.stringify(drcResult ? { ...report, passed: report.passed && (!drcResult.executed || drcResult.passed), drc: drcResult } : report, null, 2));
        } else {
          console.log(formatGuardTerminal(report));
          if (drcResult) {
            console.log(
              `\n[Online DRC] ${
                drcResult.executed
                  ? drcResult.passed
                    ? `PASS — ${drcResult.summary}`
                    : `FAIL — ${drcResult.summary}`
                  : `SKIPPED — ${drcResult.summary}`
              }`,
            );
          }
        }

        if (!report.passed || (drcResult?.executed && !drcResult.passed)) {
          process.exitCode = 1;
        }
      } finally {
        baseSnap.cleanup();
        targetSnap.cleanup();
      }
    },
  );

program
  .command('rollback')
  .description('Perform surgical scoped rollback on target .eprj3 directory from base snapshot')
  .argument('<base>', 'Base directory, checkpoint:<name>, or Git ref to restore from')
  .argument('[targetDir]', 'Target .eprj3 project directory on disk to mutate', '.')
  .option('-p, --policy <file>', 'Path to eda-guard.yaml policy file')
  .option('--scope <scope>', 'Module scope to rollback (e.g. module:mcu)')
  .option('--components <list>', 'Comma-separated designators to rollback (e.g. U1,R3)')
  .option('--nets <list>', 'Comma-separated net names to rollback (e.g. NRST,VCC_3V3)')
  .option('--rules', 'Also rollback downgraded/changed .ecfg design rules')
  .addOption(new Option('--domain <domain>', 'Rollback domain').choices(['all', 'sch', 'pcb']).default('all'))
  .option('--dry-run', 'Preview rollback without writing files')
  .option('--json', 'Output JSON summary')
  .action(
    (
      base: string,
      targetDir: string,
      opts: {
        policy?: string;
        scope?: string;
        components?: string;
        nets?: string;
        rules?: boolean;
        domain?: string;
        dryRun?: boolean;
        json?: boolean;
      },
    ) => {
      let policy: GuardPolicy | undefined;
      if (opts.policy || opts.scope !== undefined) {
        const loaded = loadGuardPolicy(opts.policy ?? path.join(targetDir, 'eda-guard.yaml'));
        if (!loaded.policy) {
          console.error(`Policy Error: ${loaded.error}`);
          process.exitCode = 2;
          return;
        }
        policy = loaded.policy;
      }

      const module = opts.scope?.startsWith('module:') ? opts.scope.slice('module:'.length) : opts.scope;
      if (module !== undefined && (!module || !policy || !Object.hasOwn(policy.modules, module))) {
        console.error(`Unknown rollback module: ${module}`);
        process.exitCode = 2;
        return;
      }
      const baseSnap = resolveSnapshot(base, targetDir);
      try {
        const scope: RollbackScope = {
          module,
          components: opts.components
            ? opts.components
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            : undefined,
          nets: opts.nets
            ? opts.nets
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            : undefined,
          rules: opts.rules,
          domain: opts.domain === 'sch' || opts.domain === 'pcb' ? opts.domain : 'all',
        };

        const baseIR = parseEprj3Directory(baseSnap.dir);
        const targetIR = parseEprj3Directory(targetDir);
        const result = performScopedRollback(baseIR, targetIR, scope, {
          policy,
          dryRun: opts.dryRun,
        });

        if (opts.json) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          console.log(
            (result.dryRun ? '[DRY-RUN] Rollback preview: ' : 'Rollback complete: ') +
              `${result.restoredComponents.length} component(s), ` +
              `${result.restoredNets.length} net(s), ` +
              `${result.restoredRules.length} rule(s) ` +
              `(${result.writtenRecords} compensating record(s) ${result.dryRun ? 'planned, no files written' : 'written'}` +
              `${result.undoId ? `, undoId: ${result.undoId}` : ''}).`,
          );
        }
      } finally {
        baseSnap.cleanup();
      }
    },
  );

program
  .command('undo')
  .description('Undo the most recent scoped rollback (or a specific undoId) with ascending V3 tickets')
  .argument('[targetDir]', 'Target .eprj3 project directory', '.')
  .option('--id <undoId>', 'Specific undo entry ID to revert')
  .option('-l, --list', 'List available rollback undo history')
  .option('--dry-run', 'Preview undo without writing files')
  .option('--json', 'Output JSON summary')
  .action(
    (
      targetDir: string,
      opts: { id?: string; list?: boolean; dryRun?: boolean; json?: boolean },
    ) => {
      if (opts.list) {
        const history = listUndoHistory(targetDir);
        if (opts.json) {
          console.log(JSON.stringify(history, null, 2));
        } else if (history.length === 0) {
          console.log('(no rollback history)');
        } else {
          for (const h of history) {
            console.log(
              `${h.undoId} (${h.timestamp}) — components: [${h.restoredComponents.join(', ')}], nets: [${h.restoredNets.join(', ')}]`,
            );
          }
        }
        return;
      }

      const result = undoLastRollback(targetDir, {
        undoId: opts.id,
        dryRun: opts.dryRun,
      });

      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(
          `${result.dryRun ? '[DRY-RUN] Undo preview' : 'Undo complete'} (${result.undoId}): ` +
            `${result.revertedComponents.length} component(s), ` +
            `${result.revertedNets.length} net(s), ` +
            `${result.revertedRules.length} rule(s) ` +
            `(${result.writtenRecords} compensating record(s) ${result.dryRun ? 'planned, no files written' : 'written'}).`,
        );
      }
    },
  );

program
  .command('tree')
  .alias('log')
  .description('Display Git branch/commit version tree, local checkpoints, and rollback undo stack')
  .argument('[projectDir]', 'Path to .eprj3 project directory', '.')
  .option('-n, --limit <count>', 'Maximum commits to display', '20')
  .action((projectDir: string, opts: { limit: string }) => {
    const limit = Math.max(1, Number.parseInt(opts.limit, 10) || 20);
    const tree = getGitVersionTree(projectDir, limit);
    const undos = listUndoHistory(projectDir);

    console.log(`\nedagit Version Tree (${path.resolve(projectDir)})`);
    console.log('\n[Git Commit Graph]');
    if (!tree.inGitRepo) {
      console.log('  (Not inside a Git repository)');
    } else if (tree.graphLines.length === 0) {
      console.log('  (No commits affecting this project yet)');
    } else {
      for (const line of tree.graphLines) {
        console.log(`  ${line}`);
      }
    }

    console.log('\n[Local Checkpoints]');
    if (tree.checkpoints.length === 0) {
      console.log('  (none)');
    } else {
      for (const cp of tree.checkpoints) {
        console.log(`  • checkpoint:${cp}`);
      }
    }

    console.log('\n[Rollback Undo Stack]');
    if (undos.length === 0) {
      console.log('  (none)');
    } else {
      for (const u of undos) {
        console.log(`  ↺ ${u.undoId} (${u.timestamp}) — components: [${u.restoredComponents.join(', ')}]`);
      }
    }
  });

const mcpCmd = program.command('mcp').description('Model Context Protocol (MCP) server for AI Agents');
mcpCmd
  .command('serve')
  .description('Start edagit MCP stdio server')
  .action(() => {
    startMcpStdioServer();
  });

program
  .command('serve')
  .description(
    'Start local GitHub Desktop-style PCB Git Workbench HTTP server (also used by edagit-companion.eext)',
  )
  .argument('[projectDir]', 'Path to .eprj3 project directory', '.')
  .option('-p, --port <port>', 'Port to listen on', '19876')
  .option('--host <host>', 'Host interface to bind', '127.0.0.1')
  .option('--policy <file>', 'Optional path to eda-guard.yaml policy file')
  .option('--open', 'Automatically open the workbench URL in default browser')
  .action(
    async (
      projectDir: string,
      opts: { port: string; host: string; policy?: string; open?: boolean },
    ) => {
      const port = Number.parseInt(opts.port, 10) || 19876;
      const { url } = await startWorkbenchServer({
        projectDir,
        policyPath: opts.policy,
        port,
        host: opts.host,
      });
      console.log(`edagit Desktop Workbench listening on ${url}`);
      console.log(`Project: ${path.resolve(projectDir)}`);
      console.log(
        `EasyEDA Pro Companion Extension: open menu [edagit] -> [打开 PCB Git Desktop 工作台] to connect automatically.`,
      );
      if (opts.open) {
        if (process.platform === 'win32') {
          execFile('cmd.exe', ['/c', 'start', '', url]);
        } else if (process.platform === 'darwin') {
          execFile('open', [url]);
        } else {
          execFile('xdg-open', [url]);
        }
      }
    },
  );

program
  .command('release')
  .description(
    'Generate formal ECN (Engineering Change Notice), HTML visual diff, and manifest bundle with guardrail gate',
  )
  .argument('<range>', 'Version range like HEAD~1..HEAD or base snapshot specifier')
  .argument('[target]', 'Optional target snapshot when range is not in base..target format')
  .option('--project <dir>', 'Project root used when resolving Git refs or checkpoints', '.')
  .option('-p, --policy <file>', 'Optional eda-guard.yaml policy file for pre-release gating')
  .option('-o, --out <dir>', 'Output directory for release bundle', 'release')
  .option('--tag <version>', 'Release version label (e.g. v1.1.0)')
  .option('--drc', 'Also attempt online PCB DRC check via installed EasyEDA Pro CLI')
  .option('--force', 'Write bundle even if guardrail check fails')
  .option('--json', 'Output JSON result')
  .action(
    (
      range: string,
      targetArg: string | undefined,
      opts: {
        project: string;
        policy?: string;
        out: string;
        tag?: string;
        drc?: boolean;
        force?: boolean;
        json?: boolean;
      },
    ) => {
      let baseSpec = range;
      let targetSpec = targetArg ?? opts.project;
      if (range.includes('..') && !targetArg) {
        const [b, t] = range.split('..', 2);
        baseSpec = b || 'HEAD~1';
        targetSpec = t || 'HEAD';
      }

      let policy: GuardPolicy | undefined;
      if (opts.policy) {
        const loaded = loadGuardPolicy(opts.policy);
        if (!loaded.policy) {
          console.error(`Policy Error: ${loaded.error}`);
          process.exitCode = 2;
          return;
        }
        policy = loaded.policy;
      }

      const baseSnap = resolveSnapshot(baseSpec, opts.project);
      const targetSnap = resolveSnapshot(targetSpec, opts.project);
      try {
        const baseIR = parseEprj3Directory(baseSnap.dir);
        const targetIR = parseEprj3Directory(targetSnap.dir);
        const diff = diffCircuits(baseIR, targetIR, {
          baseLabel: baseSnap.label,
          targetLabel: targetSnap.label,
        });

        const guard = policy
          ? evaluateGuard(baseIR, targetIR, policy, {
              baseRefLabel: baseSnap.label,
              targetRefLabel: targetSnap.label,
            })
          : undefined;

        const cliInfo = detectEasyEdaCli();
        const drcResult = opts.drc ? runEasyEdaDrcCheck(targetSnap.dir) : undefined;
        const drcFailed = drcResult?.executed && !drcResult.passed;
        if (((guard && !guard.passed) || drcFailed) && !opts.force) {
          if (opts.json) {
            console.log(JSON.stringify({ passedGuard: false, guard, drc: drcResult ?? null }, null, 2));
          } else {
            if (guard) console.log(formatGuardTerminal(guard));
            if (drcResult) console.error(drcResult.summary);
            console.error('\nRelease blocked. Fix violations or pass --force.');
          }
          process.exitCode = 1;
          return;
        }

        const bundle = writeReleaseBundle({
          baseIR,
          targetIR,
          diff,
          guard,
          cliInfo,
          drcResult,
          outDir: opts.out,
          versionTag: opts.tag,
        });

        if (opts.json) {
          console.log(JSON.stringify(drcResult ? { ...bundle, drc: drcResult } : bundle, null, 2));
        } else {
          console.log(`Release bundle written to ${bundle.outDir}:`);
          console.log(`  - ECN:      ${bundle.ecnPath}`);
          console.log(`  - HTML:     ${bundle.htmlPath}`);
          console.log(`  - Manifest: ${bundle.manifestPath}`);
          console.log(
            `  - EasyEDA CLI: ${cliInfo.available ? cliInfo.executable : 'offline headless mode'}`,
          );
          if (drcResult) {
            console.log(`  - Online DRC:  ${drcResult.summary}`);
          }
        }
      } finally {
        baseSnap.cleanup();
        targetSnap.cleanup();
      }
    },
  );

program
  .command('provider')
  .description('Inspect configured LLM provider settings for edagit explain (never prints API keys)')
  .option('--json', 'Output JSON summary')
  .action((opts: { json?: boolean }) => {
    const status = getLlmProviderStatus();
    if (opts.json) {
      console.log(JSON.stringify(status, null, 2));
      return;
    }
    console.log(`edagit LLM Provider Status:`);
    console.log(`  Configured: ${status.configured ? 'YES (EDAGIT_LLM_API_KEY detected)' : 'NO (offline deterministic fallback mode)'}`);
    console.log(`  Provider:   ${status.provider}`);
    console.log(`  Base URL:   ${status.baseUrl}`);
    console.log(`  Model:      ${status.model}`);
  });

program
  .command('explain')
  .description('Generate engineer-readable review explanation (OpenAI-compatible LLM with automatic deterministic fallback)')
  .argument('<base>', 'Base directory, checkpoint:<name>, or Git ref (e.g. HEAD)')
  .argument('[target]', 'Target directory or Git ref')
  .option('--project <dir>', 'Project root used when resolving Git refs or checkpoints', '.')
  .option('-p, --policy <file>', 'Optional path to eda-guard.yaml policy file')
  .option('--model <name>', 'Override EDAGIT_LLM_MODEL')
  .option('--base-url <url>', 'Override EDAGIT_LLM_BASE_URL')
  .option('--provider <name>', 'Override EDAGIT_LLM_PROVIDER display label')
  .option('--offline', 'Force offline deterministic rule explanation without calling any LLM API')
  .option('--json', 'Output JSON result')
  .action(
    async (
      base: string,
      target: string | undefined,
      opts: {
        project: string;
        policy?: string;
        model?: string;
        baseUrl?: string;
        provider?: string;
        offline?: boolean;
        json?: boolean;
      },
    ) => {
      let policy: GuardPolicy | undefined;
      if (opts.policy) {
        const loaded = loadGuardPolicy(opts.policy);
        if (!loaded.policy) {
          console.error(`Policy Error: ${loaded.error}`);
          process.exitCode = 2;
          return;
        }
        policy = loaded.policy;
      }

      const baseSnap = resolveSnapshot(base, opts.project);
      const targetSnap = resolveSnapshot(target ?? opts.project, opts.project);
      try {
        const baseIR = parseEprj3Directory(baseSnap.dir);
        const targetIR = parseEprj3Directory(targetSnap.dir);
        const diff = diffCircuits(baseIR, targetIR, {
          baseLabel: baseSnap.label,
          targetLabel: targetSnap.label,
        });
        const guard = policy
          ? evaluateGuard(baseIR, targetIR, policy, {
              baseRefLabel: baseSnap.label,
              targetRefLabel: targetSnap.label,
            })
          : undefined;
        const result = await explainHardwareDiff(diff, guard, {
          model: opts.model,
          baseUrl: opts.baseUrl,
          provider: opts.provider,
          offline: opts.offline,
        });

        if (opts.json) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          console.log(result.summary);
        }
      } finally {
        baseSnap.cleanup();
        targetSnap.cleanup();
      }
    },
  );

program.parse();
