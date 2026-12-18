import type { CircuitIR, GuardReport, SemanticDiff } from '../types.js';

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

type DiffStatus = 'unchanged' | 'added' | 'removed' | 'modified';

const STATUS_STYLE: Record<DiffStatus, { fill: string; stroke: string; text: string }> = {
  unchanged: { fill: '#1e293b', stroke: '#475569', text: '#94a3b8' },
  added: { fill: 'rgba(16,185,129,0.22)', stroke: '#10b981', text: '#6ee7b7' },
  removed: { fill: 'rgba(239,68,68,0.22)', stroke: '#ef4444', text: '#fca5a5' },
  modified: { fill: 'rgba(245,158,11,0.22)', stroke: '#f59e0b', text: '#fcd34d' },
};

function buildSchematicSvg(base: CircuitIR, target: CircuitIR, diff: SemanticDiff): string {
  const statusMap = new Map<string, DiffStatus>();
  for (const c of diff.components) statusMap.set(c.designator, c.kind);

  const nodes: Array<{ designator: string; value: string; x: number; y: number; status: DiffStatus }> = [];
  let idx = 0;
  for (const designator of [...new Set([...base.components.keys(), ...target.components.keys()])].sort()) {
    const ent = target.components.get(designator) ?? base.components.get(designator);
    if (!ent) continue;
    const x = ent.x ?? 80 + (idx % 5) * 140;
    const y = ent.y ?? 80 + Math.floor(idx / 5) * 90;
    idx += 1;
    nodes.push({ designator, value: ent.value, x, y, status: statusMap.get(designator) ?? 'unchanged' });
  }

  if (nodes.length === 0) {
    return `<svg viewBox="0 0 600 240" class="canvas"><text x="300" y="120" text-anchor="middle" fill="#94a3b8" font-size="14">No schematic components detected.</text></svg>`;
  }

  const minX = Math.min(...nodes.map((n) => n.x)) - 90;
  const maxX = Math.max(...nodes.map((n) => n.x)) + 130;
  const minY = Math.min(...nodes.map((n) => n.y)) - 70;
  const maxY = Math.max(...nodes.map((n) => n.y)) + 90;
  const width = Math.max(400, maxX - minX);
  const height = Math.max(260, maxY - minY);

  // Flip Y so y-axis-up schematic coordinates render upright
  const flipY = (y: number) => maxY + minY - y;

  const rects = nodes
    .map((n) => {
      const c = STATUS_STYLE[n.status];
      const badge = n.status === 'added' ? '+' : n.status === 'removed' ? '-' : n.status === 'modified' ? '~' : '';
      const sy = flipY(n.y);
      return `<g class="node" data-id="${escapeHtml(n.designator)}">
        <rect x="${n.x - 44}" y="${sy - 22}" width="88" height="44" rx="6" fill="${c.fill}" stroke="${c.stroke}" stroke-width="2" />
        <text x="${n.x}" y="${sy - 3}" text-anchor="middle" fill="${c.text}" font-size="12" font-weight="700">${escapeHtml(badge + n.designator)}</text>
        <text x="${n.x}" y="${sy + 13}" text-anchor="middle" fill="#cbd5e1" font-size="10">${escapeHtml(n.value.slice(0, 14))}</text>
      </g>`;
    })
    .join('\n');

  return `<svg viewBox="${minX} ${minY} ${width} ${height}" class="canvas">
    <defs><pattern id="schGrid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M 40 0 L 0 0 0 40" fill="none" stroke="#1e293b" stroke-width="1"/></pattern></defs>
    <rect x="${minX}" y="${minY}" width="${width}" height="${height}" fill="url(#schGrid)" />
    ${rects}
  </svg>`;
}

function buildPcbSvg(base: CircuitIR, target: CircuitIR, diff: SemanticDiff): string {
  const compStatus = new Map<string, DiffStatus>();
  for (const c of diff.components) compStatus.set(c.designator, c.kind);

  const outlineStatus = new Map<string, DiffStatus>();
  for (const o of diff.pcb.outlines) outlineStatus.set(o.recordId, o.kind);

  const trackStatus = new Map<string, DiffStatus>();
  for (const t of diff.pcb.tracks) trackStatus.set(t.recordId, t.kind);

  const viaStatus = new Map<string, DiffStatus>();
  for (const v of diff.pcb.vias) viaStatus.set(v.recordId, v.kind);

  const allOutlines = [...new Set([...base.pcb.outlines.keys(), ...target.pcb.outlines.keys()])]
    .map((id) => ({ id, ent: target.pcb.outlines.get(id) ?? base.pcb.outlines.get(id)!, status: outlineStatus.get(id) ?? 'unchanged' }));
  const allTracks = [...new Set([...base.pcb.tracks.keys(), ...target.pcb.tracks.keys()])]
    .map((id) => ({ id, ent: target.pcb.tracks.get(id) ?? base.pcb.tracks.get(id)!, status: trackStatus.get(id) ?? 'unchanged' }));
  const allVias = [...new Set([...base.pcb.vias.keys(), ...target.pcb.vias.keys()])]
    .map((id) => ({ id, ent: target.pcb.vias.get(id) ?? base.pcb.vias.get(id)!, status: viaStatus.get(id) ?? 'unchanged' }));

  const pcbComps = [...new Set([...base.components.keys(), ...target.components.keys()])]
    .map((des) => {
      const ent = target.components.get(des) ?? base.components.get(des);
      return ent?.pcb ? { des, value: ent.value, pcb: ent.pcb, status: compStatus.get(des) ?? 'unchanged' } : null;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  if (allOutlines.length === 0 && allTracks.length === 0 && allVias.length === 0 && pcbComps.length === 0) {
    return `<svg viewBox="0 0 600 240" class="canvas"><text x="300" y="120" text-anchor="middle" fill="#94a3b8" font-size="14">No PCB geometry detected in this project.</text></svg>`;
  }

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
  }

  const pad = 160;
  const minX = Math.min(...xs) - pad;
  const maxX = Math.max(...xs) + pad;
  const minY = Math.min(...ys) - pad;
  const maxY = Math.max(...ys) + pad;
  const width = Math.max(400, maxX - minX);
  const height = Math.max(260, maxY - minY);
  const flipY = (y: number) => maxY + minY - y;

  const outlineSvg = allOutlines
    .map((o) => {
      const pts = o.ent.points.map((p) => `${p.x},${flipY(p.y)}`).join(' ');
      const stroke =
        o.status === 'added' ? '#10b981' : o.status === 'removed' ? '#ef4444' : o.status === 'modified' ? '#f59e0b' : '#eab308';
      const dimLabel = `${(o.ent.widthMil * 0.0254).toFixed(1)}mm × ${(o.ent.heightMil * 0.0254).toFixed(1)}mm`;
      return `<g>
        <polygon points="${pts}" fill="rgba(15,23,42,0.75)" stroke="${stroke}" stroke-width="10" stroke-dasharray="${o.status === 'unchanged' ? '' : '24,12'}" />
        <text x="${o.ent.bbox.minX + 20}" y="${flipY(o.ent.bbox.maxY) - 24}" fill="${stroke}" font-size="36" font-weight="600">BOARD_OUTLINE (${dimLabel})</text>
      </g>`;
    })
    .join('\n');

  const trackSvg = allTracks
    .map((t) => {
      const stroke =
        t.status === 'added' ? '#10b981' : t.status === 'removed' ? '#ef4444' : t.status === 'modified' ? '#f59e0b' : t.ent.layerId === 2 ? '#3b82f6' : '#ef4444';
      const opacity = t.status === 'unchanged' ? '0.45' : '0.95';
      return `<line x1="${t.ent.x1}" y1="${flipY(t.ent.y1)}" x2="${t.ent.x2}" y2="${flipY(t.ent.y2)}" stroke="${stroke}" stroke-width="${Math.max(8, t.ent.width)}" stroke-linecap="round" opacity="${opacity}" />`;
    })
    .join('\n');

  const viaSvg = allVias
    .map((v) => {
      const stroke =
        v.status === 'added' ? '#10b981' : v.status === 'removed' ? '#ef4444' : v.status === 'modified' ? '#f59e0b' : '#cbd5e1';
      const r = Math.max(12, v.ent.diameter / 2);
      return `<g><circle cx="${v.ent.x}" cy="${flipY(v.ent.y)}" r="${r}" fill="#0f172a" stroke="${stroke}" stroke-width="6" /></g>`;
    })
    .join('\n');

  const compSvg = pcbComps
    .map((c) => {
      const st = STATUS_STYLE[c.status];
      const sy = flipY(c.pcb.y);
      const badge = c.status === 'added' ? '+' : c.status === 'removed' ? '-' : c.status === 'modified' ? '~' : '';
      return `<g class="node" data-id="${escapeHtml(c.des)}">
        <rect x="${c.pcb.x - 95}" y="${sy - 48}" width="190" height="96" rx="14" fill="${st.fill}" stroke="${st.stroke}" stroke-width="6" />
        <text x="${c.pcb.x}" y="${sy - 6}" text-anchor="middle" fill="${st.text}" font-size="36" font-weight="700">${escapeHtml(badge + c.des)}</text>
        <text x="${c.pcb.x}" y="${sy + 30}" text-anchor="middle" fill="#cbd5e1" font-size="24">${escapeHtml(c.value.slice(0, 12))}</text>
      </g>`;
    })
    .join('\n');

  return `<svg viewBox="${minX} ${minY} ${width} ${height}" class="canvas">
    <defs><pattern id="pcbGrid" width="100" height="100" patternUnits="userSpaceOnUse"><path d="M 100 0 L 0 0 0 100" fill="none" stroke="#1e293b" stroke-width="3"/></pattern></defs>
    <rect x="${minX}" y="${minY}" width="${width}" height="${height}" fill="url(#pcbGrid)" />
    ${outlineSvg}
    ${trackSvg}
    ${viaSvg}
    ${compSvg}
  </svg>`;
}

export function renderHtmlDiffReport(
  base: CircuitIR,
  target: CircuitIR,
  diff: SemanticDiff,
  guard?: GuardReport,
): string {
  const hasPcb =
    base.pcb.outlines.size > 0 ||
    target.pcb.outlines.size > 0 ||
    base.pcb.tracks.size > 0 ||
    target.pcb.tracks.size > 0 ||
    [...target.components.values()].some((c) => c.pcb);

  const pcbSvg = buildPcbSvg(base, target, diff);
  const schSvg = buildSchematicSvg(base, target, diff);

  const compRows = diff.components
    .map((c) => {
      const detail =
        c.kind === 'added'
          ? `${c.after?.value ?? ''} (${c.after?.footprint ?? '-'}, ${c.after?.lcscPart ?? 'no-LCSC'})`
          : c.kind === 'removed'
            ? `${c.before?.value ?? ''}`
            : c.changes.map((ch) => `${ch.field}: ${JSON.stringify(ch.before)} → ${JSON.stringify(ch.after)}`).join('; ');
      return `<tr onclick="highlightNode('${escapeHtml(c.designator)}')">
        <td><span class="badge ${c.kind}">${c.kind.toUpperCase()}</span></td>
        <td><code>${escapeHtml(c.designator)}</code></td>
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
        <td><span class="badge ${n.kind}">${n.kind.toUpperCase()}</span></td>
        <td><code>${escapeHtml(n.name)}</code></td>
        <td>${escapeHtml(delta || 'unchanged')}</td>
      </tr>`;
    })
    .join('\n');

  const guardSection = guard
    ? `<section class="card">
        <h2>Guardrail Check: <span class="badge ${guard.passed ? 'added' : 'removed'}">${guard.passed ? 'PASS' : 'BLOCKED'}</span></h2>
        ${
          guard.violations.length === 0
            ? '<p class="muted">Zero policy violations detected.</p>'
            : `<ul class="violations">${guard.violations
                .map((v) => `<li class="v-${v.severity}"><strong>[${escapeHtml(v.ruleId)}]</strong> ${escapeHtml(v.message)}</li>`)
                .join('')}</ul>`
        }
        ${
          guard.suggestedCommands.length > 0
            ? `<div class="cmd-box"><strong>Suggested Scoped Rollback:</strong><pre>${escapeHtml(guard.suggestedCommands.join('\n'))}</pre></div>`
            : ''
        }
      </section>`
    : '';

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>edagit Semantic Diff — ${escapeHtml(diff.baseLabel)} → ${escapeHtml(diff.targetLabel)}</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0f172a; color: #e2e8f0; }
    header { padding: 20px 28px; border-bottom: 1px solid #1e293b; display: flex; justify-content: space-between; align-items: center; }
    h1 { margin: 0; font-size: 20px; }
    h2 { margin: 0 0 12px; font-size: 16px; }
    .muted { color: #94a3b8; font-size: 13px; }
    .stats { display: flex; gap: 12px; flex-wrap: wrap; padding: 16px 28px; }
    .stat { background: #1e293b; padding: 10px 16px; border-radius: 8px; font-size: 13px; }
    .layout { display: grid; grid-template-columns: 1.25fr 1fr; gap: 20px; padding: 0 28px 28px; }
    @media (max-width: 960px) { .layout { grid-template-columns: 1fr; } }
    .card { background: #111c31; border: 1px solid #1e293b; border-radius: 10px; padding: 16px; margin-bottom: 16px; }
    .tabs { display: flex; gap: 8px; margin-bottom: 12px; }
    .tab-btn { background: #1e293b; color: #cbd5e1; border: 1px solid #334155; padding: 6px 14px; border-radius: 6px; cursor: pointer; font-size: 13px; font-weight: 600; }
    .tab-btn.active { background: #2563eb; border-color: #3b82f6; color: #fff; }
    .view-pane { display: none; }
    .view-pane.active { display: block; }
    .canvas { width: 100%; height: 430px; background: #0b1220; border-radius: 8px; border: 1px solid #1e293b; }
    .legend { display: flex; gap: 16px; font-size: 12px; margin-bottom: 10px; color: #cbd5e1; flex-wrap: wrap; }
    .dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 6px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #1e293b; }
    tr:hover { background: rgba(148,163,184,0.08); cursor: pointer; }
    .badge { padding: 2px 7px; border-radius: 4px; font-size: 11px; font-weight: 700; }
    .badge.added { background: rgba(16,185,129,0.2); color: #34d399; }
    .badge.removed { background: rgba(239,68,68,0.2); color: #f87171; }
    .badge.modified { background: rgba(245,158,11,0.2); color: #fbbf24; }
    .violations { margin: 8px 0; padding-left: 18px; font-size: 13px; }
    .v-error { color: #fca5a5; margin-bottom: 4px; }
    .v-warning { color: #fcd34d; margin-bottom: 4px; }
    .cmd-box { margin-top: 10px; background: #0b1220; padding: 10px; border-radius: 6px; font-size: 12px; }
    pre { margin: 6px 0 0; color: #38bdf8; overflow-x: auto; }
    .node.active rect { stroke-width: 8; filter: drop-shadow(0 0 10px #38bdf8); }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>edagit Hardware Semantic & PCB Diff</h1>
      <div class="muted">${escapeHtml(diff.baseLabel)} → ${escapeHtml(diff.targetLabel)}</div>
    </div>
    <div class="muted">#嘉立创EDA AI生态热身赛</div>
  </header>
  <div class="stats">
    <div class="stat">Components: <strong>+${diff.summary.componentsAdded} / -${diff.summary.componentsRemoved} / ~${diff.summary.componentsModified}</strong></div>
    <div class="stat">Nets: <strong>+${diff.summary.netsAdded} / -${diff.summary.netsRemoved} / ~${diff.summary.netsModified}</strong></div>
    <div class="stat">PCB Geometry: <strong>Outlines ${diff.summary.pcbOutlinesChanged} | Tracks +${diff.summary.pcbTracksAdded}/-${diff.summary.pcbTracksRemoved} | Vias +${diff.summary.pcbViasAdded}/-${diff.summary.pcbViasRemoved}</strong></div>
    <div class="stat">Rules Changed: <strong>${diff.summary.rulesChanged}</strong> (Downgraded: <strong>${diff.summary.rulesDowngraded}</strong>)</div>
  </div>
  <div class="layout">
    <div>
      <section class="card">
        <div class="tabs">
          <button class="tab-btn ${hasPcb ? 'active' : ''}" onclick="switchView('pcb', this)">PCB Physical Overlay</button>
          <button class="tab-btn ${hasPcb ? '' : 'active'}" onclick="switchView('sch', this)">Schematic Overlay</button>
        </div>
        <div class="legend">
          <span><i class="dot" style="background:#10b981"></i>Added</span>
          <span><i class="dot" style="background:#ef4444"></i>Removed</span>
          <span><i class="dot" style="background:#f59e0b"></i>Modified</span>
          <span><i class="dot" style="background:#eab308"></i>Board Outline</span>
          <span><i class="dot" style="background:#475569"></i>Unchanged</span>
        </div>
        <div id="view-pcb" class="view-pane ${hasPcb ? 'active' : ''}">${pcbSvg}</div>
        <div id="view-sch" class="view-pane ${hasPcb ? '' : 'active'}">${schSvg}</div>
      </section>
      ${guardSection}
    </div>
    <div>
      <section class="card">
        <h2>Component Changes (${diff.components.length})</h2>
        ${
          diff.components.length === 0
            ? '<p class="muted">No component changes.</p>'
            : `<table><thead><tr><th>Kind</th><th>Designator</th><th>Detail</th></tr></thead><tbody>${compRows}</tbody></table>`
        }
      </section>
      <section class="card">
        <h2>Net Changes (${diff.nets.length})</h2>
        ${
          diff.nets.length === 0
            ? '<p class="muted">No net changes.</p>'
            : `<table><thead><tr><th>Kind</th><th>Net</th><th>Pins Delta</th></tr></thead><tbody>${netRows}</tbody></table>`
        }
      </section>
    </div>
  </div>
  <script>
    function switchView(name, btn) {
      document.querySelectorAll('.view-pane').forEach(el => el.classList.remove('active'));
      document.querySelectorAll('.tab-btn').forEach(el => el.classList.remove('active'));
      document.getElementById('view-' + name).classList.add('active');
      btn.classList.add('active');
    }
    function highlightNode(id) {
      document.querySelectorAll('.node').forEach(el => el.classList.remove('active'));
      document.querySelectorAll('.node[data-id="' + CSS.escape(id) + '"]').forEach(el => el.classList.add('active'));
    }
  </script>
</body>
</html>`;
}
