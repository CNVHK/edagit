import type {
  CircuitIR,
  ComponentPcbPlacement,
  GuardReport,
  PcbFootprintDef,
  SemanticDiff,
} from '../types.js';

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

type DiffStatus = 'unchanged' | 'added' | 'removed' | 'modified';

function transformPoint(
  lx: number,
  ly: number,
  cx: number,
  cy: number,
  angleDeg: number,
): { x: number; y: number } {
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: cx + lx * cos - ly * sin,
    y: cy + lx * sin + ly * cos,
  };
}

const INNER_LAYER_PALETTE = ['#999966', '#00a86b', '#22c55e', '#eab308', '#38bdf8', '#a855f7'];

function getInnerLayerColor(layerId: number, target: CircuitIR): string {
  const layer = target.pcb.layers.get(layerId);
  if (layer?.color) return layer.color;
  return INNER_LAYER_PALETTE[(layerId - 15) % INNER_LAYER_PALETTE.length] ?? '#22c55e';
}

export function renderRealPcbSvg(
  base: CircuitIR,
  target: CircuitIR,
  diff: SemanticDiff,
  options?: { boardFile?: string },
): {
  svg: string;
  viewBox: { minX: number; minY: number; width: number; height: number };
} {
  const boardFilter = options?.boardFile;
  const matchBoard = (fp: string) => !boardFilter || fp === boardFilter;
  const compStatus = new Map<string, DiffStatus>();
  for (const c of diff.components) compStatus.set(c.designator, c.kind);

  const outlineStatus = new Map<string, DiffStatus>();
  for (const o of diff.pcb.outlines) outlineStatus.set(o.recordId, o.kind);

  const trackStatus = new Map<string, DiffStatus>();
  for (const t of diff.pcb.tracks) trackStatus.set(t.recordId, t.kind);

  const viaStatus = new Map<string, DiffStatus>();
  for (const v of diff.pcb.vias) viaStatus.set(v.recordId, v.kind);

  const padStatus = new Map<string, DiffStatus>();
  for (const p of diff.pcb.pads) padStatus.set(p.recordId, p.kind);

  const pourStatus = new Map<string, DiffStatus>();
  for (const p of diff.pcb.pours) pourStatus.set(p.recordId, p.kind);

  const keepoutStatus = new Map<string, DiffStatus>();
  for (const k of diff.pcb.keepouts) keepoutStatus.set(k.recordId, k.kind);

  const cutoutStatus = new Map<string, DiffStatus>();
  for (const c of diff.pcb.cutouts) cutoutStatus.set(c.recordId, c.kind);

  const silkStatus = new Map<string, DiffStatus>();
  for (const s of diff.pcb.silks) silkStatus.set(s.recordId, s.kind);

  // Merge footprint libraries from target and base
  const fpLib = new Map<string, PcbFootprintDef>([
    ...base.pcb.footprints.entries(),
    ...target.pcb.footprints.entries(),
  ]);

  const allOutlines = [...new Set([...base.pcb.outlines.keys(), ...target.pcb.outlines.keys()])]
    .map((id) => ({
      id,
      ent: target.pcb.outlines.get(id) ?? base.pcb.outlines.get(id)!,
      status: outlineStatus.get(id) ?? 'unchanged',
    }))
    .filter((o) => matchBoard(o.ent.filePath));
  const allTracks = [...new Set([...base.pcb.tracks.keys(), ...target.pcb.tracks.keys()])]
    .map((id) => ({
      id,
      ent: target.pcb.tracks.get(id) ?? base.pcb.tracks.get(id)!,
      status: trackStatus.get(id) ?? 'unchanged',
    }))
    .filter((t) => matchBoard(t.ent.filePath));
  const allVias = [...new Set([...base.pcb.vias.keys(), ...target.pcb.vias.keys()])]
    .map((id) => ({
      id,
      ent: target.pcb.vias.get(id) ?? base.pcb.vias.get(id)!,
      status: viaStatus.get(id) ?? 'unchanged',
    }))
    .filter((v) => matchBoard(v.ent.filePath));
  const allPads = [...new Set([...base.pcb.pads.keys(), ...target.pcb.pads.keys()])]
    .map((id) => ({
      id,
      ent: target.pcb.pads.get(id) ?? base.pcb.pads.get(id)!,
      status: padStatus.get(id) ?? 'unchanged',
    }))
    .filter((p) => matchBoard(p.ent.filePath));
  const allPours = [...new Set([...base.pcb.pours.keys(), ...target.pcb.pours.keys()])]
    .map((id) => ({
      id,
      ent: target.pcb.pours.get(id) ?? base.pcb.pours.get(id)!,
      status: pourStatus.get(id) ?? 'unchanged',
    }))
    .filter((p) => matchBoard(p.ent.filePath));
  const allKeepouts = [...new Set([...base.pcb.keepouts.keys(), ...target.pcb.keepouts.keys()])]
    .map((id) => ({
      id,
      ent: target.pcb.keepouts.get(id) ?? base.pcb.keepouts.get(id)!,
      status: keepoutStatus.get(id) ?? 'unchanged',
    }))
    .filter((k) => matchBoard(k.ent.filePath));
  const allCutouts = [...new Set([...base.pcb.cutouts.keys(), ...target.pcb.cutouts.keys()])]
    .map((id) => ({
      id,
      ent: target.pcb.cutouts.get(id) ?? base.pcb.cutouts.get(id)!,
      status: cutoutStatus.get(id) ?? 'unchanged',
    }))
    .filter((c) => matchBoard(c.ent.filePath));
  const allSilks = [...new Set([...base.pcb.silks.keys(), ...target.pcb.silks.keys()])]
    .map((id) => ({
      id,
      ent: target.pcb.silks.get(id) ?? base.pcb.silks.get(id)!,
      status: silkStatus.get(id) ?? 'unchanged',
    }))
    .filter((s) => matchBoard(s.ent.filePath));

  const pcbComps: Array<{
    des: string;
    value: string;
    pcb: ComponentPcbPlacement;
    fp?: PcbFootprintDef;
    status: DiffStatus;
  }> = [];

  for (const des of [...new Set([...base.components.keys(), ...target.components.keys()])].sort()) {
    const ent = target.components.get(des) ?? base.components.get(des);
    if (!ent?.pcb || !matchBoard(ent.pcb.filePath)) continue;
    const fp = ent.pcb.footprintUuid ? fpLib.get(ent.pcb.footprintUuid) : undefined;
    pcbComps.push({
      des,
      value: ent.value,
      pcb: ent.pcb,
      fp,
      status: compStatus.get(des) ?? 'unchanged',
    });
  }

  // Compute accurate world bounding box including transformed footprint pads & silkscreen
  const xs: number[] = [];
  const ys: number[] = [];

  for (const o of allOutlines) {
    xs.push(o.ent.bbox.minX, o.ent.bbox.maxX);
    ys.push(o.ent.bbox.minY, o.ent.bbox.maxY);
  }
  for (const t of allTracks) {
    xs.push(t.ent.x1, t.ent.x2);
    ys.push(t.ent.y1, t.ent.y2);
  }
  for (const v of allVias) {
    xs.push(v.ent.x);
    ys.push(v.ent.y);
  }
  for (const p of allPads) {
    xs.push(p.ent.x - p.ent.width / 2, p.ent.x + p.ent.width / 2);
    ys.push(p.ent.y - p.ent.height / 2, p.ent.y + p.ent.height / 2);
  }
  for (const reg of [...allPours, ...allKeepouts, ...allCutouts]) {
    xs.push(reg.ent.bbox.minX, reg.ent.bbox.maxX);
    ys.push(reg.ent.bbox.minY, reg.ent.bbox.maxY);
  }
  for (const s of allSilks) {
    if (s.ent.x !== undefined && s.ent.y !== undefined) {
      xs.push(s.ent.x);
      ys.push(s.ent.y);
    }
    if (s.ent.points) {
      for (const pt of s.ent.points) {
        xs.push(pt.x);
        ys.push(pt.y);
      }
    }
  }
  for (const c of pcbComps) {
    xs.push(c.pcb.x);
    ys.push(c.pcb.y);
    const ang = c.pcb.angle ?? 0;
    if (c.fp) {
      for (const pad of c.fp.pads) {
        const pt = transformPoint(pad.x, pad.y, c.pcb.x, c.pcb.y, ang);
        xs.push(pt.x - pad.width / 2, pt.x + pad.width / 2);
        ys.push(pt.y - pad.height / 2, pt.y + pad.height / 2);
      }
      for (const pl of c.fp.polylines) {
        for (const p of pl.points) {
          const pt = transformPoint(p.x, p.y, c.pcb.x, c.pcb.y, ang);
          xs.push(pt.x);
          ys.push(pt.y);
        }
      }
    }
  }

  if (xs.length === 0 || ys.length === 0) {
    return {
      svg: `<svg id="pcb-svg" viewBox="0 0 800 450" class="cad-svg"><text x="400" y="225" text-anchor="middle" fill="#64748b" font-size="14">No PCB geometry detected in this project.</text></svg>`,
      viewBox: { minX: 0, minY: 0, width: 800, height: 450 },
    };
  }

  const rawMinX = Math.min(...xs);
  const rawMaxX = Math.max(...xs);
  const rawMinY = Math.min(...ys);
  const rawMaxY = Math.max(...ys);
  const span = Math.max(rawMaxX - rawMinX, rawMaxY - rawMinY, 400);
  const pad = span * 0.08;
  const minX = rawMinX - pad;
  const maxX = rawMaxX + pad;
  const minY = rawMinY - pad;
  const maxY = rawMaxY + pad;
  const width = maxX - minX;
  const height = maxY - minY;
  const flipY = (y: number) => maxY + minY - y;

  // 1. Board Outline Layer
  const outlineSvg = allOutlines
    .map((o) => {
      const pts = o.ent.points.map((p) => `${p.x.toFixed(2)},${flipY(p.y).toFixed(2)}`).join(' ');
      const dimLabel = `${(o.ent.widthMil * 0.0254).toFixed(1)} × ${(o.ent.heightMil * 0.0254).toFixed(1)} mm`;
      return `<g class="layer-outline">
        <polygon points="${pts}" class="board-substrate" />
        <polygon points="${pts}" fill="none" stroke="${
          o.status === 'added' ? '#16a34a' : o.status === 'removed' ? '#dc2626' : '#c026d3'
        }" stroke-width="${Math.max(4, span * 0.0028)}" />
        <text x="${(o.ent.bbox.minX + 12).toFixed(1)}" y="${(flipY(o.ent.bbox.maxY) - 18).toFixed(1)}" class="dim-label" font-size="${Math.max(24, span * 0.015).toFixed(1)}">BOARD OUTLINE · ${dimLabel}</text>
      </g>`;
    })
    .join('\n');

  // Build component -> connected nets index for Cross-Probe net highlighting
  const compToNets = new Map<string, Set<string>>();
  for (const netMap of [base.nets, target.nets]) {
    for (const [netName, netEnt] of netMap.entries()) {
      for (const pin of netEnt.pins) {
        const dotIdx = pin.indexOf('.');
        const des = dotIdx > 0 ? pin.slice(0, dotIdx) : '';
        if (!des) continue;
        const set = compToNets.get(des) ?? new Set<string>();
        set.add(netName);
        compToNets.set(des, set);
      }
    }
  }

  // 2. Copper Tracks Layer (Top/Bottom + Multi-Layer Inner1..N + SVG Arc support + Cross-Probe data-net)
  const trackSvg = allTracks
    .map((t) => {
      const isInner = t.ent.layerId >= 15;
      const layerCls = t.ent.layerId === 2 ? 'copper-bot' : isInner ? 'copper-inner' : 'copper-top';
      const innerColorAttr = isInner ? ` stroke="${escapeHtml(getInnerLayerColor(t.ent.layerId, target))}" data-layer="${t.ent.layerId}"` : '';
      const x1 = t.ent.x1.toFixed(2);
      const y1 = flipY(t.ent.y1).toFixed(2);
      const x2 = t.ent.x2.toFixed(2);
      const y2 = flipY(t.ent.y2).toFixed(2);
      const w = Math.max(6, t.ent.width);
      const netAttr = t.ent.netName ? ` data-net="${escapeHtml(t.ent.netName)}"` : '';
      const netCls = t.ent.netName ? ' net-geom' : '';
      if (
        t.ent.isArc &&
        typeof t.ent.arcAngle === 'number' &&
        Number.isFinite(t.ent.arcAngle) &&
        t.ent.arcAngle !== 0 &&
        Math.abs(t.ent.arcAngle) < 360
      ) {
        const d = Math.hypot(t.ent.x2 - t.ent.x1, t.ent.y2 - t.ent.y1);
        const sinHalf = Math.sin((Math.abs(t.ent.arcAngle) * Math.PI) / 360);
        if (d > 1e-4 && sinHalf > 1e-6) {
          const r = d / 2 / sinHalf;
          const largeArc = Math.abs(t.ent.arcAngle) > 180 ? 1 : 0;
          // flipY maps Y-up (EasyEDA) to Y-down (SVG), so CCW positive angle -> sweep=0
          const sweep = t.ent.arcAngle > 0 ? 0 : 1;
          return `<path d="M ${x1} ${y1} A ${r.toFixed(2)} ${r.toFixed(2)} 0 ${largeArc} ${sweep} ${x2} ${y2}" fill="none" class="${layerCls}${netCls}"${netAttr}${innerColorAttr} stroke-width="${w}" stroke-linecap="round" />`;
        }
      }
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="${layerCls}${netCls}"${netAttr}${innerColorAttr} stroke-width="${w}" stroke-linecap="round" />`;
    })
    .join('\n');

  // 3. Vias & Standalone Pads/Holes Layer (EasyEDA Pro multi-layer silver-gray + black drill)
  const viaSvg = allVias
    .map((v) => {
      const r = Math.max(10, v.ent.diameter / 2);
      const hr = Math.max(4, (v.ent.holeDiameter ?? v.ent.diameter * 0.5) / 2);
      const netAttr = v.ent.netName ? ` data-net="${escapeHtml(v.ent.netName)}"` : '';
      const netCls = v.ent.netName ? ' net-geom' : '';
      const diffRing =
        v.status === 'added'
          ? `<circle cx="${v.ent.x.toFixed(2)}" cy="${flipY(v.ent.y).toFixed(2)}" r="${(r + 6).toFixed(2)}" fill="none" stroke="#4ade80" stroke-width="3" stroke-dasharray="6,4" class="layer-diff" />`
          : v.status === 'removed'
            ? `<circle cx="${v.ent.x.toFixed(2)}" cy="${flipY(v.ent.y).toFixed(2)}" r="${(r + 6).toFixed(2)}" fill="none" stroke="#f87171" stroke-width="3" stroke-dasharray="6,4" class="layer-diff" />`
            : '';
      return `<g class="via-item${netCls}"${netAttr}>
        ${diffRing}
        <circle cx="${v.ent.x.toFixed(2)}" cy="${flipY(v.ent.y).toFixed(2)}" r="${r.toFixed(2)}" class="pad-multi" />
        <circle cx="${v.ent.x.toFixed(2)}" cy="${flipY(v.ent.y).toFixed(2)}" r="${hr.toFixed(2)}" class="drill-hole" />
      </g>`;
    })
    .join('\n');

  const standalonePadSvg = allPads
    .map((p) => {
      const sx = p.ent.x.toFixed(2);
      const sy = flipY(p.ent.y).toFixed(2);
      const netAttr = p.ent.netName ? ` data-net="${escapeHtml(p.ent.netName)}"` : '';
      const netCls = p.ent.netName ? ' net-geom' : '';
      const padClass =
        p.ent.layerId === 12
          ? 'pad-multi'
          : p.ent.layerId === 2
            ? 'pad-bot'
            : 'pad-top';
      const geom =
        p.ent.shape === 'ELLIPSE'
          ? `<ellipse cx="0" cy="0" rx="${(p.ent.width / 2).toFixed(2)}" ry="${(p.ent.height / 2).toFixed(2)}" class="${padClass}" />`
          : `<rect x="${(-p.ent.width / 2).toFixed(2)}" y="${(-p.ent.height / 2).toFixed(2)}" width="${p.ent.width.toFixed(2)}" height="${p.ent.height.toFixed(2)}" rx="3" class="${padClass}" />`;
      const diffRing =
        p.status === 'added'
          ? `<ellipse cx="0" cy="0" rx="${(p.ent.width / 2 + 10).toFixed(2)}" ry="${(p.ent.height / 2 + 10).toFixed(2)}" fill="none" stroke="#4ade80" stroke-width="3" stroke-dasharray="8,4" class="layer-diff" />`
          : p.status === 'removed'
            ? `<ellipse cx="0" cy="0" rx="${(p.ent.width / 2 + 10).toFixed(2)}" ry="${(p.ent.height / 2 + 10).toFixed(2)}" fill="none" stroke="#f87171" stroke-width="3" stroke-dasharray="8,4" class="layer-diff" />`
            : '';
      const hole =
        p.ent.holeWidth && p.ent.holeWidth > 0
          ? `<circle cx="0" cy="0" r="${(p.ent.holeWidth / 2).toFixed(2)}" class="drill-hole" />`
          : '';
      return `<g class="${netCls.trim()}"${netAttr} transform="translate(${sx},${sy}) rotate(${(-p.ent.angle).toFixed(1)})">${diffRing}${geom}${hole}</g>`;
    })
    .join('\n');

  // 3b. Copper Pours, Keepout Regions, Board Cutouts/Slots, Standalone Silkscreen
  const pourSvg = allPours
    .map((p) => {
      const pts = p.ent.points.map((pt) => `${pt.x.toFixed(2)},${flipY(pt.y).toFixed(2)}`).join(' ');
      const isInner = p.ent.layerId >= 15;
      const cls = p.ent.layerId === 2 ? 'pour-bot' : isInner ? 'pour-inner' : 'pour-top';
      const innerColorAttr = isInner
        ? ` fill="${escapeHtml(getInnerLayerColor(p.ent.layerId, target))}" stroke="${escapeHtml(getInnerLayerColor(p.ent.layerId, target))}" data-layer="${p.ent.layerId}"`
        : '';
      const netAttr = p.ent.netName ? ` data-net="${escapeHtml(p.ent.netName)}"` : '';
      const netCls = p.ent.netName ? ' net-geom' : '';
      return `<polygon points="${pts}" class="${cls}${netCls}"${netAttr}${innerColorAttr} />`;
    })
    .join('\n');

  const keepoutSvg = allKeepouts
    .map((k) => {
      const pts = k.ent.points.map((pt) => `${pt.x.toFixed(2)},${flipY(pt.y).toFixed(2)}`).join(' ');
      return `<polygon points="${pts}" class="keepout-poly" />`;
    })
    .join('\n');

  const cutoutSvg = allCutouts
    .map((c) => {
      const pts = c.ent.points.map((pt) => `${pt.x.toFixed(2)},${flipY(pt.y).toFixed(2)}`).join(' ');
      return `<polygon points="${pts}" class="cutout-poly" />`;
    })
    .join('\n');

  const standaloneSilkSvg = allSilks
    .map((s) => {
      if (s.ent.kind === 'text' && s.ent.text && s.ent.x !== undefined && s.ent.y !== undefined) {
        const cls = s.ent.layerId === 4 ? 'silk-text-bot' : 'silk-text';
        const diffMark =
          s.status === 'added'
            ? `<text x="${s.ent.x.toFixed(1)}" y="${flipY(s.ent.y).toFixed(1)}" font-size="${(s.ent.fontSize ?? 45).toFixed(1)}" fill="none" stroke="#4ade80" stroke-width="2" class="layer-diff">${escapeHtml(s.ent.text)}</text>`
            : s.status === 'removed'
              ? `<text x="${s.ent.x.toFixed(1)}" y="${flipY(s.ent.y).toFixed(1)}" font-size="${(s.ent.fontSize ?? 45).toFixed(1)}" class="silk-text-removed layer-diff">${escapeHtml(s.ent.text)}</text>`
              : '';
        return `${diffMark}<text x="${s.ent.x.toFixed(1)}" y="${flipY(s.ent.y).toFixed(1)}" font-size="${(s.ent.fontSize ?? 45).toFixed(1)}" class="${cls}">${escapeHtml(s.ent.text)}</text>`;
      }
      if (s.ent.points && s.ent.points.length >= 2) {
        const pts = s.ent.points.map((pt) => `${pt.x.toFixed(2)},${flipY(pt.y).toFixed(2)}`).join(' ');
        return `<polyline points="${pts}" fill="none" class="fp-silk" stroke-width="${Math.max(4, s.ent.width ?? 6)}" />`;
      }
      return '';
    })
    .join('\n');

  // 4. Real Footprints (Silkscreen + Real Pads + Drill Holes + Diff Bounding Box)
  const compGroups = pcbComps
    .map((c) => {
      const ang = c.pcb.angle ?? 0;
      const silkParts: string[] = [];
      const padParts: string[] = [];
      const cxs: number[] = [c.pcb.x];
      const cys: number[] = [c.pcb.y];

      if (c.fp) {
        const isBottomComp = (c.pcb.layerId ?? 1) === 2;
        // Silkscreen polylines
        for (const pl of c.fp.polylines) {
          const pts = pl.points.map((p) => {
            const w = transformPoint(p.x, p.y, c.pcb.x, c.pcb.y, ang);
            cxs.push(w.x);
            cys.push(w.y);
            return `${w.x.toFixed(2)},${flipY(w.y).toFixed(2)}`;
          });
          const tag = pl.closed ? 'polygon' : 'polyline';
          const cls =
            pl.layerId === 48 || pl.layerId === 49
              ? 'fp-assembly'
              : isBottomComp
                ? 'fp-silk-bot'
                : 'fp-silk';
          silkParts.push(
            `<${tag} points="${pts.join(' ')}" fill="none" class="${cls}" stroke-width="${Math.max(2, pl.width)}" />`,
          );
        }

        // Real Pads (SMD Top/Bottom & Through-hole with Drill)
        for (const padDef of c.fp.pads) {
          const wpt = transformPoint(padDef.x, padDef.y, c.pcb.x, c.pcb.y, ang);
          cxs.push(wpt.x - padDef.width / 2, wpt.x + padDef.width / 2);
          cys.push(wpt.y - padDef.height / 2, wpt.y + padDef.height / 2);

          const totalAngle = -(ang + padDef.angle); // flipY reverses rotation sign
          const sx = wpt.x.toFixed(2);
          const sy = flipY(wpt.y).toFixed(2);
          const padClass =
            padDef.layerId === 12
              ? 'pad-multi'
              : padDef.layerId === 2 || isBottomComp
                ? 'pad-bot'
                : 'pad-top';

          let padGeom = '';
          if (padDef.shape === 'ELLIPSE') {
            padGeom = `<ellipse cx="0" cy="0" rx="${(padDef.width / 2).toFixed(2)}" ry="${(padDef.height / 2).toFixed(2)}" class="${padClass}" />`;
          } else {
            const rx = padDef.shape === 'OVAL' ? Math.min(padDef.width, padDef.height) / 2 : 2;
            padGeom = `<rect x="${(-padDef.width / 2).toFixed(2)}" y="${(-padDef.height / 2).toFixed(2)}" width="${padDef.width.toFixed(2)}" height="${padDef.height.toFixed(2)}" rx="${rx.toFixed(2)}" class="${padClass}" />`;
          }

          let holeGeom = '';
          if (padDef.holeWidth && padDef.holeWidth > 0) {
            const hr = padDef.holeWidth / 2;
            holeGeom = `<circle cx="0" cy="0" r="${hr.toFixed(2)}" class="drill-hole" />`;
          }

          padParts.push(
            `<g transform="translate(${sx},${sy}) rotate(${totalAngle.toFixed(1)})">${padGeom}${holeGeom}</g>`,
          );
        }
      } else {
        // Fallback minimal cross if footprint section not embedded
        cxs.push(c.pcb.x - 40, c.pcb.x + 40);
        cys.push(c.pcb.y - 25, c.pcb.y + 25);
        silkParts.push(
          `<rect x="${(c.pcb.x - 40).toFixed(1)}" y="${(flipY(c.pcb.y) - 25).toFixed(1)}" width="80" height="50" fill="none" class="fp-silk" stroke-width="4" />`,
        );
      }

      const bMinX = Math.min(...cxs) - 18;
      const bMaxX = Math.max(...cxs) + 18;
      const bMinY = Math.min(...cys) - 18;
      const bMaxY = Math.max(...cys) + 18;
      const boxX = bMinX;
      const boxY = flipY(bMaxY);
      const boxW = Math.max(40, bMaxX - bMinX);
      const boxH = Math.max(40, bMaxY - bMinY);
      const centerX = (boxX + boxW / 2).toFixed(1);
      const centerY = (boxY + boxH / 2).toFixed(1);

      const labelSize = Math.max(24, Math.min(44, Math.min(boxW, boxH) * 0.35));
      const tagPrefix =
        c.status === 'added' ? '+' : c.status === 'removed' ? '-' : c.status === 'modified' ? '~' : '';
      const connectedNets = [...(compToNets.get(c.des) ?? [])].join(',');

      return `<g class="pcb-comp" data-id="${escapeHtml(c.des)}" data-nets="${escapeHtml(connectedNets)}" data-cx="${centerX}" data-cy="${centerY}" data-bw="${boxW.toFixed(1)}" data-bh="${boxH.toFixed(1)}">
        <g class="layer-silk">${silkParts.join('')}</g>
        <g class="layer-pads">${padParts.join('')}</g>
        <text x="${(boxX + 6).toFixed(1)}" y="${(boxY - 8).toFixed(1)}" class="comp-designator status-${c.status}" font-size="${labelSize.toFixed(1)}">${escapeHtml(tagPrefix + c.des)}</text>
      </g>`;
    })
    .join('\n');

  const svg = `<svg id="pcb-svg" viewBox="${minX.toFixed(1)} ${minY.toFixed(1)} ${width.toFixed(1)} ${height.toFixed(1)}" class="cad-svg">
    <defs>
      <pattern id="cadGrid" width="60" height="60" patternUnits="userSpaceOnUse">
        <circle cx="0" cy="0" r="2.2" class="grid-dot" fill="#2c3038" />
      </pattern>
      <pattern id="keepoutHatch" width="24" height="24" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="24" stroke="#dc2626" stroke-width="4" stroke-opacity="0.35" />
      </pattern>
    </defs>
    <rect x="${(minX - width).toFixed(1)}" y="${(minY - height).toFixed(1)}" width="${(width * 3).toFixed(1)}" height="${(height * 3).toFixed(1)}" fill="url(#cadGrid)" />
    ${outlineSvg}
    <g class="layer-pours">${pourSvg}</g>
    <g class="layer-keepouts">${keepoutSvg}</g>
    <g class="layer-cutouts">${cutoutSvg}</g>
    <g class="layer-tracks">${trackSvg}</g>
    <g class="layer-vias">${viaSvg}</g>
    <g class="layer-pads">${standalonePadSvg}</g>
    <g class="layer-silk">${standaloneSilkSvg}</g>
    ${compGroups}
  </svg>`;

  return { svg, viewBox: { minX, minY, width, height } };
}

export function renderRealSchematicSvg(base: CircuitIR, target: CircuitIR, diff: SemanticDiff): {
  svg: string;
  viewBox: { minX: number; minY: number; width: number; height: number };
} {
  const compStatus = new Map<string, DiffStatus>();
  for (const c of diff.components) compStatus.set(c.designator, c.kind);

  const wireIds = [...new Set([...base.schematic.wires.keys(), ...target.schematic.wires.keys()])];
  const allWires = wireIds.map((id) => {
    const b = base.schematic.wires.get(id);
    const t = target.schematic.wires.get(id);
    const status: DiffStatus = !b && t ? 'added' : b && !t ? 'removed' : 'unchanged';
    return { id, ent: (t ?? b)!, status };
  });

  const schComps = [...new Set([...base.components.keys(), ...target.components.keys()])]
    .sort()
    .map((des) => {
      const ent = target.components.get(des) ?? base.components.get(des);
      if (!ent || ent.x === undefined || ent.y === undefined) return null;
      return { des, value: ent.value, x: ent.x, y: ent.y, status: compStatus.get(des) ?? 'unchanged' };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  if (allWires.length === 0 && schComps.length === 0) {
    return {
      svg: `<svg id="sch-svg" viewBox="0 0 800 450" class="cad-svg"><text x="400" y="225" text-anchor="middle" fill="#8b949e" font-size="14">No schematic geometry detected in this project.</text></svg>`,
      viewBox: { minX: 0, minY: 0, width: 800, height: 450 },
    };
  }

  const xs: number[] = [];
  const ys: number[] = [];
  for (const w of allWires) {
    xs.push(w.ent.x1, w.ent.x2);
    ys.push(w.ent.y1, w.ent.y2);
  }
  for (const c of schComps) {
    xs.push(c.x - 40, c.x + 40);
    ys.push(c.y - 25, c.y + 25);
  }

  const rawMinX = Math.min(...xs);
  const rawMaxX = Math.max(...xs);
  const rawMinY = Math.min(...ys);
  const rawMaxY = Math.max(...ys);
  const span = Math.max(rawMaxX - rawMinX, rawMaxY - rawMinY, 200);
  const pad = span * 0.14;
  const minX = rawMinX - pad;
  const maxX = rawMaxX + pad;
  const minY = rawMinY - pad;
  const maxY = rawMaxY + pad;
  const width = maxX - minX;
  const height = maxY - minY;
  const flipY = (y: number) => maxY + minY - y;

  const wireSvg = allWires
    .map((w) => {
      const stroke = w.status === 'added' ? '#4ade80' : w.status === 'removed' ? '#f87171' : '#22c55e';
      const dash = w.status === 'removed' ? ' stroke-dasharray="6,4"' : '';
      return `<line x1="${w.ent.x1.toFixed(1)}" y1="${flipY(w.ent.y1).toFixed(1)}" x2="${w.ent.x2.toFixed(1)}" y2="${flipY(w.ent.y2).toFixed(1)}" stroke="${stroke}" stroke-width="${Math.max(1.5, span * 0.005).toFixed(1)}" stroke-linecap="round"${dash} />`;
    })
    .join('\n');

  // Build component -> connected nets index for Schematic Cross-Probe highlighting
  const compToNets = new Map<string, Set<string>>();
  for (const netMap of [base.nets, target.nets]) {
    for (const [netName, netEnt] of netMap.entries()) {
      for (const pin of netEnt.pins) {
        const dotIdx = pin.indexOf('.');
        const des = dotIdx > 0 ? pin.slice(0, dotIdx) : '';
        if (!des) continue;
        const set = compToNets.get(des) ?? new Set<string>();
        set.add(netName);
        compToNets.set(des, set);
      }
    }
  }

  const compSvg = schComps
    .map((c) => {
      const sx = c.x;
      const sy = flipY(c.y);
      const stroke =
        c.status === 'added'
          ? '#4ade80'
          : c.status === 'removed'
            ? '#f87171'
            : c.status === 'modified'
              ? '#fbbf24'
              : '#3b82f6';
      const bw = Math.max(28, span * 0.11);
      const bh = Math.max(18, span * 0.065);
      const fontSz = Math.max(7, span * 0.025);
      const prefix =
        c.status === 'added' ? '+' : c.status === 'removed' ? '-' : c.status === 'modified' ? '~' : '';
      const connectedNets = [...(compToNets.get(c.des) ?? [])].join(',');
      return `<g class="sch-comp" data-id="${escapeHtml(c.des)}" data-nets="${escapeHtml(connectedNets)}">
        <rect x="${(sx - bw / 2).toFixed(1)}" y="${(sy - bh / 2).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="3" fill="rgba(59,130,246,0.12)" stroke="${stroke}" stroke-width="${Math.max(1.2, span * 0.004).toFixed(1)}" />
        <text x="${sx.toFixed(1)}" y="${(sy - bh * 0.1).toFixed(1)}" text-anchor="middle" fill="${stroke}" font-size="${fontSz.toFixed(1)}" font-weight="700" font-family="ui-monospace,Consolas,monospace">${escapeHtml(prefix + c.des)}</text>
        <text x="${sx.toFixed(1)}" y="${(sy + bh * 0.28).toFixed(1)}" text-anchor="middle" fill="#cbd5e1" font-size="${(fontSz * 0.72).toFixed(1)}" font-family="ui-monospace,Consolas,monospace">${escapeHtml((c.value || '').slice(0, 12))}</text>
      </g>`;
    })
    .join('\n');

  const svg = `<svg id="sch-svg" viewBox="${minX.toFixed(1)} ${minY.toFixed(1)} ${width.toFixed(1)} ${height.toFixed(1)}" class="cad-svg">
    <defs>
      <pattern id="schGrid" width="25" height="25" patternUnits="userSpaceOnUse">
        <path d="M 25 0 L 0 0 0 25" fill="none" class="grid-line" stroke-width="0.6" />
      </pattern>
    </defs>
    <rect x="${(minX - width).toFixed(1)}" y="${(minY - height).toFixed(1)}" width="${(width * 3).toFixed(1)}" height="${(height * 3).toFixed(1)}" fill="url(#schGrid)" />
    <g class="layer-sch-wires">${wireSvg}</g>
    <g class="layer-sch-comps">${compSvg}</g>
  </svg>`;

  return { svg, viewBox: { minX, minY, width, height } };
}

export function renderHtmlDiffReport(
  base: CircuitIR,
  target: CircuitIR,
  diff: SemanticDiff,
  guard?: GuardReport,
): string {
  const { svg: pcbSvg, viewBox } = renderRealPcbSvg(base, target, diff);
  const { svg: schSvg, viewBox: schViewBox } = renderRealSchematicSvg(base, target, diff);

  const compRows = diff.components
    .map((c) => {
      const ent = c.after ?? c.before;
      const detail =
        c.kind === 'added'
          ? `${ent?.value ?? '-'} · ${ent?.footprint ?? '-'}`
          : c.kind === 'removed'
            ? `${ent?.value ?? '-'}`
            : c.changes
                .map((ch) => `${ch.field}: ${JSON.stringify(ch.before)} → ${JSON.stringify(ch.after)}`)
                .join('; ');
      return `<tr onclick="focusComponent('${escapeHtml(c.designator)}', this)">
        <td><span class="tag tag-${c.kind}">${c.kind.toUpperCase()}</span></td>
        <td class="mono bold">${escapeHtml(c.designator)}</td>
        <td>${escapeHtml(detail)}</td>
      </tr>`;
    })
    .join('\n');

  const netRows = diff.nets
    .map((n) => {
      const delta = [
        n.addedPins.length ? `+ ${n.addedPins.join(', ')}` : '',
        n.removedPins.length ? `- ${n.removedPins.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join(' | ');
      return `<tr onclick="focusNet('${escapeHtml(n.name)}', this)">
        <td><span class="tag tag-${n.kind}">${n.kind.toUpperCase()}</span></td>
        <td class="mono bold">${escapeHtml(n.name)}</td>
        <td class="mono small">${escapeHtml(delta || '—')}</td>
      </tr>`;
    })
    .join('\n');

  const ruleRows = diff.rules
    .map(
      (r) => `<tr>
      <td class="mono">${escapeHtml(r.key)}</td>
      <td class="mono">${escapeHtml(String(r.before?.value ?? 'none'))}</td>
      <td class="mono">${escapeHtml(String(r.after?.value ?? 'removed'))}</td>
      <td>${r.downgraded ? '<span class="tag tag-removed">DOWNGRADED</span>' : '<span class="tag tag-added">OK</span>'}</td>
    </tr>`,
    )
    .join('\n');

  const guardBlock = guard
    ? `<div class="panel">
        <div class="panel-hd">
          <span>Guardrail 门禁检查</span>
          <span class="tag ${guard.passed ? 'tag-added' : 'tag-removed'}">${guard.passed ? 'PASS' : 'BLOCKED'}</span>
        </div>
        <div class="panel-bd">
          ${
            guard.violations.length === 0
              ? '<div class="empty">全部保护区与电气底线规则校验通过。</div>'
              : `<ul class="v-list">${guard.violations
                  .map(
                    (v) =>
                      `<li class="v-${v.severity}"><code>[${escapeHtml(v.ruleId)}]</code> ${escapeHtml(v.message)}</li>`,
                  )
                  .join('')}</ul>`
          }
          ${
            guard.suggestedCommands.length > 0
              ? `<div class="rollback-box"><div class="small muted">建议局部回滚命令：</div><pre>${escapeHtml(guard.suggestedCommands.join('\n'))}</pre></div>`
              : ''
          }
        </div>
      </div>`
    : '';

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>edagit Diff — ${escapeHtml(diff.baseLabel)} → ${escapeHtml(diff.targetLabel)}</title>
  <style>
    :root {
      --eda-blue: #1677ff;
      --eda-blue-soft: rgba(22, 119, 255, 0.14);
      --bg: #1e1e1e;
      --bg-subtle: #252526;
      --border: #3c3c3c;
      --text: #e4e4e7;
      --text-muted: #9ca3af;
      --green: #3fb950;
      --red: #f85149;
      --amber: #d29922;
    }
    * { box-sizing: border-box; scrollbar-width: thin; scrollbar-color: #424245 transparent; }
    ::-webkit-scrollbar { width: 6px; height: 6px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb { background: #424245; border-radius: 3px; }
    ::-webkit-scrollbar-thumb:hover { background: #5a5a5f; }
    html, body { margin: 0; height: 100%; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; background: var(--bg); color: var(--text); font-size: 13px; }
    .app { display: flex; flex-direction: column; height: 100vh; }

    /* Top EDA Header Bar */
    .topbar { height: 48px; background: var(--bg); border-bottom: 1px solid var(--border); padding: 0 18px; display: flex; align-items: center; justify-content: space-between; flex-shrink: 0; }
    .brand { display: flex; align-items: center; gap: 10px; }
    .brand-mark { background: var(--eda-blue); color: #fff; font-weight: 700; font-size: 12px; padding: 3px 8px; border-radius: 4px; letter-spacing: 0.4px; }
    .brand-title { font-weight: 600; font-size: 14px; color: var(--text); }
    .ref-pill { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; background: var(--bg-subtle); border: 1px solid var(--border); padding: 2px 8px; border-radius: 4px; color: var(--text-muted); }
    .summary-strip { display: flex; gap: 14px; font-size: 12px; color: var(--text-muted); }
    .summary-strip strong { color: var(--text); }

    /* Main Split Workspace */
    .workspace { flex: 1; display: grid; grid-template-columns: 1fr 440px; min-height: 0; }
    @media (max-width: 1024px) { .workspace { grid-template-columns: 1fr; overflow-y: auto; } }

    /* Left: Real PCB CAD Viewport */
    .viewport-col { display: flex; flex-direction: column; border-right: 1px solid var(--border); min-height: 0; background: #1e1e1e; }
    .cad-toolbar { height: 38px; background: var(--bg-subtle); border-bottom: 1px solid var(--border); padding: 0 12px; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-shrink: 0; }
    .tool-group { display: flex; align-items: center; gap: 6px; }
    .btn { background: #2d2d30; border: 1px solid var(--border); color: var(--text); padding: 4px 10px; border-radius: 3px; font-size: 12px; cursor: pointer; line-height: 1.2; }
    .btn:hover { border-color: var(--eda-blue); color: #60a5fa; }
    .btn.active { background: var(--eda-blue); border-color: var(--eda-blue); color: #fff; }
    .chk { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: var(--text-muted); cursor: pointer; user-select: none; }
    .cad-stage { flex: 1; position: relative; overflow: hidden; cursor: grab; background: #f8fafc; }
    .cad-stage:active { cursor: grabbing; }
    .cad-stage.dark-pcb { background: #000000; }
    .cad-svg { width: 100%; height: 100%; display: block; }
    .cad-hint { position: absolute; left: 12px; bottom: 10px; background: rgba(37,37,38,0.9); border: 1px solid var(--border); padding: 3px 8px; border-radius: 3px; font-size: 11px; color: var(--text-muted); pointer-events: none; }

    /* SVG Real PCB Styling — Light Engineering Sheet Default */
    .grid-line { stroke: #e5ebf3; }
    .grid-dot { fill: #cbd5e1; }
    .board-substrate { fill: rgba(22, 119, 255, 0.04); }
    .dim-label { fill: #59636e; font-family: ui-monospace, Consolas, monospace; }
    .fp-silk { stroke: #334155; }
    .fp-assembly { stroke: #666666; }
    .pad-top { fill: #dc2626; fill-opacity: 0.85; stroke: #991b1b; stroke-width: 1; }
    .pad-bot { fill: #1677ff; fill-opacity: 0.85; stroke: #1d4ed8; stroke-width: 1; }
    .pad-multi { fill: #64748b; stroke: #334155; stroke-width: 1.5; }
    .pad-diff-added { fill: #16a34a; fill-opacity: 0.85; stroke: #15803d; stroke-width: 1.5; }
    .pad-diff-removed { fill: #dc2626; fill-opacity: 0.55; stroke: #b91c1c; stroke-width: 1.5; stroke-dasharray: 4,2; }
    .pour-top { fill: #dc2626; fill-opacity: 0.12; stroke: #dc2626; stroke-width: 3; stroke-opacity: 0.6; }
    .pour-bot { fill: #1677ff; fill-opacity: 0.12; stroke: #1677ff; stroke-width: 3; stroke-opacity: 0.6; }
    .keepout-poly { fill: url(#keepoutHatch); stroke: #dc2626; stroke-width: 4; stroke-dasharray: 10,6; }
    .cutout-poly { fill: #ffffff; stroke: #854d0e; stroke-width: 5; }
    .dark-pcb .cutout-poly { fill: #000000; stroke: #c026d3; }
    .silk-text { fill: #334155; font-family: ui-monospace, Consolas, monospace; font-weight: 600; }
    .dark-pcb .silk-text { fill: #facc15; }
    .silk-text-added { fill: #15803d; font-family: ui-monospace, Consolas, monospace; font-weight: 700; }
    .silk-text-removed { fill: #b91c1c; font-family: ui-monospace, Consolas, monospace; text-decoration: line-through; }
    .drill-hole { fill: #ffffff; stroke: #334155; stroke-width: 1; }
    .copper-top { stroke: #dc2626; opacity: 0.85; }
    .copper-bot { stroke: #1677ff; opacity: 0.85; }
    .diff-added-stroke { stroke: #16a34a; }
    .diff-removed-stroke { stroke: #dc2626; stroke-dasharray: 12,6; }
    .comp-designator { fill: #1f2328; font-weight: 700; font-family: ui-monospace, Consolas, monospace; }
    .comp-designator.status-added { fill: #15803d; }
    .comp-designator.status-removed { fill: #b91c1c; }
    .comp-designator.status-modified { fill: #b45309; }
    /* Native EasyEDA Pro Cross-Probe Highlight & Dim (crisp, plain, no glow, no boxes) */
    .has-highlight .pcb-comp,
    .has-highlight .sch-comp,
    .has-highlight .layer-tracks line,
    .has-highlight .layer-tracks path,
    .has-highlight .layer-vias .via-item,
    .has-highlight .layer-pours polygon,
    .has-highlight .layer-silk text,
    .has-highlight .layer-pads > g {
      opacity: 0.5;
      transition: opacity 0.1s ease;
    }
    .has-highlight .pcb-comp.focused,
    .has-highlight .sch-comp.focused,
    .has-highlight .net-geom.focused {
      opacity: 1 !important;
    }
    .has-highlight line.net-geom.focused.copper-top,
    .has-highlight path.net-geom.focused.copper-top {
      stroke: #ff9aa2 !important;
      opacity: 1 !important;
    }
    .has-highlight line.net-geom.focused.copper-bot,
    .has-highlight path.net-geom.focused.copper-bot {
      stroke: #80c4ff !important;
      opacity: 1 !important;
    }
    .has-highlight .via-item.focused .pad-multi,
    .has-highlight .net-geom.focused .pad-top,
    .has-highlight .net-geom.focused .pad-bot,
    .has-highlight .net-geom.focused .pad-multi {
      fill: #ffffff !important;
      stroke: #ffffff !important;
    }
    .has-highlight .pcb-comp.focused .pad-top,
    .has-highlight .pcb-comp.focused .pad-bot,
    .has-highlight .pcb-comp.focused .pad-multi {
      fill: #ff9aa2 !important;
      stroke: #ffffff !important;
    }
    .has-highlight .pcb-comp.focused .fp-silk {
      stroke: #ffffff !important;
    }
    .has-highlight .pcb-comp.focused .comp-designator {
      fill: #ffffff !important;
    }
    tbody tr.selected {
      background: rgba(22, 119, 255, 0.22);
      box-shadow: inset 2px 0 0 #1677ff;
    }

    /* Dark PCB Mode Override — EasyEDA Pro Default Layer Colors */
    .dark-pcb .grid-line { stroke: #181c24; }
    .dark-pcb .grid-dot { fill: #2c3038; }
    .dark-pcb .board-substrate { fill: rgba(255, 255, 255, 0.015); }
    .dark-pcb .dim-label { fill: #c026d3; }
    .dark-pcb .fp-silk { stroke: #facc15; }
    .fp-silk-bot { stroke: #0d9488; }
    .dark-pcb .fp-silk-bot { stroke: #38d9a9; }
    .pour-inner { fill-opacity: 0.35; stroke-width: 1.5; stroke-opacity: 0.75; }
    .copper-inner { opacity: 0.9; }
    .dark-pcb .fp-assembly { stroke: #666666; }
    .dark-pcb .pad-top { fill: #ff1a1a; fill-opacity: 0.95; stroke: #ff1a1a; }
    .dark-pcb .pad-bot { fill: #2979ff; fill-opacity: 0.95; stroke: #2979ff; }
    .dark-pcb .pad-multi { fill: #b8c0cc; stroke: #8f98a6; stroke-width: 1; }
    .dark-pcb .copper-top { stroke: #ff1a1a; opacity: 1; }
    .dark-pcb .copper-bot { stroke: #2979ff; opacity: 1; }
    .dark-pcb .pour-top { fill: #ff1a1a; fill-opacity: 0.65; stroke: #ff1a1a; stroke-width: 1.5; stroke-opacity: 0.85; }
    .dark-pcb .pour-bot { fill: #2979ff; fill-opacity: 0.65; stroke: #2979ff; stroke-width: 1.5; stroke-opacity: 0.85; }
    .dark-pcb .cutout-poly { fill: #000000; stroke: #c026d3; }
    .dark-pcb .drill-hole { fill: #000000; stroke: #b8c0cc; stroke-width: 1; }
    .dark-pcb .silk-text { fill: #facc15; }
    .dark-pcb .silk-text-bot { fill: #38d9a9; font-family: ui-monospace, Consolas, monospace; font-weight: 600; }
    .dark-pcb .comp-designator { fill: #facc15; }
    .dark-pcb .comp-designator.status-added { fill: #4ade80; }
    .dark-pcb .comp-designator.status-removed { fill: #f87171; }
    .dark-pcb .comp-designator.status-modified { fill: #fbbf24; }

    .hide-silk .layer-silk { display: none; }
    .hide-pads .layer-pads { display: none; }
    .hide-tracks .layer-tracks, .hide-tracks .layer-vias { display: none; }
    .hide-regions .layer-pours, .hide-regions .layer-keepouts, .hide-regions .layer-cutouts { display: none; }
    .hide-diff .layer-diff { display: none; }

    /* Right: Structured Review Sidebar */
    .sidebar { overflow-y: auto; padding: 14px; background: var(--bg); }
    .panel { border: 1px solid var(--border); border-radius: 3px; margin-bottom: 14px; background: #252526; }
    .panel-hd { background: #2d2d30; border-bottom: 1px solid var(--border); padding: 8px 12px; font-weight: 600; font-size: 12px; color: var(--text); display: flex; align-items: center; justify-content: space-between; }
    .panel-bd { padding: 0; }
    .empty { padding: 12px; color: var(--text-muted); font-size: 12px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th { text-align: left; padding: 6px 10px; background: #252526; border-bottom: 1px solid var(--border); color: var(--text-muted); font-weight: 600; }
    td { padding: 7px 10px; border-bottom: 1px solid #323234; vertical-align: top; color: var(--text); }
    tr:last-child td { border-bottom: none; }
    tbody tr:hover { background: var(--eda-blue-soft); cursor: pointer; }
    .mono { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }
    .bold { font-weight: 600; }
    .small { font-size: 11px; }
    .muted { color: var(--text-muted); }
    .tag { display: inline-block; padding: 1px 6px; border-radius: 3px; font-size: 11px; font-weight: 600; }
    .tag-added { background: rgba(63, 185, 80, 0.18); color: #3fb950; }
    .tag-removed { background: rgba(248, 81, 73, 0.18); color: #f85149; }
    .tag-modified { background: rgba(210, 153, 34, 0.2); color: #e3b341; }
    .v-list { margin: 0; padding: 10px 12px 10px 26px; font-size: 12px; }
    .v-error { color: #ff7b72; margin-bottom: 4px; }
    .v-warning { color: #e3b341; margin-bottom: 4px; }
    .rollback-box { border-top: 1px solid var(--border); padding: 8px 12px; background: #1e1e1e; }
    .rollback-box pre { margin: 4px 0 0; font-family: ui-monospace, Consolas, monospace; font-size: 11px; color: #60a5fa; white-space: pre-wrap; }
  </style>
</head>
<body>
  <div class="app">
    <header class="topbar">
      <div class="brand">
        <span class="brand-mark">edagit</span>
        <span class="brand-title">PCB 变更审查视图</span>
        <span class="ref-pill">${escapeHtml(diff.baseLabel)} → ${escapeHtml(diff.targetLabel)}</span>
      </div>
      <div class="summary-strip">
        <span>器件 <strong>+${diff.summary.componentsAdded} / -${diff.summary.componentsRemoved} / ~${diff.summary.componentsModified}</strong></span>
        <span>网络 <strong>+${diff.summary.netsAdded} / -${diff.summary.netsRemoved} / ~${diff.summary.netsModified}</strong></span>
        <span>走线/过孔 <strong>+${diff.summary.pcbRoutesAdded}/-${diff.summary.pcbRoutesRemoved} (${diff.summary.pcbTracksAdded} seg) · +${diff.summary.pcbViasAdded}/-${diff.summary.pcbViasRemoved}</strong></span>
        <span>规则 <strong>${diff.summary.rulesChanged}</strong></span>
      </div>
    </header>

    <div class="workspace">
      <div class="viewport-col">
        <div class="cad-toolbar">
          <div class="tool-group">
            <button class="btn active" id="btn-view-pcb" onclick="switchCadView('pcb')">PCB 视图</button>
            <button class="btn" id="btn-view-sch" onclick="switchCadView('sch')">原理图视图</button>
            <button class="btn" onclick="resetView()">适应画布</button>
            <button class="btn" onclick="zoomBy(0.8)">放大 +</button>
            <button class="btn" onclick="zoomBy(1.25)">缩小 -</button>
            <button class="btn" id="btn-theme" onclick="togglePcbTheme()">切换浅色图纸</button>
          </div>
          <div class="tool-group">
            <label class="chk"><input type="checkbox" checked onchange="toggleLayer('hide-pads', !this.checked)" />焊盘</label>
            <label class="chk"><input type="checkbox" checked onchange="toggleLayer('hide-silk', !this.checked)" />丝印</label>
            <label class="chk"><input type="checkbox" checked onchange="toggleLayer('hide-tracks', !this.checked)" />走线/过孔</label>
            <label class="chk"><input type="checkbox" checked onchange="toggleLayer('hide-regions', !this.checked)" />铺铜/禁区/挖槽</label>
            <label class="chk"><input type="checkbox" checked onchange="toggleLayer('hide-diff', !this.checked)" />Diff标注</label>
          </div>
        </div>
        <div class="cad-stage dark-pcb" id="cad-stage">
          ${pcbSvg}
          <div class="cad-hint">滚轮缩放 · 左键拖拽平移 · 点击右侧器件自动居中聚焦</div>
        </div>
      </div>

      <aside class="sidebar">
        ${guardBlock}
        <div class="panel">
          <div class="panel-hd"><span>器件变更 (Components)</span><span>${diff.components.length}</span></div>
          <div class="panel-bd">
            ${
              diff.components.length === 0
                ? '<div class="empty">无器件变更</div>'
                : `<table><thead><tr><th>状态</th><th>位号</th><th>变更详情</th></tr></thead><tbody>${compRows}</tbody></table>`
            }
          </div>
        </div>

        <div class="panel">
          <div class="panel-hd"><span>网络拓扑变更 (Nets)</span><span>${diff.nets.length}</span></div>
          <div class="panel-bd">
            ${
              diff.nets.length === 0
                ? '<div class="empty">无网络变更</div>'
                : `<table><thead><tr><th>状态</th><th>网络名</th><th>引脚变化</th></tr></thead><tbody>${netRows}</tbody></table>`
            }
          </div>
        </div>

        <div class="panel">
          <div class="panel-hd"><span>PCB 物理属性变更 (Geometry)</span><span>${
            diff.summary.pcbOutlinesChanged +
            diff.summary.pcbRoutesAdded +
            diff.summary.pcbRoutesRemoved +
            diff.summary.pcbViasAdded +
            diff.summary.pcbViasRemoved +
            diff.summary.pcbPadsChanged +
            diff.summary.pcbPoursChanged +
            diff.summary.pcbKeepoutsChanged +
            diff.summary.pcbCutoutsChanged +
            diff.summary.pcbSilksChanged +
            diff.summary.pcbTeardropsChanged
          }</span></div>
          <div class="panel-bd">
            <table>
              <thead><tr><th>类型</th><th>变更统计</th></tr></thead>
              <tbody>
                <tr><td>板框 (Outline)</td><td class="mono">${diff.summary.pcbOutlinesChanged}</td></tr>
                <tr><td>走线 (Routes)</td><td class="mono">+${diff.summary.pcbRoutesAdded} / -${diff.summary.pcbRoutesRemoved} (${diff.summary.pcbTracksAdded} seg)</td></tr>
                <tr><td>过孔 (Vias)</td><td class="mono">+${diff.summary.pcbViasAdded} / -${diff.summary.pcbViasRemoved}</td></tr>
                <tr><td>独立焊盘/安装孔 (Pads)</td><td class="mono">${diff.summary.pcbPadsChanged}</td></tr>
                <tr><td>铺铜/填充 (Pours/Fills)</td><td class="mono">${diff.summary.pcbPoursChanged}</td></tr>
                <tr><td>禁止区 (Keepouts)</td><td class="mono">${diff.summary.pcbKeepoutsChanged}</td></tr>
                <tr><td>挖槽/槽孔 (Cutouts)</td><td class="mono">${diff.summary.pcbCutoutsChanged}</td></tr>
                <tr><td>独立丝印/文字 (Silk)</td><td class="mono">${diff.summary.pcbSilksChanged}</td></tr>
                <tr><td>泪滴 (Teardrops)</td><td class="mono">${diff.summary.pcbTeardropsChanged}</td></tr>
              </tbody>
            </table>
          </div>
        </div>

        <div class="panel">
          <div class="panel-hd"><span>设计规则变更 (Rules)</span><span>${diff.rules.length}</span></div>
          <div class="panel-bd">
            ${
              diff.rules.length === 0
                ? '<div class="empty">无规则变更</div>'
                : `<table><thead><tr><th>规则</th><th>变更前</th><th>变更后</th><th>状态</th></tr></thead><tbody>${ruleRows}</tbody></table>`
            }
          </div>
        </div>
      </aside>
    </div>
  </div>

  <script>
    const viewSvgs = {
      pcb: { svg: ${JSON.stringify(pcbSvg)}, viewBox: ${JSON.stringify(viewBox)} },
      sch: { svg: ${JSON.stringify(schSvg)}, viewBox: ${JSON.stringify(schViewBox)} },
    };
    let activeView = 'pcb';
    let initVB = { ...viewSvgs.pcb.viewBox };
    let vb = { ...initVB };
    const stage = document.getElementById('cad-stage');

    function getActiveSvg() {
      return stage.querySelector('svg');
    }
    function applyVB() {
      const el = getActiveSvg();
      if (el) el.setAttribute('viewBox', vb.minX + ' ' + vb.minY + ' ' + vb.width + ' ' + vb.height);
    }
    function switchCadView(name) {
      activeView = name;
      const entry = viewSvgs[name];
      if (!entry) return;
      document.getElementById('btn-view-pcb').classList.toggle('active', name === 'pcb');
      document.getElementById('btn-view-sch').classList.toggle('active', name === 'sch');
      stage.innerHTML = entry.svg + '<div class="cad-hint">滚轮缩放 · 左键拖拽平移 · 点击右侧器件自动居中聚焦</div>';
      initVB = { ...entry.viewBox };
      vb = { ...initVB };
      applyVB();
    }
    function resetView() {
      vb = { ...initVB };
      applyVB();
    }
    function zoomBy(factor, cxRatio = 0.5, cyRatio = 0.5) {
      const newW = vb.width * factor;
      const newH = vb.height * factor;
      vb.minX += (vb.width - newW) * cxRatio;
      vb.minY += (vb.height - newH) * cyRatio;
      vb.width = newW;
      vb.height = newH;
      applyVB();
    }
    stage.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = stage.getBoundingClientRect();
      const rx = (e.clientX - rect.left) / rect.width;
      const ry = (e.clientY - rect.top) / rect.height;
      zoomBy(e.deltaY > 0 ? 1.15 : 0.87, rx, ry);
    }, { passive: false });

    let dragging = false, moved = false, startX = 0, startY = 0, startVB = null;
    stage.addEventListener('mousedown', (e) => {
      dragging = true; moved = false; startX = e.clientX; startY = e.clientY; startVB = { ...vb };
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      if (Math.hypot(e.clientX - startX, e.clientY - startY) > 4) moved = true;
      const rect = stage.getBoundingClientRect();
      const dx = (e.clientX - startX) * (startVB.width / rect.width);
      const dy = (e.clientY - startY) * (startVB.height / rect.height);
      vb.minX = startVB.minX - dx;
      vb.minY = startVB.minY - dy;
      applyVB();
    });
    window.addEventListener('mouseup', () => {
      if (dragging && !moved) clearHighlight();
      dragging = false;
    });

    function togglePcbTheme() {
      const dark = stage.classList.toggle('dark-pcb');
      document.getElementById('btn-theme').textContent = dark ? '切换浅色图纸' : '切换深色铜层';
    }
    function toggleLayer(cls, hidden) {
      stage.classList.toggle(cls, hidden);
    }
    function clearHighlight() {
      stage.classList.remove('has-highlight');
      document.querySelectorAll('.focused').forEach(el => el.classList.remove('focused'));
      document.querySelectorAll('tbody tr.selected').forEach(el => el.classList.remove('selected'));
    }
    function frameElements(els) {
      if (!els.length) return;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const el of els) {
        try {
          const b = el.getBBox();
          if (b.width === 0 && b.height === 0) continue;
          minX = Math.min(minX, b.x);
          minY = Math.min(minY, b.y);
          maxX = Math.max(maxX, b.x + b.width);
          maxY = Math.max(maxY, b.y + b.height);
        } catch {}
      }
      if (!Number.isFinite(minX)) return;
      const bw = Math.max(maxX - minX, 200);
      const bh = Math.max(maxY - minY, 140);
      const pad = Math.max(bw, bh) * 0.45;
      vb.width = bw + pad * 2;
      vb.height = bh + pad * 1.4;
      vb.minX = minX - pad;
      vb.minY = minY - pad * 0.7;
      applyVB();
    }
    function focusComponent(id, rowEl) {
      clearHighlight();
      if (rowEl) rowEl.classList.add('selected');
      const matches = [...stage.querySelectorAll('.pcb-comp[data-id="' + CSS.escape(id) + '"], .sch-comp[data-id="' + CSS.escape(id) + '"]')];
      if (!matches.length) return;
      stage.classList.add('has-highlight');
      matches.forEach(el => el.classList.add('focused'));
      frameElements(matches);
    }
    function focusNet(netName, rowEl) {
      clearHighlight();
      if (rowEl) rowEl.classList.add('selected');
      const matched = [];
      stage.querySelectorAll('[data-net]').forEach(el => {
        if (el.getAttribute('data-net') === netName) {
          el.classList.add('focused');
          matched.push(el);
        }
      });
      if (matched.length > 0) {
        stage.classList.add('has-highlight');
      }
    }
  </script>
</body>
</html>`;
}
