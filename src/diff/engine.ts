import type {
  CircuitIR,
  ComponentChange,
  FieldChange,
  NetChange,
  RuleChange,
  SemanticDiff,
} from '../types.js';

const DOWNGRADE_LOWER_IS_LOOSER_KEYS = [
  'mintrackwidth',
  'minclearance',
  'minviadiameter',
  'minviadrill',
  'minannularring',
  'copperclearance',
];

function isRuleDowngraded(
  key: string,
  before: number | string | boolean,
  after: number | string | boolean,
): boolean {
  if (typeof before !== 'number' || typeof after !== 'number') {
    return false;
  }
  const normalized = key.toLowerCase().replace(/[^a-z]/g, '');
  if (DOWNGRADE_LOWER_IS_LOOSER_KEYS.some((k) => normalized.includes(k))) {
    return after < before;
  }
  return false;
}

export function diffCircuits(
  base: CircuitIR,
  target: CircuitIR,
  labels?: { baseLabel?: string; targetLabel?: string },
): SemanticDiff {
  const componentChanges: ComponentChange[] = [];
  const allDesignators = new Set([...base.components.keys(), ...target.components.keys()]);

  for (const designator of [...allDesignators].sort()) {
    const b = base.components.get(designator);
    const t = target.components.get(designator);
    if (!b && t) {
      componentChanges.push({ designator, kind: 'added', after: t, changes: [] });
    } else if (b && !t) {
      componentChanges.push({ designator, kind: 'removed', before: b, changes: [] });
    } else if (b && t) {
      const changes: FieldChange[] = [];
      const trackedFields = ['value', 'footprint', 'lcscPart', 'module'] as const;
      for (const field of trackedFields) {
        if ((b[field] ?? '') !== (t[field] ?? '')) {
          changes.push({ field, before: b[field], after: t[field] });
        }
      }
      // Report significant physical move (> 0.5mm / units) to ignore micro-jitter
      if (
        b.x !== undefined &&
        b.y !== undefined &&
        t.x !== undefined &&
        t.y !== undefined &&
        Math.hypot(t.x - b.x, t.y - b.y) > 0.5
      ) {
        changes.push({
          field: 'position',
          before: { x: b.x, y: b.y },
          after: { x: t.x, y: t.y },
        });
      }
      if (changes.length > 0) {
        componentChanges.push({ designator, kind: 'modified', before: b, after: t, changes });
      }
    }
  }

  const netChanges: NetChange[] = [];
  const allNets = new Set([...base.nets.keys(), ...target.nets.keys()]);
  for (const name of [...allNets].sort()) {
    const b = base.nets.get(name);
    const t = target.nets.get(name);
    if (!b && t) {
      netChanges.push({
        name,
        kind: 'added',
        after: t,
        addedPins: [...t.pins],
        removedPins: [],
      });
    } else if (b && !t) {
      netChanges.push({
        name,
        kind: 'removed',
        before: b,
        addedPins: [],
        removedPins: [...b.pins],
      });
    } else if (b && t) {
      const bSet = new Set(b.pins);
      const tSet = new Set(t.pins);
      const addedPins = t.pins.filter((p) => !bSet.has(p));
      const removedPins = b.pins.filter((p) => !tSet.has(p));
      if (addedPins.length > 0 || removedPins.length > 0) {
        netChanges.push({ name, kind: 'modified', before: b, after: t, addedPins, removedPins });
      }
    }
  }

  const ruleChanges: RuleChange[] = [];
  const allRules = new Set([...base.rules.keys(), ...target.rules.keys()]);
  for (const key of [...allRules].sort()) {
    const b = base.rules.get(key);
    const t = target.rules.get(key);
    if (!b && t) {
      ruleChanges.push({ key, kind: 'added', after: t, downgraded: false });
    } else if (b && !t) {
      ruleChanges.push({ key, kind: 'removed', before: b, downgraded: true });
    } else if (b && t && b.value !== t.value) {
      ruleChanges.push({
        key,
        kind: 'modified',
        before: b,
        after: t,
        downgraded: isRuleDowngraded(key, b.value, t.value),
      });
    }
  }

  return {
    baseLabel: labels?.baseLabel ?? base.rootDir,
    targetLabel: labels?.targetLabel ?? target.rootDir,
    components: componentChanges,
    nets: netChanges,
    rules: ruleChanges,
    summary: {
      componentsAdded: componentChanges.filter((c) => c.kind === 'added').length,
      componentsRemoved: componentChanges.filter((c) => c.kind === 'removed').length,
      componentsModified: componentChanges.filter((c) => c.kind === 'modified').length,
      netsAdded: netChanges.filter((n) => n.kind === 'added').length,
      netsRemoved: netChanges.filter((n) => n.kind === 'removed').length,
      netsModified: netChanges.filter((n) => n.kind === 'modified').length,
      rulesChanged: ruleChanges.length,
      rulesDowngraded: ruleChanges.filter((r) => r.downgraded).length,
    },
  };
}
