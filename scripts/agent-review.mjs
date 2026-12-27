import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { resolveSnapshot } from '../dist/index.js';

// A reproducible MCP client. An external planner can provide a JSON array of edits.
const [, , planPath, project, policy] = process.argv;
if (planPath && (!project || !policy)) throw new Error('Expected edits.json projectDir policy.yaml');
fs.mkdirSync('review-runs', { recursive: true });
const out = fs.mkdtempSync(path.resolve('review-runs', 'agent-'));
const sample = planPath ? null : resolveSnapshot('0267ce6', 'projects/edagit_test');
const projectDir = sample?.dir ?? path.resolve(project);
const policyPath = policy ? path.resolve(policy) : path.join(out, 'eda-guard.yaml');
if (sample) fs.writeFileSync(policyPath, [
  'version: 1', 'modules:', '  mcu: { components: [U1] }', 'lockedModules: [mcu]',
  'checks: { requireBomMetadata: false }', '',
].join('\n'));

const proc = spawn(process.execPath, ['dist/cli/index.js', 'mcp', 'serve'], { stdio: ['pipe','pipe','inherit'] });
const replies = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
let id = 0;
async function rpc(method, params = {}) {
  const start = performance.now();
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params, id: ++id }) + '\n');
  const timer = setTimeout(() => proc.kill(), 120000);
  try {
    const line = await replies.next();
    if (line.done) throw new Error('MCP process stopped');
    const { id: responseID, result, error } = JSON.parse(line.value);
    assert.equal(responseID, id);
    if (error) throw new Error(error.message);
    const output = method === 'tools/call' ? JSON.parse(result.content[0].text) : result;
    const event = { id, method, params, ms: Math.round(performance.now() - start), output };
    fs.appendFileSync(path.join(out, 'trace.jsonl'), JSON.stringify(event) + '\n');
    console.log(id, params.name ?? method, event.ms + 'ms', output.passed === undefined ? '' : output.passed ? 'PASS' : 'BLOCKED');
    return output;
  } finally { clearTimeout(timer); }
}
const call = (name, args) => rpc('tools/call', { name, arguments: args });

try {
  console.log(out);
  await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'edagit-review', version: '1' } });
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  assert.ok((await rpc('tools/list')).tools.some(t => t.name === 'eda_edit_candidate'));
  const edits = planPath ? JSON.parse(fs.readFileSync(planPath, 'utf8').replace(/^\uFEFF/, '')) : [];
  const context = await call('eda_project_summary', { projectDir, refs: sample ? ['R1','U1'] : edits.map(e => e.ref) });
  assert.deepEqual(context.diagnostics, []);
  if (sample) {
    const { x, y } = context.components.find(c => c.designator === 'U1').pcb;
    const r = context.components.find(c => c.designator === 'R1');
    edits.push({ op: 'resistance', ref: 'R1', from: r.value, to: '4.7k' },
      { op: 'move', ref: 'U1', from: { x, y }, to: { x: 2470, y } });
  }
  const { base, targetDir } = await call('eda_edit_candidate', { projectDir, edits });
  console.log('Candidate', targetDir);
  const compare = { base, target: targetDir, projectDir: targetDir };
  const guard = () => call('eda_guard_check', { ...compare, policyPath });
  const first = await guard();
  if (first.error) throw new Error(first.error);
  // Only compensate failing placements from this plan. Other findings stay visible.
  const rejected = new Set(first.violations.filter(v => v.severity === 'error' && v.entityType === 'component'
    && ['out-of-board','scope-violation'].includes(v.ruleId)
    && edits.some(e => e.op === 'move' && e.ref === v.entityId)).map(v => v.entityId));
  if (rejected.size) {
    const scope = { base, targetDir, components: [...rejected], domain: 'pcb' };
    const preview = await call('eda_scoped_rollback', { ...scope, dryRun: true });
    assert.ok(preview.writtenRecords > 0 && preview.touchedFiles.every(f => f.endsWith('.epcb2')));
    assert.deepEqual(preview.restoredComponents.sort(), [...rejected].sort());
    const actual = await call('eda_scoped_rollback', scope);
    assert.equal(actual.writtenRecords, preview.writtenRecords);
  }
  const last = await guard();
  if (last.error) throw new Error(last.error);
  const diff = await call('eda_semantic_diff', compare);
  const kept = edits.filter(e => !rejected.has(e.ref));
  assert.deepEqual(diff.components.map(c => c.designator).sort(), kept.map(e => e.ref).sort());
  for (const [key, count] of Object.entries(diff.summary)) if (key !== 'componentsModified') assert.equal(count, 0, key);
  for (const e of kept) {
    const after = diff.components.find(c => c.designator === e.ref).after;
    if (e.op === 'move') assert.deepEqual({ x: after.pcb.x, y: after.pcb.y }, e.to);
    else assert.equal(after.value, e.to);
  }
  const result = { targetDir, initial: first.violations, restored: [...rejected], kept,
    remaining: last.violations, passed: last.passed, needsManualReview: true };
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, null, 2));
  if (sample) {
    assert.deepEqual([...rejected], ['U1']);
    for (const rule of ['out-of-board','scope-violation']) assert.ok(first.violations.some(v => v.ruleId === rule));
    assert.equal(last.passed, true);
  }
  if (!last.passed || !kept.length) process.exitCode = 1;
} finally {
  proc.stdin.end();
  sample?.cleanup();
}
