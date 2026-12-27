import './samples.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { evaluateGuard, loadGuardPolicy, parseEprj3Directory, renderRealSchematicSvg } from '../dist/index.js';

const out = fs.mkdtempSync(path.resolve('review-runs', 'bench-'));
console.log(out);
const policyPath = path.join(out, 'policy.yaml');
fs.writeFileSync(policyPath, 'version: 1\nchecks: { requireBomMetadata: false }\n');
const { policy } = loadGuardPolicy(policyPath);
const data = { node: process.version, platform: process.platform, results: [] };
const cases = [
  ['badge', 'PCB1', 4, 1, 295, 2475, 380, ['R1','R2']],
  ['samples/RA6E2-eprj3', 'PCB1', 2, 0, 35, 677, 113],
  ['samples/RA6E2-eprj3', 'PCB1_1', 2, 0, 35, 677, 113],
  ['samples/RA6E2-eprj3', 'PCB2', 2, 1, 35, 0, 0],
  ['samples/RA6E2-eprj3', 'PCB3', 2, 1, 35, 0, 0],
  ['samples/H610-eprj3', 'PCB', 6, 34, 1060, 32427, 6646, ['R612','R610']],
];
function measure(project, board, layers, sheets, components, tracks, vias, refs) {
  const root = path.resolve('review-runs/reference', project);
  const boardFile = 'pcb/' + board + '.epcb2';
  const parseMs = [];
  let ir;
  for (let i = 0; i < 3; i++) {
    ir = undefined;
    global.gc?.();
    const t = performance.now();
    ir = parseEprj3Directory(root, { boardFile });
    parseMs.push(+(performance.now() - t).toFixed(1));
    assert.deepEqual(ir.diagnostics, []);
    assert.deepEqual(ir.pcb.boards, [boardFile]);
  }
  assert.deepEqual([ir.rules.get('pcb.copperLayers').value, ir.components.size, ir.pcb.tracks.size, ir.pcb.vias.size],
    [layers, components, tracks, vias]);
  const check = evaluateGuard(ir, ir, policy);
  assert.deepEqual(check.violations, []);
  assert.ok(Object.values(check.diff.summary).every(v => v === 0));
  const t = performance.now();
  const first = renderRealSchematicSvg(ir, ir, check.diff);
  assert.equal(first.sheets.length, sheets);
  let pins = 0, noConnect = 0;
  for (const sheetFile of first.sheets) {
    const page = sheetFile === first.file ? first : renderRealSchematicSvg(ir, ir, check.diff, { sheetFile });
    assert.equal(page.file, sheetFile);
    assert.deepEqual(page.unresolved, []);
    assert.doesNotMatch(page.svg, /(?:NaN|Infinity)[ ,"]/);
    pins += (page.svg.match(/class="sch-pin"/g) ?? []).length;
    noConnect += (page.svg.match(/class="sch-nc"/g) ?? []).length;
  }
  const schematicRefs = [...ir.components.values()].filter(c => c.inSchematic).length;
  if (schematicRefs) assert.ok(pins > 0);
  if (project === 'samples/H610-eprj3') assert.deepEqual([pins, noConnect], [8361, 794]);
  if (project === 'badge') assert.equal(pins, 758);
  if (board === 'PCB3') {
    assert.equal(schematicRefs, 0);
    assert.equal(pins, 0);
    assert.match(first.svg, /class="sch-frame"/);
  }
  const row = { project, board, layers, components, tracks, vias, sheets, pins, noConnect, wires: ir.schematic.wires.size,
    diagnostics: ir.diagnostics.length, selfViolations: check.violations.length, parseMs,
    medianMs: [...parseMs].sort((a,b) => a-b)[1], renderAllMs: +(performance.now()-t).toFixed(1) };
  if (refs) {
    const plan = refs.map((ref,i) => {
      const { x,y } = ir.components.get(ref).pcb;
      return { op: 'move', ref, from: { x,y }, to: { x: x + (i ? 1 : 100000), y } };
    });
    const planPath = path.join(out, board + '-edits.json');
    fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));
    ir = undefined;
    global.gc?.();
    const log = execFileSync(process.execPath, ['scripts/agent-review.mjs', planPath, root, policyPath], { encoding: 'utf8' });
    fs.writeFileSync(path.join(out, board + '.log'), log);
    const folder = log.split(/\r?\n/)[0];
    const result = JSON.parse(fs.readFileSync(path.join(folder, 'result.json')));
    assert.deepEqual(result.initial.map(v => v.ruleId), ['out-of-board']);
    assert.deepEqual(result.restored, [refs[0]]);
    assert.deepEqual(result.kept, [plan[1]]);
    assert.deepEqual(result.remaining, []);
    row.mcp = { detected: result.initial[0].ruleId, restored: result.restored, preserved: result.kept.map(e => e.ref),
      remaining: result.remaining.length, passed: result.passed };
  }
  console.log(JSON.stringify(row));
  return row;
}
for (const args of cases) data.results.push(measure(...args));
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(data, null, 2) + '\n');
console.log('Verified', path.join(out, 'results.json'));
