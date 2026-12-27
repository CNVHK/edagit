import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCandidate, diffCircuits, parseEprj3Directory, performScopedRollback,
  renderRealSchematicSvg, resolveSnapshot, undoLastRollback } from '../src/index.js';

const dirs: string[] = [];
function sample() {
  const snap = resolveSnapshot('0267ce6', path.resolve('projects/edagit_test'));
  dirs.push(snap.dir);
  return snap.dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
const resistor = { op: 'resistance', ref: 'R1', from: '10K', to: '4.7k' };
const move = { op: 'move', ref: 'U1', from: { x: 170, y: 200 }, to: { x: 2470, y: 200 } };

describe('MCP candidate copies', () => {
  it('keeps the source intact, renders the new value and updates the same Value attribute on a second pass', () => {
    const src = sample();
    const contents = () => fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).sort().map(f => {
      const full = path.join(src, f);
      return [f, fs.statSync(full).isFile() ? fs.readFileSync(full, 'utf8') : null];
    });
    const original = contents();
    const before = parseEprj3Directory(src);
    const a = createCandidate(src, [resistor, move]);
    dirs.push(a.targetDir);
    const b = createCandidate(a.targetDir, [{ ...resistor, from: resistor.to, to: '22K' }]);
    dirs.push(b.targetDir);
    const ir = parseEprj3Directory(b.targetDir);
    expect(renderRealSchematicSvg(ir, ir, diffCircuits(ir, ir)).svg).toContain('>22K</text>');
    const comp = ir.components.get('R1')!;
    const section = ir.files.get(comp.filePath)!.sections[comp.sectionIndex]!;
    expect(comp.attrRecordIds.filter(id => section.activeRecords.get(id)?.payload.key === 'Value')).toHaveLength(1);
    expect(diffCircuits(before, parseEprj3Directory(src)).components).toEqual([]);
    expect(contents()).toEqual(original);
    const checkpoint = resolveSnapshot(a.base, a.targetDir);
    expect(diffCircuits(before, parseEprj3Directory(checkpoint.dir)).components).toEqual([]);
  });

  it('refuses stale, duplicate, unbounded and unsupported changes', () => {
    const src = sample();
    expect(() => createCandidate(src, [{ ...resistor, from: '1k' }])).toThrow(/Stale/);
    expect(() => createCandidate(src, [move, move])).toThrow(/duplicate/);
    expect(() => createCandidate(src, [{ ...move, to: { x: Infinity, y: 1 } }])).toThrow();
    expect(() => createCandidate(src, [{ ...resistor, ref: 'U1' }])).toThrow();
    expect(() => createCandidate(src, [{ ...resistor, to: '1k\n||' }])).toThrow();
  });

  it('keeps colliding PCB IDs apart during rollback and undo', () => {
    const src = sample();
    const { targetDir } = createCandidate(src, [move]);
    dirs.push(targetDir);
    const boardFile = 'pcb/PCB1.epcb2';
    const other = 'pcb/PCB2.epcb2';
    for (const root of [src, targetDir]) fs.copyFileSync(path.join(src, boardFile), path.join(root, other));
    const second = fs.readFileSync(path.join(targetDir, other));
    const selected = () => parseEprj3Directory(targetDir, { boardFile });
    const x = () => selected().components.get('U1')!.pcb!.x;
    expect(x()).toBe(2470);
    expect(() => createCandidate(src, [move])).toThrow(/one cleanly parsed PCB/);
    const result = performScopedRollback(parseEprj3Directory(src, { boardFile }), selected(),
      { components: ['U1'], domain: 'pcb' });
    expect(result.touchedFiles).toEqual([boardFile]);
    expect(x()).toBe(170);
    undoLastRollback(targetDir);
    expect(x()).toBe(2470);
    expect(fs.readFileSync(path.join(targetDir, other)).equals(second)).toBe(true);
  });
});
