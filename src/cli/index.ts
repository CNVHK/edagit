#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { Command } from 'commander';
import YAML from 'yaml';
import { parseEprj3Directory } from '../parser/eprj3.js';
import { diffCircuits } from '../diff/engine.js';
import { loadGuardPolicy } from '../guard/policy.js';
import { evaluateGuard } from '../guard/engine.js';
import { performScopedRollback } from '../rollback/engine.js';
import {
  formatDiffMarkdown,
  formatDiffTerminal,
  formatGuardTerminal,
} from '../report/formatter.js';
import type { GuardPolicy, RollbackScope } from '../types.js';

const program = new Command();

program
  .name('edagit')
  .description(
    'Semantic Git diff, guardrail policy checks, and scoped rollback engine for EasyEDA Pro (.eprj3).',
  )
  .version('0.1.0');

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
    console.log(`Generated guard policy at ${outPath} (${Object.keys(modules).length} module(s) detected).`);
  });

program
  .command('diff')
  .description('Compute four-dimensional circuit semantic diff between two .eprj3 directories')
  .argument('<baseDir>', 'Base .eprj3 project directory')
  .argument('<targetDir>', 'Target .eprj3 project directory')
  .option('--json', 'Output machine-readable JSON')
  .option('--md', 'Output PR-ready Markdown report')
  .action((baseDir: string, targetDir: string, opts: { json?: boolean; md?: boolean }) => {
    const base = parseEprj3Directory(baseDir);
    const target = parseEprj3Directory(targetDir);
    const diff = diffCircuits(base, target, {
      baseLabel: path.basename(path.resolve(baseDir)),
      targetLabel: path.basename(path.resolve(targetDir)),
    });

    if (opts.json) {
      console.log(JSON.stringify({ diff, diagnostics: target.diagnostics }, null, 2));
    } else if (opts.md) {
      console.log(formatDiffMarkdown(diff));
    } else {
      console.log(formatDiffTerminal(diff));
    }
  });

program
  .command('check')
  .description('Run guardrail policy & electrical integrity checks between base and target .eprj3 directories')
  .argument('<baseDir>', 'Base .eprj3 project directory')
  .argument('<targetDir>', 'Target .eprj3 project directory')
  .option('-p, --policy <file>', 'Path to eda-guard.yaml policy file', 'eda-guard.yaml')
  .option('--json', 'Output machine-readable JSON report')
  .action((baseDir: string, targetDir: string, opts: { policy: string; json?: boolean }) => {
    const loaded = loadGuardPolicy(opts.policy);
    if (!loaded.policy) {
      if (opts.json) {
        console.log(JSON.stringify({ passed: false, error: loaded.error }, null, 2));
      } else {
        console.error(`Policy Error: ${loaded.error}`);
      }
      process.exitCode = 2;
      return;
    }

    const base = parseEprj3Directory(baseDir);
    const target = parseEprj3Directory(targetDir);
    const report = evaluateGuard(base, target, loaded.policy, {
      baseRefLabel: baseDir,
      targetRefLabel: targetDir,
    });

    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatGuardTerminal(report));
    }

    if (!report.passed) {
      process.exitCode = 1;
    }
  });

program
  .command('rollback')
  .description('Perform surgical scoped rollback on target .eprj3 directory from base directory')
  .argument('<baseDir>', 'Base .eprj3 project directory to restore from')
  .argument('<targetDir>', 'Target .eprj3 project directory to mutate')
  .option('-p, --policy <file>', 'Path to eda-guard.yaml policy file')
  .option('--scope <scope>', 'Module scope to rollback (e.g. module:mcu)')
  .option('--components <list>', 'Comma-separated designators to rollback (e.g. U1,R3)')
  .option('--nets <list>', 'Comma-separated net names to rollback (e.g. NRST,VCC_3V3)')
  .option('--rules', 'Also rollback downgraded/changed .ecfg design rules')
  .option('--dry-run', 'Preview rollback without writing files')
  .option('--json', 'Output JSON summary')
  .action(
    (
      baseDir: string,
      targetDir: string,
      opts: {
        policy?: string;
        scope?: string;
        components?: string;
        nets?: string;
        rules?: boolean;
        dryRun?: boolean;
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

      const scope: RollbackScope = {
        module: opts.scope?.startsWith('module:') ? opts.scope.slice('module:'.length) : opts.scope,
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
      };

      const base = parseEprj3Directory(baseDir);
      const target = parseEprj3Directory(targetDir);
      const result = performScopedRollback(base, target, scope, {
        policy,
        dryRun: opts.dryRun,
      });

      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(
          `${result.dryRun ? '[DRY-RUN] ' : ''}Rollback complete: ` +
            `${result.restoredComponents.length} component(s), ` +
            `${result.restoredNets.length} net(s), ` +
            `${result.restoredRules.length} rule(s) restored ` +
            `(${result.writtenRecords} compensating record(s) written).`,
        );
      }
    },
  );

program.parse();
