import type {
  CircuitIR,
  ComponentChange,
  FieldChange,
  NetChange,
  PcbGenericChange,
  PcbOutlineChange,
  PcbTrackChange,
  PcbTrackEntity,
  PcbViaChange,
  RuleChange,
  SemanticDiff,
} from '../types.js';

function diffMapByJson<T>(
  baseMap: Map<string, T>,
  targetMap: Map<string, T>,
): PcbGenericChange<T>[] {
  const out: PcbGenericChange<T>[] = [];
  for (const id of [...new Set([...baseMap.keys(), ...targetMap.keys()])].sort()) {
    const b = baseMap.get(id);
    const t = targetMap.get(id);
    if (!b && t) out.push({ recordId: id, kind: 'added', after: t });
    else if (b && !t) out.push({ recordId: id, kind: 'removed', before: b });
    else if (b && t && JSON.stringify(b) !== JSON.stringify(t)) {
      out.push({ recordId: id, kind: 'modified', before: b, after: t });
    }
  }
  return out;
}

/**
 * Group connected PCB LINE segments sharing the same layer + net + endpoint
 * into engineer-intuitive logical routes (chains).
 */
function countConnectedRoutes(tracks: PcbTrackEntity[]): number {
  if (tracks.length === 0) return 0;
  const parent = tracks.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  const ptKey = (t: PcbTrackEntity, x: number, y: number) =>
    `${t.layerId}|${t.netName ?? ''}|${Math.round(x * 10)}:${Math.round(y * 10)}`;

  const endpointOwner = new Map<string, number>();
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i]!;
    for (const k of [ptKey(t, t.x1, t.y1), ptKey(t, t.x2, t.y2)]) {
      const prev = endpointOwner.get(k);
      if (prev !== undefined) {
        union(prev, i);
      } else {
        endpointOwner.set(k, i);
      }
    }
  }

  const roots = new Set<number>();
  for (let i = 0; i < tracks.length; i++) roots.add(find(i));
  return roots.size;
}

const DOWNGRADE_LOWER_IS_LOOSER_KEYS = [
  'mintrackwidth',
  'minclearance',
  'minviadiameter',
  'minviadrill',
  'minannularring',
  'copperclearance',
  'diffpairminwidth',
  'diffpairminspacing',
  'holeclearance',
  'creepagedistance',
  'planethermal',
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
      const trackedFields = [
        'value',
        'footprint',
        'lcscPart',
        'module',
        'dnp',
        'addIntoBom',
        'convertToPcb',
        'locked',
      ] as const;
      for (const field of trackedFields) {
        const bv = b[field];
        const tv = t[field];
        if ((bv ?? '') !== (tv ?? '')) {
          changes.push({ field, before: bv, after: tv });
        }
      }
      // Report significant physical move (> 0.5 units) on schematic or PCB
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
      if (
        b.pcb &&
        t.pcb &&
        (Math.hypot(t.pcb.x - b.pcb.x, t.pcb.y - b.pcb.y) > 0.5 ||
          (b.pcb.angle ?? 0) !== (t.pcb.angle ?? 0) ||
          (b.pcb.layerId ?? 1) !== (t.pcb.layerId ?? 1))
      ) {
        changes.push({
          field: 'pcbPlacement',
          before: { x: b.pcb.x, y: b.pcb.y, angle: b.pcb.angle ?? 0, layerId: b.pcb.layerId ?? 1 },
          after: { x: t.pcb.x, y: t.pcb.y, angle: t.pcb.angle ?? 0, layerId: t.pcb.layerId ?? 1 },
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

  // PCB physical diff: outlines, tracks, vias
  const outlineChanges: PcbOutlineChange[] = [];
  for (const id of [...new Set([...base.pcb.outlines.keys(), ...target.pcb.outlines.keys()])].sort()) {
    const b = base.pcb.outlines.get(id);
    const t = target.pcb.outlines.get(id);
    if (!b && t) outlineChanges.push({ recordId: id, kind: 'added', after: t });
    else if (b && !t) outlineChanges.push({ recordId: id, kind: 'removed', before: b });
    else if (b && t && JSON.stringify(b.points) !== JSON.stringify(t.points)) {
      outlineChanges.push({ recordId: id, kind: 'modified', before: b, after: t });
    }
  }

  const trackChanges: PcbTrackChange[] = [];
  for (const id of [...new Set([...base.pcb.tracks.keys(), ...target.pcb.tracks.keys()])].sort()) {
    const b = base.pcb.tracks.get(id);
    const t = target.pcb.tracks.get(id);
    if (!b && t) trackChanges.push({ recordId: id, kind: 'added', after: t });
    else if (b && !t) trackChanges.push({ recordId: id, kind: 'removed', before: b });
    else if (
      b &&
      t &&
      (b.x1 !== t.x1 || b.y1 !== t.y1 || b.x2 !== t.x2 || b.y2 !== t.y2 || b.width !== t.width || b.layerId !== t.layerId)
    ) {
      trackChanges.push({ recordId: id, kind: 'modified', before: b, after: t });
    }
  }

  const viaChanges: PcbViaChange[] = [];
  for (const id of [...new Set([...base.pcb.vias.keys(), ...target.pcb.vias.keys()])].sort()) {
    const b = base.pcb.vias.get(id);
    const t = target.pcb.vias.get(id);
    if (!b && t) viaChanges.push({ recordId: id, kind: 'added', after: t });
    else if (b && !t) viaChanges.push({ recordId: id, kind: 'removed', before: b });
    else if (
      b &&
      t &&
      (b.x !== t.x ||
        b.y !== t.y ||
        b.diameter !== t.diameter ||
        b.holeDiameter !== t.holeDiameter ||
        b.startLayer !== t.startLayer ||
        b.endLayer !== t.endLayer)
    ) {
      viaChanges.push({ recordId: id, kind: 'modified', before: b, after: t });
    }
  }

  const padChanges = diffMapByJson(base.pcb.pads, target.pcb.pads);
  const pourChanges = diffMapByJson(base.pcb.pours, target.pcb.pours);
  const keepoutChanges = diffMapByJson(base.pcb.keepouts, target.pcb.keepouts);
  const cutoutChanges = diffMapByJson(base.pcb.cutouts, target.pcb.cutouts);
  const silkChanges = diffMapByJson(base.pcb.silks, target.pcb.silks);
  const teardropChanges = diffMapByJson(base.pcb.teardrops, target.pcb.teardrops);

  const layerBaseMap = new Map<string, typeof base.pcb.layers extends Map<number, infer V> ? V : never>();
  for (const [k, v] of base.pcb.layers.entries()) layerBaseMap.set(String(k), v);
  const layerTargetMap = new Map<string, typeof target.pcb.layers extends Map<number, infer V> ? V : never>();
  for (const [k, v] of target.pcb.layers.entries()) layerTargetMap.set(String(k), v);
  const layerChanges = diffMapByJson(layerBaseMap, layerTargetMap);

  const stackupBaseMap = new Map<string, typeof base.pcb.stackup extends Map<number, infer V> ? V : never>();
  for (const [k, v] of base.pcb.stackup.entries()) stackupBaseMap.set(String(k), v);
  const stackupTargetMap = new Map<string, typeof target.pcb.stackup extends Map<number, infer V> ? V : never>();
  for (const [k, v] of target.pcb.stackup.entries()) stackupTargetMap.set(String(k), v);
  const stackupChanges = diffMapByJson(stackupBaseMap, stackupTargetMap);

  const panelChanges = diffMapByJson(base.panel.files, target.panel.files);

  return {
    baseLabel: labels?.baseLabel ?? base.rootDir,
    targetLabel: labels?.targetLabel ?? target.rootDir,
    components: componentChanges,
    nets: netChanges,
    rules: ruleChanges,
    pcb: {
      outlines: outlineChanges,
      tracks: trackChanges,
      vias: viaChanges,
      pads: padChanges,
      pours: pourChanges,
      keepouts: keepoutChanges,
      cutouts: cutoutChanges,
      silks: silkChanges,
      teardrops: teardropChanges,
      layers: layerChanges,
      stackup: stackupChanges,
    },
    panel: panelChanges,
    summary: {
      componentsAdded: componentChanges.filter((c) => c.kind === 'added').length,
      componentsRemoved: componentChanges.filter((c) => c.kind === 'removed').length,
      componentsModified: componentChanges.filter((c) => c.kind === 'modified').length,
      netsAdded: netChanges.filter((n) => n.kind === 'added').length,
      netsRemoved: netChanges.filter((n) => n.kind === 'removed').length,
      netsModified: netChanges.filter((n) => n.kind === 'modified').length,
      rulesChanged: ruleChanges.length,
      rulesDowngraded: ruleChanges.filter((r) => r.downgraded).length,
      pcbOutlinesChanged: outlineChanges.length,
      pcbRoutesAdded: countConnectedRoutes(
        trackChanges.filter((t) => t.kind === 'added' && t.after).map((t) => t.after!),
      ),
      pcbRoutesRemoved: countConnectedRoutes(
        trackChanges.filter((t) => t.kind === 'removed' && t.before).map((t) => t.before!),
      ),
      pcbTracksAdded: trackChanges.filter((t) => t.kind === 'added').length,
      pcbTracksRemoved: trackChanges.filter((t) => t.kind === 'removed').length,
      pcbViasAdded: viaChanges.filter((v) => v.kind === 'added').length,
      pcbViasRemoved: viaChanges.filter((v) => v.kind === 'removed').length,
      pcbPadsChanged: padChanges.length,
      pcbPoursChanged: pourChanges.length,
      pcbKeepoutsChanged: keepoutChanges.length,
      pcbCutoutsChanged: cutoutChanges.length,
      pcbSilksChanged: silkChanges.length,
      pcbTeardropsChanged: teardropChanges.length,
      pcbLayersChanged: layerChanges.length,
      pcbStackupChanged: stackupChanges.length,
      panelChanged: panelChanges.length,
    },
  };
}
