import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { formatV3LogLine, parseEprj3Directory, resolveSnapshot } from '../dist/index.js';

const root = process.cwd();
const project = 'projects/edagit_test';
const base = 'd61ff64';
const target = '0267ce6';
fs.mkdirSync('review-runs', { recursive: true });
const out = fs.mkdtempSync(path.resolve('review-runs', 'demo-'));
const log = [];
function run(cwd, args, expected = 0) {
  const { status, stdout, stderr, error } = spawnSync(process.execPath,
    [path.join(root, 'dist/cli/index.js'), ...args], { cwd, encoding: 'utf8' });
  if (error) throw error;
  const command = 'edagit ' + args.join(' ');
  console.log('\n$ ' + command + '\n' + stdout.trim() + '\n[exit ' + status + ']');
  log.push({ command, status, stdout: stdout.trim() });
  assert.equal(status, expected, stderr || command);
  return stdout;
}

console.log('输出目录 ' + out);
const history = run(root, ['diff', base, target, '--project', project, '--html', path.relative(root, path.join(out, '01-history.html'))]);
assert.match(history, /Components: \+4 -0 ~0 \| Nets: \+4 -0 ~1/);
assert.match(history, /Routes: \+9 /);
const snapshot = resolveSnapshot(target, project);
try {
  // Mutate only the materialized Git snapshot. The original project may be open in EDA.
  const dir = snapshot.dir;
  const cli = (...args) => run(dir, args);
  const ir = parseEprj3Directory(dir);
  assert.deepEqual(ir.diagnostics, []);
  const r1 = ir.components.get('R1');
  const u1 = ir.components.get('U1').pcb;
  fs.writeFileSync(path.join(dir, 'eda-guard.yaml'), [
    'version: 1', 'modules:', '  mcu: { components: [U1] }', 'lockedModules: [mcu]',
    'checks: { requireBomMetadata: false }', '',
  ].join('\n'));
  cli('checkpoint', '--name', 'before');
  function append(entity, type, id, payload) {
    const sections = ir.files.get(entity.filePath).sections;
    assert.equal(entity.sectionIndex, sections.length - 1);
    const file = path.join(dir, entity.filePath);
    const text = fs.readFileSync(file, 'utf8').trimEnd();
    const line = formatV3LogLine({ type, id, ticket: sections.at(-1).maxTicket + 1 }, payload, { trailingPipe: true });
    fs.writeFileSync(file, text + (text.endsWith('|') ? '\n' : '|\n') + line + '\n');
  }
  const placement = ir.files.get(u1.filePath).sections[u1.sectionIndex].activeRecords.get(u1.recordId);
  append(r1, 'ATTR', 'demo_value', { key: 'Value', value: '4.7k', parentId: r1.recordId });
  append(u1, 'COMPONENT', u1.recordId, { ...placement.payload, x: 2470 });
  console.log('模拟改版：R1 改为 4.7k，同时误将锁定的 U1 移出板框。');
  const cp = 'checkpoint:before';
  cli('diff', cp);
  const check = (filename, status) => run(dir, ['check', cp, '--html', filename], status);
  const blocked = check('02-blocked.html', 1);
  assert.match(blocked, /scope-violation.*U1/);
  assert.match(blocked, /out-of-board.*U1/);
  const read = entity => fs.readFileSync(path.join(dir, entity.filePath));
  const schBefore = read(r1);
  const pcbBefore = read(u1);
  const restore = ['rollback', cp, '--scope', 'module:mcu', '--domain', 'pcb'];
  cli(...restore, '--dry-run');
  assert.ok(read(u1).equals(pcbBefore) && read(r1).equals(schBefore));
  cli(...restore);
  const verify = x => {
    const current = parseEprj3Directory(dir);
    assert.deepEqual(current.diagnostics, []);
    assert.equal(current.components.get('U1').pcb.x, x);
    assert.equal(current.components.get('R1').value, '4.7k');
    assert.ok(read(r1).equals(schBefore));
  };
  verify(u1.x);
  cli('diff', cp);
  assert.match(check('03-restored.html', 0), /PASS/);
  cli('undo');
  verify(2470);
  assert.match(check('04-undo.html', 1), /out-of-board.*U1/);
  for (const name of fs.readdirSync(dir).filter(n => /^\d\d-.*\.html$/.test(n))) {
    fs.copyFileSync(path.join(dir, name), path.join(out, name));
  }
  fs.writeFileSync(path.join(out, 'run.json'), JSON.stringify({
    base, target, node: process.version, createdAt: new Date().toISOString(), log,
  }, null, 2) + '\n');
  console.log('\n验收通过：BLOCKED → PASS → Undo 后再次 BLOCKED。原始工程未写入。\n' + out);
} finally {
  snapshot.cleanup();
}
