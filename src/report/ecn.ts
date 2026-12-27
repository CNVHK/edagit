import fs from 'node:fs';
import path from 'node:path';
import type { CircuitIR, GuardReport, SemanticDiff } from '../types.js';
import type { EasyEdaCliInfo, EasyEdaDrcResult } from '../bridge/easyeda-cli.js';
import { renderHtmlDiffReport } from './html.js';

export interface ReleaseBundleOptions {
  baseIR: CircuitIR;
  targetIR: CircuitIR;
  diff: SemanticDiff;
  guard?: GuardReport;
  cliInfo: EasyEdaCliInfo;
  drcResult?: EasyEdaDrcResult;
  outDir: string;
  versionTag?: string;
}

export interface ReleaseBundleResult {
  outDir: string;
  ecnPath: string;
  htmlPath: string;
  manifestPath: string;
  passedGuard: boolean;
}

export function formatEcnMarkdown(
  diff: SemanticDiff,
  cliInfo: EasyEdaCliInfo,
  guard?: GuardReport,
  versionTag?: string,
  drcResult?: EasyEdaDrcResult,
): string {
  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const lines: string[] = [];

  lines.push(`# Engineering Change Notice (ECN)${versionTag ? ` — ${versionTag}` : ''}`);
  lines.push('');
  lines.push(`- **Generated At**: ${now} UTC`);
  lines.push(`- **Comparison Range**: \`${diff.baseLabel}\` → \`${diff.targetLabel}\``);
  lines.push(
    `- **Guardrail Gate**: ${
      guard ? (guard.passed ? '✅ PASS (0 blocking errors)' : `❌ BLOCKED (${guard.violations.length} finding(s))`) : '⚠️ Not configured'
    }`,
  );
  lines.push(
    `- **EasyEDA Pro CLI**: ${
      cliInfo.available ? `✅ Detected (\`${cliInfo.executable}\`)` : 'ℹ️ Not detected (headless offline verification mode)'
    }`,
  );
  if (drcResult) {
    lines.push(
      `- **Online DRC Check**: ${
        drcResult.executed
          ? drcResult.passed
            ? `✅ PASS (${drcResult.summary})`
            : `❌ FAIL (${drcResult.summary})`
          : `ℹ️ Skipped (${drcResult.summary})`
      }`,
    );
  }
  lines.push('');

  lines.push('## 1. Change Summary');
  lines.push('');
  lines.push('| Dimension | Added | Removed | Modified / Changed | Risk Notes |');
  lines.push('| :--- | ---: | ---: | ---: | :--- |');
  lines.push(
    `| **Components (BOM)** | +${diff.summary.componentsAdded} | -${diff.summary.componentsRemoved} | ~${diff.summary.componentsModified} | — |`,
  );
  lines.push(
    `| **Electrical Nets** | +${diff.summary.netsAdded} | -${diff.summary.netsRemoved} | ~${diff.summary.netsModified} | — |`,
  );
  lines.push(
    `| **PCB Geometry** | Routes +${diff.summary.pcbRoutesAdded}, Vias +${diff.summary.pcbViasAdded} | Routes -${diff.summary.pcbRoutesRemoved}, Vias -${diff.summary.pcbViasRemoved} | Outlines ${diff.summary.pcbOutlinesChanged}, Pours ${diff.summary.pcbPoursChanged}, Keepouts ${diff.summary.pcbKeepoutsChanged}, Cutouts ${diff.summary.pcbCutoutsChanged}, Silk ${diff.summary.pcbSilksChanged}, Pads ${diff.summary.pcbPadsChanged}, Layers ${diff.summary.pcbLayersChanged}, Stackup ${diff.summary.pcbStackupChanged}, Panel ${diff.summary.panelChanged} | — |`,
  );
  lines.push(
    `| **Design Rules** | — | — | ${diff.summary.rulesChanged} | ${
      diff.summary.rulesDowngraded > 0 ? `⚠️ ${diff.summary.rulesDowngraded} downgraded` : '✅ No downgrade'
    } |`,
  );
  lines.push('');

  lines.push('## 2. Component & BOM Delta');
  lines.push('');
  if (diff.components.length === 0) {
    lines.push('_No component changes._');
  } else {
    lines.push('| Action | Designator | Value | Footprint | LCSC Part | Change Detail |');
    lines.push('| :--- | :--- | :--- | :--- | :--- | :--- |');
    for (const c of diff.components) {
      const ent = c.after ?? c.before;
      const detail =
        c.kind === 'modified'
          ? c.changes.map((ch) => `${ch.field}: \`${String(ch.before)}\` → \`${String(ch.after)}\``).join('<br>')
          : c.kind;
      lines.push(
        `| **${c.kind.toUpperCase()}** | \`${c.designator}\` | ${ent?.value ?? '-'} | ${ent?.footprint ?? '-'} | ${ent?.lcscPart ?? 'missing'} | ${detail} |`,
      );
    }
  }
  lines.push('');

  lines.push('## 3. Netlist Topology Delta');
  lines.push('');
  if (diff.nets.length === 0) {
    lines.push('_No electrical net changes._');
  } else {
    lines.push('| Action | Net Name | Added Pins | Removed Pins |');
    lines.push('| :--- | :--- | :--- | :--- |');
    for (const n of diff.nets) {
      lines.push(
        `| **${n.kind.toUpperCase()}** | \`${n.name}\` | ${n.addedPins.join(', ') || '-'} | ${n.removedPins.join(', ') || '-'} |`,
      );
    }
  }
  lines.push('');

  lines.push('## 4. Design Rules Delta');
  lines.push('');
  if (diff.rules.length === 0) {
    lines.push('_No design rule changes._');
  } else {
    lines.push('| Rule Key | Before | After | Downgraded? |');
    lines.push('| :--- | :--- | :--- | :--- |');
    for (const r of diff.rules) {
      lines.push(
        `| \`${r.key}\` | \`${String(r.before?.value ?? 'none')}\` | \`${String(r.after?.value ?? 'removed')}\` | ${r.downgraded ? '❌ YES' : '✅ No'} |`,
      );
    }
  }
  lines.push('');

  if (guard && guard.violations.length > 0) {
    lines.push('## 5. Guardrail Findings');
    lines.push('');
    for (const v of guard.violations) {
      lines.push(`- **${v.severity.toUpperCase()}** \`[${v.ruleId}]\` ${v.message}`);
    }
    lines.push('');
  }

  lines.push('---');
  lines.push('_Generated automatically by `edagit release` (`#嘉立创EDA AI生态热身赛`)._');
  return `${lines.join('\n')}\n`;
}

export function writeReleaseBundle(opts: ReleaseBundleOptions): ReleaseBundleResult {
  const absOut = path.resolve(opts.outDir);
  fs.mkdirSync(absOut, { recursive: true });

  const ecnPath = path.join(absOut, 'ECN.md');
  const htmlPath = path.join(absOut, 'diff-report.html');
  const manifestPath = path.join(absOut, 'manifest.json');

  const ecnMd = formatEcnMarkdown(opts.diff, opts.cliInfo, opts.guard, opts.versionTag, opts.drcResult);
  const html = renderHtmlDiffReport(opts.baseIR, opts.targetIR, opts.diff, opts.guard);
  const manifest = {
    versionTag: opts.versionTag ?? null,
    generatedAt: new Date().toISOString(),
    base: opts.diff.baseLabel,
    target: opts.diff.targetLabel,
    passedGuard: (opts.guard?.passed ?? true) && (!opts.drcResult?.executed || opts.drcResult.passed),
    easyedaCli: opts.cliInfo,
    drc: opts.drcResult ?? null,
    summary: opts.diff.summary,
    violations: opts.guard?.violations ?? [],
  };

  fs.writeFileSync(ecnPath, ecnMd, 'utf8');
  fs.writeFileSync(htmlPath, html, 'utf8');
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  return {
    outDir: absOut,
    ecnPath,
    htmlPath,
    manifestPath,
    passedGuard: manifest.passedGuard,
  };
}
