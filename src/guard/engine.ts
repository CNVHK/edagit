import type {
  CircuitIR,
  GuardPolicy,
  GuardReport,
  GuardViolation,
  SemanticDiff,
} from '../types.js';
import { diffCircuits } from '../diff/engine.js';
import { resolveComponentModule, resolveNetModule } from './policy.js';

export function evaluateGuard(
  base: CircuitIR,
  target: CircuitIR,
  policy: GuardPolicy,
  options?: { baseRefLabel?: string; targetRefLabel?: string },
): GuardReport {
  const baseLabel = options?.baseRefLabel ?? 'HEAD';
  const diff: SemanticDiff = diffCircuits(base, target, {
    baseLabel,
    targetLabel: options?.targetRefLabel ?? 'WORKTREE',
  });

  const violations: GuardViolation[] = [];
  const lockedSet = new Set(policy.lockedModules);
  const allowedSet = policy.allowedModules ? new Set(policy.allowedModules) : undefined;
  const violatedModules = new Set<string>();
  let hasRuleDowngrade = false;

  // 0. Surface parse diagnostics from target project
  for (const diag of target.diagnostics) {
    violations.push({
      ruleId: 'parse-error',
      severity: diag.severity,
      entityType: 'file',
      entityId: diag.lineNumber ? `${diag.filePath}:${diag.lineNumber}` : diag.filePath,
      message: `[${diag.code}] ${diag.message}`,
    });
  }

  const checkScope = (
    entityType: 'component' | 'net',
    entityId: string,
    modName: string | undefined,
    actionDesc: string,
  ) => {
    if (!policy.checks.preventScopeViolation) return;
    if (modName && lockedSet.has(modName)) {
      violatedModules.add(modName);
      violations.push({
        ruleId: 'scope-violation',
        severity: 'error',
        entityType,
        entityId,
        module: modName,
        message: `Locked module [${modName}] was modified: ${entityType} ${entityId} (${actionDesc}).`,
        suggestedRollback: `edagit rollback ${baseLabel} --scope module:${modName}`,
      });
    } else if (allowedSet && (!modName || !allowedSet.has(modName))) {
      if (modName) violatedModules.add(modName);
      violations.push({
        ruleId: 'scope-violation',
        severity: 'error',
        entityType,
        entityId,
        module: modName,
        message: `Out-of-scope modification on ${entityType} ${entityId} (module: ${modName ?? 'unassigned'}, allowed: ${[...allowedSet].join(', ')}).`,
        suggestedRollback:
          entityType === 'component'
            ? `edagit rollback ${baseLabel} --components ${entityId}`
            : `edagit rollback ${baseLabel} --nets ${entityId}`,
      });
    }
  };

  // 1. Component checks: scope + BOM hygiene
  for (const change of diff.components) {
    const entity = change.before ?? change.after;
    const modName =
      resolveComponentModule(change.before, policy) ??
      resolveComponentModule(change.after, policy);
    const detail =
      change.kind === 'modified'
        ? change.changes.map((c) => `${c.field}: ${JSON.stringify(c.before)} -> ${JSON.stringify(c.after)}`).join(', ')
        : change.kind;

    checkScope('component', change.designator, modName, detail);

    if (policy.checks.requireBomMetadata && change.after && (change.kind === 'added' || change.kind === 'modified')) {
      const missing: string[] = [];
      if (!change.after.footprint) missing.push('footprint');
      if (!change.after.lcscPart) missing.push('lcscPart');
      if (missing.length > 0) {
        violations.push({
          ruleId: 'bom-hygiene',
          severity: 'warning',
          entityType: 'component',
          entityId: change.designator,
          module: modName,
          message: `Component ${change.designator} (${entity?.value ?? ''}) is missing BOM metadata: ${missing.join(', ')}.`,
        });
      }
    }

    // Decoupling capacitor removed check
    if (
      policy.checks.checkDecouplingRemoved !== false &&
      change.kind === 'removed' &&
      /^C\d+/i.test(change.designator)
    ) {
      const powerNets = new Set<string>();
      for (const [netName, netEnt] of base.nets.entries()) {
        if (!/^(gnd|agnd|dgnd|pgnd|\+?3v3|\+?5v|\+?12v|vcc|vdd|vbus)/i.test(netName)) continue;
        if (netEnt.pins.some((p) => p.startsWith(`${change.designator}.`))) {
          powerNets.add(netName);
        }
      }
      if (powerNets.size > 0) {
        violations.push({
          ruleId: 'decoupling-removed',
          severity: 'error',
          entityType: 'component',
          entityId: change.designator,
          module: modName,
          message: `Decoupling capacitor ${change.designator} (${change.before?.value ?? ''}) connected to power net(s) [${[...powerNets].join(', ')}] was removed.`,
          suggestedRollback: `edagit rollback ${baseLabel} --components ${change.designator}`,
        });
      }
    }

    // Footprint changed warning
    if (
      policy.checks.checkFootprintChange !== false &&
      change.kind === 'modified' &&
      change.changes.some((ch) => ch.field === 'footprint')
    ) {
      const fpCh = change.changes.find((ch) => ch.field === 'footprint')!;
      violations.push({
        ruleId: 'footprint-changed',
        severity: 'warning',
        entityType: 'component',
        entityId: change.designator,
        module: modName,
        message: `Component ${change.designator} footprint changed: ${String(fpCh.before ?? 'none')} -> ${String(fpCh.after ?? 'none')}.`,
      });
    }

    // PCB layer flip (Top <-> Bottom) warning
    if (policy.checks.checkLayerFlip !== false && change.kind === 'modified') {
      const plcCh = change.changes.find((ch) => ch.field === 'pcbPlacement');
      if (plcCh && typeof plcCh.before === 'object' && plcCh.before && typeof plcCh.after === 'object' && plcCh.after) {
        const bLayer = (plcCh.before as { layerId?: number }).layerId ?? 1;
        const aLayer = (plcCh.after as { layerId?: number }).layerId ?? 1;
        if (bLayer !== aLayer) {
          violations.push({
            ruleId: 'layer-flip',
            severity: 'warning',
            entityType: 'component',
            entityId: change.designator,
            module: modName,
            message: `Component ${change.designator} flipped PCB layer: ${bLayer} -> ${aLayer} (may change single-sided SMT to double-sided).`,
          });
        }
      }
    }

    // Value changed while LCSC part number remained identical
    if (
      policy.checks.checkBomValuePartSync !== false &&
      change.kind === 'modified' &&
      change.changes.some((ch) => ch.field === 'value') &&
      change.before?.lcscPart &&
      change.after?.lcscPart &&
      change.before.lcscPart === change.after.lcscPart
    ) {
      violations.push({
        ruleId: 'bom-value-part-mismatch',
        severity: 'warning',
        entityType: 'component',
        entityId: change.designator,
        module: modName,
        message: `Component ${change.designator} value changed (${change.before.value} -> ${change.after.value}) but LCSC part remained ${change.after.lcscPart}.`,
      });
    }
  }

  // 2. Net checks: scope + dangling nets / unexpected disconnect
  for (const change of diff.nets) {
    const modName =
      resolveNetModule(change.before, policy) ?? resolveNetModule(change.after, policy);
    const detail =
      change.kind === 'modified'
        ? `+${change.addedPins.length}/-${change.removedPins.length} pins`
        : change.kind;

    checkScope('net', change.name, modName, detail);

    if (policy.checks.preventDanglingNets && change.after && change.after.pins.length < 2) {
      violations.push({
        ruleId: 'net-integrity',
        severity: 'error',
        entityType: 'net',
        entityId: change.name,
        module: modName,
        message: `Net ${change.name} became dangling (${change.after.pins.length} pin connected).`,
        suggestedRollback: `edagit rollback ${baseLabel} --nets ${change.name}`,
      });
    }

    if (
      policy.checks.preventNetDisconnect &&
      change.kind === 'removed' &&
      modName &&
      lockedSet.has(modName)
    ) {
      violations.push({
        ruleId: 'net-integrity',
        severity: 'error',
        entityType: 'net',
        entityId: change.name,
        module: modName,
        message: `Protected net ${change.name} in module [${modName}] was completely removed.`,
        suggestedRollback: `edagit rollback ${baseLabel} --scope module:${modName}`,
      });
    }
  }

  // 3. Rule downgrade checks
  if (policy.checks.preventRuleDowngrade) {
    for (const ruleChange of diff.rules) {
      if (ruleChange.downgraded) {
        const canRestore = ruleChange.before?.filePath.endsWith('.ecfg');
        if (canRestore) hasRuleDowngrade = true;
        violations.push({
          ruleId: 'rule-downgrade',
          severity: 'error',
          entityType: 'rule',
          entityId: ruleChange.key,
          message: `Design rule '${ruleChange.key}' was silently downgraded (${String(ruleChange.before?.value)} -> ${String(ruleChange.after?.value ?? 'removed')}).`,
          suggestedRollback: canRestore ? `edagit rollback ${baseLabel} --rules` : undefined,
        });
      }
    }
  }

  // 3b. Physical stackup / copper layer count change check
  if (policy.checks.checkStackupChange !== false) {
    const copperRuleCh = diff.rules.find((r) => r.key === 'pcb.copperLayers');
    if (diff.summary.pcbStackupChanged > 0 || copperRuleCh) {
      violations.push({
        ruleId: 'stackup-changed',
        severity: 'error',
        entityType: 'rule',
        entityId: 'pcb.stackup',
        message: `PCB physical stackup changed (${diff.summary.pcbStackupChanged} LAYER_PHYS change(s)${
          copperRuleCh ? `, copperLayers ${String(copperRuleCh.before?.value ?? '?')} -> ${String(copperRuleCh.after?.value ?? '?')}` : ''
        }). Impedance calculations may be invalidated.`,
      });
    }
  }

  // 4. Schematic <-> PCB consistency check (only when project has both schematic & PCB components)
  const hasAnySch = [...target.components.values()].some((c) => c.inSchematic);
  const hasAnyPcb = [...target.components.values()].some((c) => c.inPcb);
  if (policy.checks.checkSchPcbSync !== false && hasAnySch && hasAnyPcb) {
    for (const comp of target.components.values()) {
      if (comp.inSchematic && !comp.inPcb) {
        violations.push({
          ruleId: 'sch-pcb-sync',
          severity: 'warning',
          entityType: 'component',
          entityId: comp.designator,
          module: resolveComponentModule(comp, policy),
          message: `Component ${comp.designator} (${comp.value}) exists in schematic but is missing from PCB (run "Update PCB" in EasyEDA Pro).`,
        });
      } else if (!comp.inSchematic && comp.inPcb) {
        // PCB-only production markings do not need a matching schematic symbol.
        const fp = comp.pcb?.footprintUuid && target.pcb.footprints.get(comp.pcb.footprintUuid);
        if (fp && !fp.pads.length && /^JLC-QRCODE(?:-|$)/i.test(comp.footprint ?? '')) continue;
        violations.push({
          ruleId: 'sch-pcb-sync',
          severity: 'error',
          entityType: 'component',
          entityId: comp.designator,
          module: resolveComponentModule(comp, policy),
          message: `Orphan PCB component ${comp.designator} exists in PCB but not in schematic.`,
          suggestedRollback: `edagit rollback ${baseLabel} --components ${comp.designator}`,
        });
      }
    }
  }

  // 5. Out-of-board physical placement check against BOARD_OUTLINE
  if (policy.checks.checkOutOfBoard !== false && target.pcb.outlines.size > 0) {
    const outlines = [...target.pcb.outlines.values()];
    const minX = Math.min(...outlines.map((o) => o.bbox.minX));
    const maxX = Math.max(...outlines.map((o) => o.bbox.maxX));
    const minY = Math.min(...outlines.map((o) => o.bbox.minY));
    const maxY = Math.max(...outlines.map((o) => o.bbox.maxY));

    for (const comp of target.components.values()) {
      if (!comp.pcb) continue;
      const { x, y } = comp.pcb;
      if (x < minX || x > maxX || y < minY || y > maxY) {
        violations.push({
          ruleId: 'out-of-board',
          severity: 'error',
          entityType: 'component',
          entityId: comp.designator,
          module: resolveComponentModule(comp, policy),
          message: `Component ${comp.designator} PCB placement (${x.toFixed(1)}, ${y.toFixed(1)}) is outside BOARD_OUTLINE ([${minX.toFixed(1)}..${maxX.toFixed(1)}], [${minY.toFixed(1)}..${maxY.toFixed(1)}]).`,
          suggestedRollback: `edagit rollback ${baseLabel} --components ${comp.designator}`,
        });
      }
    }
  }

  const suggestedCommands: string[] = [];
  for (const modName of violatedModules) {
    suggestedCommands.push(`edagit rollback ${baseLabel} --scope module:${modName}`);
  }
  if (hasRuleDowngrade) {
    suggestedCommands.push(`edagit rollback ${baseLabel} --rules`);
  }

  const hasError = violations.some((v) => v.severity === 'error');
  return {
    passed: !hasError,
    violations,
    suggestedCommands,
    diff,
  };
}
