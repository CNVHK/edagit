import chalk from 'chalk';
import type { GuardReport, SemanticDiff } from '../types.js';

export function formatDiffTerminal(diff: SemanticDiff): string {
  const lines: string[] = [];
  lines.push(chalk.bold(`\nedagit Semantic Diff (${diff.baseLabel} -> ${diff.targetLabel})`));
  lines.push(
    chalk.gray(
      `Components: +${diff.summary.componentsAdded} -${diff.summary.componentsRemoved} ~${diff.summary.componentsModified} | ` +
        `Nets: +${diff.summary.netsAdded} -${diff.summary.netsRemoved} ~${diff.summary.netsModified} | ` +
        `Rules: ${diff.summary.rulesChanged} (${diff.summary.rulesDowngraded} downgraded)`,
    ),
  );

  if (diff.components.length > 0) {
    lines.push(chalk.cyan('\n[Components]'));
    for (const c of diff.components) {
      if (c.kind === 'added') {
        lines.push(
          chalk.green(
            `  + ${c.designator} (${c.after?.value ?? ''}, ${c.after?.footprint ?? 'no-fp'}, ${c.after?.lcscPart ?? 'no-LCSC'})`,
          ),
        );
      } else if (c.kind === 'removed') {
        lines.push(chalk.red(`  - ${c.designator} (${c.before?.value ?? ''})`));
      } else {
        const desc = c.changes
          .map((ch) => `${ch.field}: ${JSON.stringify(ch.before)} -> ${JSON.stringify(ch.after)}`)
          .join(', ');
        lines.push(chalk.yellow(`  ~ ${c.designator}: ${desc}`));
      }
    }
  }

  if (diff.nets.length > 0) {
    lines.push(chalk.cyan('\n[Nets]'));
    for (const n of diff.nets) {
      if (n.kind === 'added') {
        lines.push(chalk.green(`  + ${n.name} (${n.addedPins.join(', ')})`));
      } else if (n.kind === 'removed') {
        lines.push(chalk.red(`  - ${n.name} (${n.removedPins.join(', ')})`));
      } else {
        const parts: string[] = [];
        if (n.addedPins.length > 0) parts.push(`+${n.addedPins.join(',')}`);
        if (n.removedPins.length > 0) parts.push(`-${n.removedPins.join(',')}`);
        lines.push(chalk.yellow(`  ~ ${n.name}: ${parts.join(' ')}`));
      }
    }
  }

  if (diff.rules.length > 0) {
    lines.push(chalk.cyan('\n[Design Rules]'));
    for (const r of diff.rules) {
      const tag = r.downgraded ? chalk.bgRed.white(' DOWNGRADED ') : '';
      lines.push(
        `  ~ ${r.key}: ${String(r.before?.value ?? 'none')} -> ${String(r.after?.value ?? 'removed')} ${tag}`,
      );
    }
  }

  const hasPcbDelta =
    diff.pcb.outlines.length > 0 ||
    diff.pcb.tracks.length > 0 ||
    diff.pcb.vias.length > 0 ||
    diff.pcb.pads.length > 0 ||
    diff.pcb.pours.length > 0 ||
    diff.pcb.keepouts.length > 0 ||
    diff.pcb.cutouts.length > 0 ||
    diff.pcb.silks.length > 0 ||
    diff.pcb.teardrops.length > 0 ||
    diff.pcb.layers.length > 0 ||
    diff.pcb.stackup.length > 0 ||
    diff.panel.length > 0;

  if (hasPcbDelta) {
    lines.push(chalk.cyan('\n[PCB Physical Geometry]'));
    for (const o of diff.pcb.outlines) {
      const ent = o.after ?? o.before;
      const dim = ent
        ? `${(ent.widthMil * 0.0254).toFixed(1)}mm x ${(ent.heightMil * 0.0254).toFixed(1)}mm`
        : '';
      const sym =
        o.kind === 'added' ? chalk.green('+') : o.kind === 'removed' ? chalk.red('-') : chalk.yellow('~');
      lines.push(`  ${sym} BOARD_OUTLINE (${dim})`);
    }
    if (diff.pcb.tracks.length > 0) {
      lines.push(
        `  Routes: +${diff.summary.pcbRoutesAdded} / -${diff.summary.pcbRoutesRemoved} (${diff.summary.pcbTracksAdded} added / ${diff.summary.pcbTracksRemoved} removed segments)`,
      );
    }
    if (diff.pcb.vias.length > 0) {
      lines.push(`  Vias: +${diff.summary.pcbViasAdded} / -${diff.summary.pcbViasRemoved}`);
    }
    if (diff.pcb.pads.length > 0) {
      const a = diff.pcb.pads.filter((x) => x.kind === 'added').length;
      const r = diff.pcb.pads.filter((x) => x.kind === 'removed').length;
      const m = diff.pcb.pads.filter((x) => x.kind === 'modified').length;
      lines.push(`  Standalone Pads/Holes: +${a} / -${r} / ~${m}`);
    }
    if (diff.pcb.pours.length > 0) {
      const a = diff.pcb.pours.filter((x) => x.kind === 'added').length;
      const r = diff.pcb.pours.filter((x) => x.kind === 'removed').length;
      const m = diff.pcb.pours.filter((x) => x.kind === 'modified').length;
      lines.push(`  Copper Pours/Fills: +${a} / -${r} / ~${m}`);
    }
    if (diff.pcb.keepouts.length > 0) {
      const a = diff.pcb.keepouts.filter((x) => x.kind === 'added').length;
      const r = diff.pcb.keepouts.filter((x) => x.kind === 'removed').length;
      const m = diff.pcb.keepouts.filter((x) => x.kind === 'modified').length;
      lines.push(`  Keepout/Prohibit Regions: +${a} / -${r} / ~${m}`);
    }
    if (diff.pcb.cutouts.length > 0) {
      const a = diff.pcb.cutouts.filter((x) => x.kind === 'added').length;
      const r = diff.pcb.cutouts.filter((x) => x.kind === 'removed').length;
      const m = diff.pcb.cutouts.filter((x) => x.kind === 'modified').length;
      lines.push(`  Board Cutouts/Slots: +${a} / -${r} / ~${m}`);
    }
    if (diff.pcb.silks.length > 0) {
      const a = diff.pcb.silks.filter((x) => x.kind === 'added').length;
      const r = diff.pcb.silks.filter((x) => x.kind === 'removed').length;
      const m = diff.pcb.silks.filter((x) => x.kind === 'modified').length;
      lines.push(`  Silkscreen/Text: +${a} / -${r} / ~${m}`);
    }
    if (diff.pcb.teardrops.length > 0) {
      const a = diff.pcb.teardrops.filter((x) => x.kind === 'added').length;
      const r = diff.pcb.teardrops.filter((x) => x.kind === 'removed').length;
      lines.push(`  Teardrops: +${a} / -${r}`);
    }
    if (diff.pcb.layers.length > 0 || diff.pcb.stackup.length > 0) {
      lines.push(
        `  Layers/Stackup: ${diff.summary.pcbLayersChanged} layer(s), ${diff.summary.pcbStackupChanged} physical stackup record(s)`,
      );
    }
    if (diff.panel.length > 0) {
      lines.push(`  Panelization (.epan2): ${diff.summary.panelChanged} file(s) changed`);
    }
  }

  return lines.join('\n');
}

export function formatDiffMarkdown(diff: SemanticDiff): string {
  const lines: string[] = [];
  lines.push(`## edagit Hardware Semantic Diff (\`${diff.baseLabel}\` -> \`${diff.targetLabel}\`)`);
  lines.push('');
  lines.push(
    `- **Components**: +${diff.summary.componentsAdded} / -${diff.summary.componentsRemoved} / ~${diff.summary.componentsModified}`,
  );
  lines.push(
    `- **Nets**: +${diff.summary.netsAdded} / -${diff.summary.netsRemoved} / ~${diff.summary.netsModified}`,
  );
  lines.push(
    `- **Design Rules**: ${diff.summary.rulesChanged} changed (${diff.summary.rulesDowngraded} downgraded)`,
  );
  if (
    diff.pcb.outlines.length > 0 ||
    diff.pcb.tracks.length > 0 ||
    diff.pcb.vias.length > 0 ||
    diff.pcb.pads.length > 0 ||
    diff.pcb.pours.length > 0 ||
    diff.pcb.keepouts.length > 0 ||
    diff.pcb.cutouts.length > 0 ||
    diff.pcb.silks.length > 0 ||
    diff.pcb.teardrops.length > 0 ||
    diff.pcb.layers.length > 0 ||
    diff.pcb.stackup.length > 0 ||
    diff.panel.length > 0
  ) {
    lines.push(
      `- **PCB Geometry**: Outlines ${diff.summary.pcbOutlinesChanged} | Routes +${diff.summary.pcbRoutesAdded}/-${diff.summary.pcbRoutesRemoved} | Vias +${diff.summary.pcbViasAdded}/-${diff.summary.pcbViasRemoved} | Pads ${diff.summary.pcbPadsChanged} | Pours ${diff.summary.pcbPoursChanged} | Keepouts ${diff.summary.pcbKeepoutsChanged} | Cutouts ${diff.summary.pcbCutoutsChanged} | Silk ${diff.summary.pcbSilksChanged} | Teardrops ${diff.summary.pcbTeardropsChanged} | Layers ${diff.summary.pcbLayersChanged} | Stackup ${diff.summary.pcbStackupChanged} | Panel ${diff.summary.panelChanged}`,
    );
  }

  if (diff.components.length > 0) {
    lines.push('\n### Components\n');
    lines.push('| Status | Designator | Detail |');
    lines.push('| :--- | :--- | :--- |');
    for (const c of diff.components) {
      const detail =
        c.kind === 'added'
          ? `${c.after?.value ?? ''} (${c.after?.lcscPart ?? 'missing LCSC'})`
          : c.kind === 'removed'
            ? `${c.before?.value ?? ''}`
            : c.changes.map((ch) => `${ch.field}: \`${JSON.stringify(ch.before)}\` -> \`${JSON.stringify(ch.after)}\``).join('<br>');
      lines.push(`| **${c.kind.toUpperCase()}** | \`${c.designator}\` | ${detail} |`);
    }
  }

  if (diff.nets.length > 0) {
    lines.push('\n### Nets\n');
    lines.push('| Status | Net | Pins Delta |');
    lines.push('| :--- | :--- | :--- |');
    for (const n of diff.nets) {
      const delta = [
        n.addedPins.length ? `+ ${n.addedPins.join(', ')}` : '',
        n.removedPins.length ? `- ${n.removedPins.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join(' / ');
      lines.push(`| **${n.kind.toUpperCase()}** | \`${n.name}\` | ${delta} |`);
    }
  }

  return lines.join('\n');
}

export function formatGuardTerminal(report: GuardReport): string {
  const lines: string[] = [];
  const badge = report.passed
    ? chalk.bgGreen.black(' PASS ')
    : chalk.bgRed.white(' BLOCKED ');
  lines.push(`\n${badge} edagit Guard Check (${report.violations.length} finding(s))`);

  for (const v of report.violations) {
    const icon = v.severity === 'error' ? chalk.red('✖') : chalk.yellow('⚠');
    lines.push(`  ${icon} [${v.ruleId}] ${v.message}`);
  }

  if (report.suggestedCommands.length > 0) {
    lines.push(chalk.cyan('\nSuggested Scoped Rollback Commands:'));
    for (const cmd of report.suggestedCommands) {
      lines.push(chalk.white(`  $ ${cmd}`));
    }
  }

  return lines.join('\n');
}
