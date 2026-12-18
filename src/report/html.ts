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

function renderRealPcbSvg(base: CircuitIR, target: CircuitIR, diff: SemanticDiff): {
  svg: string;
  viewBox: { minX: number; minY: number; width: number; height: number };
} {
  const compStatus = new Map<string, DiffStatus>();
  for (const c of diff.components) compStatus.set(c.designator, c.kind);

  const outlineStatus = new Map<string, DiffStatus>();
  for (const o of diff.pcb.outlines) outlineStatus.set(o.recordId, o.kind);

  const trackStatus = new Map<string, DiffStatus>();
  for (const t of diff.pcb.tracks) trackStatus.set(t.recordId, t.kind);

  const viaStatus = new Map<string, DiffStatus>();
  for (const v of diff.pcb.vias) viaStatus.set(v.recordId, v.kind);

  // Merge footprint libraries from target and base
  const fpLib = new Map<string, PcbFootprintDef>([
    ...base.pcb.footprints.entries(),
    ...target.pcb.footprints.entries(),
  ]);

  const allOutlines = [...new Set([...base.pcb.outlines.keys(), ...target.pcb.outlines.keys()])].map(
    (id) => ({
      id,
      ent: target.pcb.outlines.get(id) ?? base.pcb.outlines.get(id)!,
      status: outlineStatus.get(id) ?? 'unchanged',
    }),
  );
  const allTracks = [...new Set([...base.pcb.tracks.keys(), ...target.pcb.tracks.keys()])].map(
    (id) => ({
      id,
      ent: target.pcb.tracks.get(id) ?? base.pcb.tracks.get(id)!,
      status: trackStatus.get(id) ?? 'unchanged',
    }),
  );
  const allVias = [...new Set([...base.pcb.vias.keys(), ...target.pcb.vias.keys()])].map((id) => ({
    id,
    ent: target.pcb.vias.get(id) ?? base.pcb.vias.get(id)!,
    status: viaStatus.get(id) ?? 'unchanged',
  }));

  const pcbComps: Array<{
    des: string;
    value: string;
    pcb: ComponentPcbPlacement;
    fp?: PcbFootprintDef;
    status: DiffStatus;
  }> = [];

  for (const des of [...new Set([...base.components.keys(), ...target.components.keys()])].sort()) {
    const ent = target.components.get(des) ?? base.components.get(des);
    if (!ent?.pcb) continue;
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
          o.status === 'added' ? '#16a34a' : o.status === 'removed' ? '#dc2626' : '#854d0e'
        }" stroke-width="${Math.max(4, span * 0.0028)}" />
        <text x="${(o.ent.bbox.minX + 12).toFixed(1)}" y="${(flipY(o.ent.bbox.maxY) - 18).toFixed(1)}" class="dim-label" font-size="${Math.max(24, span * 0.015).toFixed(1)}">BOARD OUTLINE · ${dimLabel}</text>
      </g>`;
    })
    .join('\n');

  // 2. Copper Tracks Layer
  const trackSvg = allTracks
    .map((t) => {
      const cls =
        t.status === 'added'
          ? 'diff-added-stroke'
          : t.status === 'removed'
            ? 'diff-removed-stroke'
            : t.ent.layerId === 2
              ? 'copper-bot'
              : 'copper-top';
      return `<line x1="${t.ent.x1.toFixed(2)}" y1="${flipY(t.ent.y1).toFixed(2)}" x2="${t.ent.x2.toFixed(2)}" y2="${flipY(t.ent.y2).toFixed(2)}" class="${cls}" stroke-width="${Math.max(6, t.ent.width)}" stroke-linecap="round" />`;
    })
    .join('\n');

  // 3. Vias Layer
  const viaSvg = allVias
    .map((v) => {
      const r = Math.max(10, v.ent.diameter / 2);
      const hr = Math.max(4, (v.ent.holeDiameter ?? v.ent.diameter * 0.5) / 2);
      return `<g class="via-item">
        <circle cx="${v.ent.x.toFixed(2)}" cy="${flipY(v.ent.y).toFixed(2)}" r="${r.toFixed(2)}" fill="#64748b" />
        <circle cx="${v.ent.x.toFixed(2)}" cy="${flipY(v.ent.y).toFixed(2)}" r="${hr.toFixed(2)}" class="drill-hole" />
      </g>`;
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
        // Silkscreen polylines
        for (const pl of c.fp.polylines) {
          const pts = pl.points.map((p) => {
            const w = transformPoint(p.x, p.y, c.pcb.x, c.pcb.y, ang);
            cxs.push(w.x);
            cys.push(w.y);
            return `${w.x.toFixed(2)},${flipY(w.y).toFixed(2)}`;
          });
          const tag = pl.closed ? 'polygon' : 'polyline';
          const cls = pl.layerId === 48 || pl.layerId === 49 ? 'fp-assembly' : 'fp-silk';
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
              : padDef.layerId === 2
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

      const diffOverlay =
        c.status !== 'unchanged'
          ? `<rect x="${boxX.toFixed(1)}" y="${boxY.toFixed(1)}" width="${boxW.toFixed(1)}" height="${boxH.toFixed(1)}" rx="6" class="diff-box diff-${c.status}" />`
          : '';

      const labelSize = Math.max(24, Math.min(44, Math.min(boxW, boxH) * 0.35));
      const tagPrefix =
        c.status === 'added' ? '+' : c.status === 'removed' ? '-' : c.status === 'modified' ? '~' : '';

      return `<g class="pcb-comp" data-id="${escapeHtml(c.des)}" data-cx="${centerX}" data-cy="${centerY}" data-bw="${boxW.toFixed(1)}" data-bh="${boxH.toFixed(1)}">
        <g class="layer-silk">${silkParts.join('')}</g>
        <g class="layer-pads">${padParts.join('')}</g>
        <g class="layer-diff">${diffOverlay}</g>
        <text x="${(boxX + 6).toFixed(1)}" y="${(boxY - 8).toFixed(1)}" class="comp-designator status-${c.status}" font-size="${labelSize.toFixed(1)}">${escapeHtml(tagPrefix + c.des)}</text>
      </g>`;
    })
    .join('\n');

  const svg = `<svg id="pcb-svg" viewBox="${minX.toFixed(1)} ${minY.toFixed(1)} ${width.toFixed(1)} ${height.toFixed(1)}" class="cad-svg">
    <defs>
      <pattern id="cadGrid" width="100" height="100" patternUnits="userSpaceOnUse">
        <path d="M 100 0 L 0 0 0 100" fill="none" class="grid-line" stroke-width="1.5" />
      </pattern>
    </defs>
    <rect x="${(minX - width).toFixed(1)}" y="${(minY - height).toFixed(1)}" width="${(width * 3).toFixed(1)}" height="${(height * 3).toFixed(1)}" fill="url(#cadGrid)" />
    ${outlineSvg}
    <g class="layer-tracks">${trackSvg}</g>
    <g class="layer-vias">${viaSvg}</g>
    ${compGroups}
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
      return `<tr onclick="focusComponent('${escapeHtml(c.designator)}')">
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
      return `<tr>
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
      --eda-blue-soft: #e6f4ff;
      --bg: #ffffff;
      --bg-subtle: #f5f7fa;
      --border: #dce3ec;
      --text: #1f2328;
      --text-muted: #59636e;
      --green: #16a34a;
      --red: #dc2626;
      --amber: #d97706;
    }
    * { box-sizing: border-box; }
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
    .viewport-col { display: flex; flex-direction: column; border-right: 1px solid var(--border); min-height: 0; background: #fafbfd; }
    .cad-toolbar { height: 38px; background: var(--bg-subtle); border-bottom: 1px solid var(--border); padding: 0 12px; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-shrink: 0; }
    .tool-group { display: flex; align-items: center; gap: 6px; }
    .btn { background: #fff; border: 1px solid var(--border); color: var(--text); padding: 4px 10px; border-radius: 4px; font-size: 12px; cursor: pointer; line-height: 1.2; }
    .btn:hover { border-color: var(--eda-blue); color: var(--eda-blue); }
    .btn.active { background: var(--eda-blue); border-color: var(--eda-blue); color: #fff; }
    .chk { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: var(--text-muted); cursor: pointer; user-select: none; }
    .cad-stage { flex: 1; position: relative; overflow: hidden; cursor: grab; background: #f8fafc; }
    .cad-stage:active { cursor: grabbing; }
    .cad-stage.dark-pcb { background: #141923; }
    .cad-svg { width: 100%; height: 100%; display: block; }
    .cad-hint { position: absolute; left: 12px; bottom: 10px; background: rgba(255,255,255,0.9); border: 1px solid var(--border); padding: 3px 8px; border-radius: 4px; font-size: 11px; color: var(--text-muted); pointer-events: none; }

    /* SVG Real PCB Styling — Light Engineering Sheet Default */
    .grid-line { stroke: #e5ebf3; }
    .board-substrate { fill: rgba(22, 119, 255, 0.04); }
    .dim-label { fill: #59636e; font-family: ui-monospace, Consolas, monospace; }
    .fp-silk { stroke: #334155; }
    .fp-assembly { stroke: #94a3b8; stroke-dasharray: 6,4; }
    .pad-top { fill: #dc2626; fill-opacity: 0.85; stroke: #991b1b; stroke-width: 1; }
    .pad-bot { fill: #1677ff; fill-opacity: 0.85; stroke: #1d4ed8; stroke-width: 1; }
    .pad-multi { fill: #64748b; stroke: #334155; stroke-width: 1.5; }
    .drill-hole { fill: #ffffff; stroke: #334155; stroke-width: 1; }
    .copper-top { stroke: #dc2626; opacity: 0.85; }
    .copper-bot { stroke: #1677ff; opacity: 0.85; }
    .diff-added-stroke { stroke: #16a34a; }
    .diff-removed-stroke { stroke: #dc2626; stroke-dasharray: 12,6; }
    .comp-designator { fill: #1f2328; font-weight: 700; font-family: ui-monospace, Consolas, monospace; }
    .comp-designator.status-added { fill: #15803d; }
    .comp-designator.status-removed { fill: #b91c1c; }
    .comp-designator.status-modified { fill: #b45309; }
    .diff-box { fill-opacity: 0.08; stroke-width: 5; stroke-dasharray: 14,7; }
    .diff-box.diff-added { fill: #16a34a; stroke: #16a34a; }
    .diff-box.diff-removed { fill: #dc2626; stroke: #dc2626; }
    .diff-box.diff-modified { fill: #d97706; stroke: #d97706; }
    .pcb-comp.focused .diff-box, .pcb-comp.focused .fp-silk { stroke: #1677ff !important; stroke-width: 8 !important; }

    /* Dark PCB Mode Override */
    .dark-pcb .grid-line { stroke: #1e2636; }
    .dark-pcb .board-substrate { fill: rgba(16, 85, 55, 0.35); }
    .dark-pcb .dim-label { fill: #94a3b8; }
    .dark-pcb .fp-silk { stroke: #f1f5f9; }
    .dark-pcb .fp-assembly { stroke: #64748b; }
    .dark-pcb .drill-hole { fill: #141923; stroke: #94a3b8; }
    .dark-pcb .comp-designator { fill: #f8fafc; }
    .dark-pcb .comp-designator.status-added { fill: #4ade80; }
    .dark-pcb .comp-designator.status-removed { fill: #f87171; }
    .dark-pcb .comp-designator.status-modified { fill: #fbbf24; }

    .hide-silk .layer-silk { display: none; }
    .hide-pads .layer-pads { display: none; }
    .hide-tracks .layer-tracks, .hide-tracks .layer-vias { display: none; }
    .hide-diff .layer-diff { display: none; }

    /* Right: Structured Review Sidebar */
    .sidebar { overflow-y: auto; padding: 14px; background: var(--bg); }
    .panel { border: 1px solid var(--border); border-radius: 6px; margin-bottom: 14px; background: #fff; }
    .panel-hd { background: var(--bg-subtle); border-bottom: 1px solid var(--border); padding: 8px 12px; font-weight: 600; font-size: 12px; color: var(--text); display: flex; align-items: center; justify-content: space-between; }
    .panel-bd { padding: 0; }
    .empty { padding: 12px; color: var(--text-muted); font-size: 12px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th { text-align: left; padding: 6px 10px; background: #fafbfd; border-bottom: 1px solid var(--border); color: var(--text-muted); font-weight: 600; }
    td { padding: 7px 10px; border-bottom: 1px solid #eef2f6; vertical-align: top; }
    tr:last-child td { border-bottom: none; }
    tbody tr:hover { background: var(--eda-blue-soft); cursor: pointer; }
    .mono { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }
    .bold { font-weight: 600; }
    .small { font-size: 11px; }
    .muted { color: var(--text-muted); }
    .tag { display: inline-block; padding: 1px 6px; border-radius: 3px; font-size: 11px; font-weight: 600; }
    .tag-added { background: #dcfce7; color: #15803d; }
    .tag-removed { background: #fee2e2; color: #b91c1c; }
    .tag-modified { background: #fef3c7; color: #b45309; }
    .v-list { margin: 0; padding: 10px 12px 10px 26px; font-size: 12px; }
    .v-error { color: #b91c1c; margin-bottom: 4px; }
    .v-warning { color: #b45309; margin-bottom: 4px; }
    .rollback-box { border-top: 1px solid var(--border); padding: 8px 12px; background: var(--bg-subtle); }
    .rollback-box pre { margin: 4px 0 0; font-family: ui-monospace, Consolas, monospace; font-size: 11px; color: var(--eda-blue); white-space: pre-wrap; }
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
            <button class="btn" onclick="resetView()">适应画布</button>
            <button class="btn" onclick="zoomBy(0.8)">放大 +</button>
            <button class="btn" onclick="zoomBy(1.25)">缩小 -</button>
            <button class="btn" id="btn-theme" onclick="togglePcbTheme()">切换深色铜层</button>
          </div>
          <div class="tool-group">
            <label class="chk"><input type="checkbox" checked onchange="toggleLayer('hide-pads', !this.checked)" />焊盘</label>
            <label class="chk"><input type="checkbox" checked onchange="toggleLayer('hide-silk', !this.checked)" />丝印</label>
            <label class="chk"><input type="checkbox" checked onchange="toggleLayer('hide-tracks', !this.checked)" />走线/过孔</label>
            <label class="chk"><input type="checkbox" checked onchange="toggleLayer('hide-diff', !this.checked)" />Diff标注</label>
          </div>
        </div>
        <div class="cad-stage" id="cad-stage">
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
    const initVB = ${JSON.stringify(viewBox)};
    let vb = { ...initVB };
    const svg = document.getElementById('pcb-svg');
    const stage = document.getElementById('cad-stage');

    function applyVB() {
      svg.setAttribute('viewBox', vb.minX + ' ' + vb.minY + ' ' + vb.width + ' ' + vb.height);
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

    let dragging = false, startX = 0, startY = 0, startVB = null;
    stage.addEventListener('mousedown', (e) => {
      dragging = true; startX = e.clientX; startY = e.clientY; startVB = { ...vb };
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const rect = stage.getBoundingClientRect();
      const dx = (e.clientX - startX) * (startVB.width / rect.width);
      const dy = (e.clientY - startY) * (startVB.height / rect.height);
      vb.minX = startVB.minX - dx;
      vb.minY = startVB.minY - dy;
      applyVB();
    });
    window.addEventListener('mouseup', () => { dragging = false; });

    function togglePcbTheme() {
      const dark = stage.classList.toggle('dark-pcb');
      document.getElementById('btn-theme').textContent = dark ? '切换浅色图纸' : '切换深色铜层';
    }
    function toggleLayer(cls, hidden) {
      stage.classList.toggle(cls, hidden);
    }
    function focusComponent(id) {
      document.querySelectorAll('.pcb-comp').forEach(el => el.classList.remove('focused'));
      const el = document.querySelector('.pcb-comp[data-id="' + CSS.escape(id) + '"]');
      if (!el) return;
      el.classList.add('focused');
      const cx = Number(el.getAttribute('data-cx'));
      const cy = Number(el.getAttribute('data-cy'));
      const bw = Number(el.getAttribute('data-bw'));
      const bh = Number(el.getAttribute('data-bh'));
      const pad = Math.max(bw, bh, 220) * 1.4;
      vb.width = pad * 1.6;
      vb.height = pad;
      vb.minX = cx - vb.width / 2;
      vb.minY = cy - vb.height / 2;
      applyVB();
    }
  </script>
</body>
</html>`;
}
