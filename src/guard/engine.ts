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
        ? change.changes.map((c) => `${c.field}: ${String(c.before)} -> ${String(c.after)}`).join(', ')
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
        hasRuleDowngrade = true;
        violations.push({
          ruleId: 'rule-downgrade',
          severity: 'error',
          entityType: 'rule',
          entityId: ruleChange.key,
          message: `Design rule '${ruleChange.key}' was silently downgraded (${String(ruleChange.before?.value)} -> ${String(ruleChange.after?.value ?? 'removed')}).`,
          suggestedRollback: `edagit rollback ${baseLabel} --rules`,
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
