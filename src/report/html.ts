import type { CircuitIR, GuardReport, SemanticDiff } from '../types.js';

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

interface SvgNode {
  designator: string;
  value: string;
  x: number;
  y: number;
  status: 'unchanged' | 'added' | 'removed' | 'modified';
}

function buildSvgOverlay(base: CircuitIR, target: CircuitIR, diff: SemanticDiff): string {
  const statusMap = new Map<string, SvgNode['status']>();
  for (const c of diff.components) {
    statusMap.set(c.designator, c.kind);
  }

  const nodes: SvgNode[] = [];
  const allDesignators = new Set([...base.components.keys(), ...target.components.keys()]);
  let fallbackIdx = 0;

  for (const designator of [...allDesignators].sort()) {
    const ent = target.components.get(designator) ?? base.components.get(designator);
    if (!ent) continue;
    const status = statusMap.get(designator) ?? 'unchanged';
    const x = ent.x ?? 80 + (fallbackIdx % 5) * 140;
    const y = ent.y ?? 80 + Math.floor(fallbackIdx / 5) * 90;
    fallbackIdx += 1;
    nodes.push({ designator, value: ent.value, x, y, status });
  }

  if (nodes.length === 0) {
    return `<svg viewBox="0 0 600 240" class="canvas"><text x="300" y="120" text-anchor="middle" fill="#94a3b8" font-size="14">No placed electronic components detected in schematic/PCB.</text></svg>`;
  }

  const xs = nodes.map((n) => n.x);
  const ys = nodes.map((n) => n.y);
  const minX = Math.min(...xs) - 90;
  const maxX = Math.max(...xs) + 130;
  const minY = Math.min(...ys) - 70;
  const maxY = Math.max(...ys) + 90;
  const width = Math.max(400, maxX - minX);
  const height = Math.max(260, maxY - minY);

  const colors: Record<SvgNode['status'], { fill: string; stroke: string; text: string }> = {
    unchanged: { fill: '#1e293b', stroke: '#475569', text: '#94a3b8' },
    added: { fill: 'rgba(16,185,129,0.22)', stroke: '#10b981', text: '#6ee7b7' },
    removed: { fill: 'rgba(239,68,68,0.22)', stroke: '#ef4444', text: '#fca5a5' },
    modified: { fill: 'rgba(245,158,11,0.22)', stroke: '#f59e0b', text: '#fcd34d' },
  };

  const rects = nodes
    .map((n) => {
      const c = colors[n.status];
      const badge =
        n.status === 'added' ? '+' : n.status === 'removed' ? '-' : n.status === 'modified' ? '~' : '';
      return `<g class="node" data-id="${escapeHtml(n.designator)}" data-status="${n.status}">
        <rect x="${n.x - 42}" y="${n.y - 22}" width="84" height="44" rx="6" fill="${c.fill}" stroke="${c.stroke}" stroke-width="2" />
        <text x="${n.x}" y="${n.y - 3}" text-anchor="middle" fill="${c.text}" font-size="12" font-weight="700">${escapeHtml(badge + n.designator)}</text>
        <text x="${n.x}" y="${n.y + 13}" text-anchor="middle" fill="#cbd5e1" font-size="10">${escapeHtml(n.value.slice(0, 14))}</text>
      </g>`;
    })
    .join('\n');

  return `<svg viewBox="${minX} ${minY} ${width} ${height}" class="canvas">
    <defs>
      <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
        <path d="M 40 0 L 0 0 0 40" fill="none" stroke="#1e293b" stroke-width="1"/>
      </pattern>
    </defs>
    <rect x="${minX}" y="${minY}" width="${width}" height="${height}" fill="url(#grid)" />
    ${rects}
  </svg>`;
}

export function renderHtmlDiffReport(
  base: CircuitIR,
  target: CircuitIR,
  diff: SemanticDiff,
  guard?: GuardReport,
): string {
  const svg = buildSvgOverlay(base, target, diff);
  const compRows = diff.components
    .map((c) => {
      const detail =
        c.kind === 'added'
          ? `${c.after?.value ?? ''} (${c.after?.footprint ?? '-'}, ${c.after?.lcscPart ?? 'no-LCSC'})`
          : c.kind === 'removed'
            ? `${c.before?.value ?? ''}`
            : c.changes.map((ch) => `${ch.field}: ${JSON.stringify(ch.before)} → ${JSON.stringify(ch.after)}`).join('; ');
      return `<tr class="row-${c.kind}" onclick="highlightNode('${escapeHtml(c.designator)}')">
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
      return `<tr class="row-${n.kind}">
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
                .map(
                  (v) =>
                    `<li class="v-${v.severity}"><strong>[${escapeHtml(v.ruleId)}]</strong> ${escapeHtml(v.message)}</li>`,
                )
                .join('')}</ul>`
        }
        ${
          guard.suggestedCommands.length > 0
            ? `<div class="cmd-box"><strong>Suggested Scoped Rollback:</strong><pre>${escapeHtml(
                guard.suggestedCommands.join('\n'),
              )}</pre></div>`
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
    .layout { display: grid; grid-template-columns: 1.2fr 1fr; gap: 20px; padding: 0 28px 28px; }
    @media (max-width: 960px) { .layout { grid-template-columns: 1fr; } }
    .card { background: #111c31; border: 1px solid #1e293b; border-radius: 10px; padding: 16px; margin-bottom: 16px; }
    .canvas { width: 100%; height: 420px; background: #0b1220; border-radius: 8px; border: 1px solid #1e293b; }
    .legend { display: flex; gap: 16px; font-size: 12px; margin-bottom: 10px; color: #cbd5e1; }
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
    .node.active rect { stroke-width: 4; filter: drop-shadow(0 0 8px #38bdf8); }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>edagit Hardware Semantic Diff</h1>
      <div class="muted">${escapeHtml(diff.baseLabel)} → ${escapeHtml(diff.targetLabel)}</div>
    </div>
    <div class="muted">#嘉立创EDA AI生态热身赛</div>
  </header>
  <div class="stats">
    <div class="stat">Components: <strong>+${diff.summary.componentsAdded} / -${diff.summary.componentsRemoved} / ~${diff.summary.componentsModified}</strong></div>
    <div class="stat">Nets: <strong>+${diff.summary.netsAdded} / -${diff.summary.netsRemoved} / ~${diff.summary.netsModified}</strong></div>
    <div class="stat">Rules Changed: <strong>${diff.summary.rulesChanged}</strong> (Downgraded: <strong>${diff.summary.rulesDowngraded}</strong>)</div>
  </div>
  <div class="layout">
    <div>
      <section class="card">
        <h2>2D Circuit Overlay (Red = Removed, Green = Added, Yellow = Modified)</h2>
        <div class="legend">
          <span><i class="dot" style="background:#10b981"></i>Added</span>
          <span><i class="dot" style="background:#ef4444"></i>Removed</span>
          <span><i class="dot" style="background:#f59e0b"></i>Modified</span>
          <span><i class="dot" style="background:#475569"></i>Unchanged</span>
        </div>
        ${svg}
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
    function highlightNode(id) {
      document.querySelectorAll('.node').forEach(el => el.classList.remove('active'));
      const target = document.querySelector('.node[data-id="' + CSS.escape(id) + '"]');
      if (target) target.classList.add('active');
    }
  </script>
</body>
</html>`;
}
