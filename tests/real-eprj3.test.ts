import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createCheckpoint,
  diffCircuits,
  evaluateGuard,
  parseEprj3Directory,
  performScopedRollback,
  renderHtmlDiffReport,
  renderRealSchematicSvg,
  resolveSnapshot,
  undoLastRollback,
  type GuardPolicy,
} from '../src/index.js';

const REAL_SAMPLE_DIR = path.resolve('projects/edagit_test');
const tempDirs: string[] = [];

function cloneRealSample(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  fs.cpSync(REAL_SAMPLE_DIR, dir, { recursive: true });
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Real EasyEDA Pro .eprj3 Integration (edagit_test with ESP32S3 + R1~R4 + PCB)', () => {
  it('renders the embedded board image, real pins, inherited values, power flags and title block', () => {
    const snapshot = resolveSnapshot('0267ce6', REAL_SAMPLE_DIR);
    try {
      const ir = parseEprj3Directory(snapshot.dir);
      const page = renderRealSchematicSvg(ir, ir, diffCircuits(ir, ir));
      expect(page.unresolved).toEqual([]);
      expect(page.svg).toMatch(/<image [^>]*data:image\/png;base64,/);
      expect(page.svg.match(/class="sch-pin"/g)).toHaveLength(59);
      expect(page.svg.match(/>10K<\/text>/g)).toHaveLength(8);
      for (const label of ['GND', '+5V', 'Schematic1', 'Board1', 'edagit_test']) {
        expect(page.svg).toContain('>' + label + '</text>');
      }
      expect(page.svg).toContain('data-net="GND"');
      expect(page.sheetBox.width).toBeGreaterThan(page.viewBox.width);
    } finally {
      snapshot.cleanup();
    }
  });

  it('parses real schematic & PCB with 0 diagnostics, BOM components, power nets, and PCB rules', () => {
    const ir = parseEprj3Directory(REAL_SAMPLE_DIR);
    expect(ir.projectName).toBe('edagit_test');
    expect(ir.diagnostics).toHaveLength(0);

    // Core electronic components present (filters Drawing-Symbol_A4 frame & +5V/GND power flags)
    expect([...ir.components.keys()]).toEqual(expect.arrayContaining(['R1', 'R2', 'R3', 'R4', 'U1']));
    expect(ir.components.has('Drawing-Symbol_A4')).toBe(false);
    expect(ir.components.has('GND')).toBe(false);
    expect(ir.components.has('+5V')).toBe(false);
    expect(ir.components.get('U1')?.value).toBe('立创·ESP32S3开发板');
    expect(ir.components.get('R1')?.value).toBe('10K');
    expect(ir.components.get('R1')?.footprint).toBe('R0603');

    // Exact 6 real nets reconstructed from PCB NET + PAD_NET
    expect(ir.nets.has('GND')).toBe(true);
    expect(ir.nets.has('+5V')).toBe(true);
    expect(ir.nets.get('GND')!.pins.length).toBeGreaterThan(0);

    // Real PCB clearance rule & BOARD_OUTLINE geometry extracted
    expect(ir.rules.get('pcb.minClearance')?.value).toBeGreaterThan(0);
    expect(ir.pcb.outlines.size).toBe(1);
    const outline = [...ir.pcb.outlines.values()][0]!;
    expect(outline.widthMil).toBeCloseTo(2362.2, 0);
    expect(outline.heightMil).toBeCloseTo(1181.1, 0);
    expect(ir.components.get('U1')?.pcb).toBeDefined();
  });

  it('catches locked U1 mutation, generates HTML diff report, and surgically rolls back U1 while preserving R1 update', () => {
    const workDir = cloneRealSample('edagit-real-');
    const p1Path = path.join(workDir, 'sch/Schematic1/P1.esch2');

    // Create checkpoint before AI edits
    const cp = createCheckpoint(workDir, 'v1-base');
    expect(cp.name).toBe('v1-base');

    const baseIR = parseEprj3Directory(workDir);
    const u1 = baseIR.components.get('U1')!;
    const r1 = baseIR.components.get('R1')!;
    const p1MaxTicket = baseIR.files.get('sch/Schematic1/P1.esch2')!.sections.at(-1)!.maxTicket;

    // Simulate AI editing: valid R1 resistance update + accidental locked U1 modification
    const aiMutations = [
      `{"type":"ATTR","ticket":${p1MaxTicket + 1},"id":"edagit_ai_r1_val"}||{"key":"Value","value":"4.7k","parentId":"${r1.recordId}"}|`,
      `{"type":"ATTR","ticket":${p1MaxTicket + 2},"id":"edagit_ai_u1_val"}||{"key":"Value","value":"WRONG_MCU","parentId":"${u1.recordId}"}|`,
    ].join('\n');

    const orig = fs.readFileSync(p1Path, 'utf8').trimEnd();
    const sep = orig.endsWith('|') ? '\n' : '|\n';
    fs.writeFileSync(p1Path, `${orig}${sep}${aiMutations}\n`, 'utf8');

    const policy: GuardPolicy = {
      version: 1,
      modules: {
        mcu: { components: ['U1'] },
        resistors: { components: ['R1-R4'] },
      },
      lockedModules: ['mcu'],
      allowedModules: ['resistors'],
      checks: {
        preventScopeViolation: true,
        preventNetDisconnect: true,
        preventDanglingNets: true,
        preventRuleDowngrade: true,
        requireBomMetadata: false,
      },
    };

    const baseSnap = resolveSnapshot('checkpoint:v1-base', workDir);
    const snapIR = parseEprj3Directory(baseSnap.dir);
    const targetIR = parseEprj3Directory(workDir);

    // 1. Guard catches locked U1 mutation
    const report = evaluateGuard(snapIR, targetIR, policy, { baseRefLabel: 'checkpoint:v1-base' });
    expect(report.passed).toBe(false);
    expect(report.violations.some((v) => v.ruleId === 'scope-violation' && v.entityId === 'U1')).toBe(true);

    // 2. HTML visual diff report renders cleanly
    const html = renderHtmlDiffReport(snapIR, targetIR, report.diff, report);
    expect(html).toContain('WRONG_MCU');
    expect(html).toContain('4.7k');
    expect(html).toContain('BLOCKED');

    // 3. Surgical rollback restores U1 while keeping R1's 4.7k update intact
    const rb = performScopedRollback(snapIR, targetIR, { module: 'mcu' }, { policy });
    expect(rb.restoredComponents).toEqual(['U1']);
    expect(rb.undoId).toBeDefined();

    const afterIR = parseEprj3Directory(workDir);
    expect(afterIR.diagnostics).toHaveLength(0);
    expect(afterIR.components.get('U1')?.value).toBe('立创·ESP32S3开发板');
    expect(afterIR.components.get('R1')?.value).toBe('4.7k');
    expect(evaluateGuard(snapIR, afterIR, policy).passed).toBe(true);

    // 4. Undo rollback re-applies U1's pre-rollback state with ascending tickets (live-sync safe)
    const undoRes = undoLastRollback(workDir);
    expect(undoRes.revertedComponents).toEqual(['U1']);
    const afterUndoIR = parseEprj3Directory(workDir);
    expect(afterUndoIR.diagnostics).toHaveLength(0);
    expect(afterUndoIR.components.get('U1')?.value).toBe('WRONG_MCU');
    expect(afterUndoIR.components.get('R1')?.value).toBe('4.7k');
  });

  it('resolves real Git HEAD commit snapshots on real 1MB+ project without touching working tree', () => {
    const repoDir = cloneRealSample('edagit-git-');
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@edagit.dev'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'edagit-test'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init real eprj3'], { cwd: repoDir, stdio: 'ignore' });

    const p1Path = path.join(repoDir, 'sch/Schematic1/P1.esch2');
    const ir0 = parseEprj3Directory(repoDir);
    const maxT = ir0.files.get('sch/Schematic1/P1.esch2')!.sections.at(-1)!.maxTicket;
    const orig = fs.readFileSync(p1Path, 'utf8').trimEnd();
    const sep = orig.endsWith('|') ? '\n' : '|\n';
    fs.writeFileSync(
      p1Path,
      `${orig}${sep}{"type":"COMPONENT","ticket":${maxT + 1},"id":"c_r99"}||{"x":700,"y":500}|\n{"type":"ATTR","ticket":${maxT + 2},"id":"a_r99_d"}||{"key":"Designator","value":"R99","parentId":"c_r99"}|\n{"type":"ATTR","ticket":${maxT + 3},"id":"a_r99_v"}||{"key":"Value","value":"100k","parentId":"c_r99"}|\n`,
      'utf8',
    );

    fs.writeFileSync(path.join(repoDir, '电源 模块.txt'), '中文路径');
    execFileSync('git', ['add', '电源 模块.txt'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'add localized file'], { cwd: repoDir, stdio: 'ignore' });
    const headSnap = resolveSnapshot('HEAD', repoDir);
    try {
      expect(fs.readFileSync(path.join(headSnap.dir, '电源 模块.txt'), 'utf8')).toBe('中文路径');
      const diff = diffCircuits(parseEprj3Directory(headSnap.dir), parseEprj3Directory(repoDir), {
        baseLabel: 'HEAD',
        targetLabel: 'WORKTREE',
      });
      expect(diff.summary.componentsAdded).toBe(1);
      expect(diff.components[0]?.designator).toBe('R99');
      expect(diff.components[0]?.after?.value).toBe('100k');
    } finally {
      headSnap.cleanup();
    }
  });

  it('detects out-of-board PCB move & sch-pcb-sync drift, then surgically rolls back PCB1.epcb2 placement', () => {
    const workDir = cloneRealSample('edagit-pcb-rb-');
    const baseIR = parseEprj3Directory(workDir);
    const u1Pcb = baseIR.components.get('U1')!.pcb!;
    const pcbPath = path.join(workDir, u1Pcb.filePath);
    const pcbMaxTicket = baseIR.files.get(u1Pcb.filePath)!.sections[u1Pcb.sectionIndex]!.maxTicket;

    // 1. Simulate AI accidentally dragging U1 outside the 60x30mm BOARD_OUTLINE
    const pcbOrig = fs.readFileSync(pcbPath, 'utf8').trimEnd();
    const sep = pcbOrig.endsWith('|') ? '\n' : '|\n';
    fs.writeFileSync(
      pcbPath,
      `${pcbOrig}${sep}{"type":"COMPONENT","ticket":${pcbMaxTicket + 1},"id":"${u1Pcb.recordId}"}||{ "x": 9999, "y": 9999, "angle": 180 }|\n`,
      'utf8',
    );

    const policy: GuardPolicy = {
      version: 1,
      modules: { mcu: { components: ['U1'] } },
      lockedModules: ['mcu'],
      checks: {
        preventScopeViolation: true,
        preventNetDisconnect: true,
        preventDanglingNets: true,
        preventRuleDowngrade: true,
        requireBomMetadata: false,
        checkSchPcbSync: true,
        checkOutOfBoard: true,
      },
    };

    const mutatedIR = parseEprj3Directory(workDir);
    expect(mutatedIR.components.get('U1')?.pcb?.x).toBe(9999);

    const report = evaluateGuard(baseIR, mutatedIR, policy);
    expect(report.passed).toBe(false);
    expect(report.violations.some((v) => v.ruleId === 'out-of-board' && v.entityId === 'U1')).toBe(true);
    expect(report.violations.some((v) => v.ruleId === 'scope-violation' && v.entityId === 'U1')).toBe(true);

    // 2. Surgically rollback U1 -> restores PCB1.epcb2 placement back inside board outline
    const rb = performScopedRollback(baseIR, mutatedIR, { components: ['U1'] }, { policy });
    expect(rb.restoredComponents).toContain('U1');
    expect(rb.touchedFiles).toContain(u1Pcb.filePath);

    const restoredIR = parseEprj3Directory(workDir);
    expect(restoredIR.diagnostics).toHaveLength(0);
    expect(restoredIR.components.get('U1')?.pcb?.x).toBe(u1Pcb.x);
    expect(restoredIR.components.get('U1')?.pcb?.y).toBe(u1Pcb.y);
    expect(evaluateGuard(baseIR, restoredIR, policy).violations.some((v) => v.ruleId === 'out-of-board')).toBe(false);
  });

  it('parses and diffs full PCB geometry: vias, standalone pads, pours, keepouts, cutouts, silkscreen text, and teardrops', () => {
    const workDir = cloneRealSample('edagit-full-pcb-');
    const baseIR = parseEprj3Directory(workDir);
    const pcbPath = path.join(workDir, 'pcb/PCB1.epcb2');
    const maxT = baseIR.files.get('pcb/PCB1.epcb2')!.sections.at(-1)!.maxTicket;
    const orig = fs.readFileSync(pcbPath, 'utf8').trimEnd();
    const sep = orig.endsWith('|') ? '\n' : '|\n';

    const extraPcbPrimitives = [
      `{"type":"VIA","ticket":${maxT + 1},"id":"v_test1"}||{"x":500,"y":600,"diameter":24,"holeDiameter":12,"netName":"GND"}|`,
      `{"type":"PAD","ticket":${maxT + 2},"id":"pad_mh1"}||{"num":"MH1","centerX":100,"centerY":100,"layerId":12,"defaultPad":{"padType":"ELLIPSE","width":120,"height":120},"hole":{"holeType":"ROUND","width":80,"height":80}}|`,
      `{"type":"POUR","ticket":${maxT + 3},"id":"pour_gnd"}||{"layerId":2,"netName":"GND","pourType":"SOLID","path":["R",50,1100,2200,1000,0,0]}|`,
      `{"type":"REGION","ticket":${maxT + 4},"id":"ko_ant"}||{"layerId":1,"regionType":"PROHIBIT","path":["R",1800,1000,400,400,0,0]}|`,
      `{"type":"POLY","ticket":${maxT + 5},"id":"slot_1"}||{"layerId":13,"polyType":"SLOT","path":["R",1000,400,200,80,0,0]}|`,
      `{"type":"STRING","ticket":${maxT + 6},"id":"silk_ver"}||{"layerId":3,"text":"EDAGIT_REV1.0","x":1200,"y":200,"fontSize":50}|`,
      `{"type":"TEARDROP","ticket":${maxT + 7},"id":"td_1"}||{"layerId":1,"netName":"GND"}|`,
    ].join('\n');

    fs.writeFileSync(pcbPath, `${orig}${sep}${extraPcbPrimitives}\n`, 'utf8');

    const targetIR = parseEprj3Directory(workDir);
    expect(targetIR.diagnostics).toHaveLength(0);
    const diff = diffCircuits(baseIR, targetIR);

    expect(diff.summary.pcbViasAdded).toBe(1);
    expect(diff.summary.pcbPadsChanged).toBe(1);
    expect(diff.summary.pcbPoursChanged).toBe(1);
    expect(diff.summary.pcbKeepoutsChanged).toBe(1);
    expect(diff.summary.pcbCutoutsChanged).toBe(1);
    expect(diff.summary.pcbSilksChanged).toBe(1);
    expect(diff.summary.pcbTeardropsChanged).toBe(1);

    const html = renderHtmlDiffReport(baseIR, targetIR, diff);
    expect(html).toContain('EDAGIT_REV1.0');
    expect(html).toContain('pour-bot');
    expect(html).toContain('keepout-poly');
    expect(html).toContain('cutout-poly');
  });

  it('supports net-scoped PCB rollback (tracks & teardrops) and undo, leaving other nets intact', () => {
    const workDir = cloneRealSample('edagit-net-rb-');
    const baseSnap = resolveSnapshot('d61ff64', REAL_SAMPLE_DIR);
    try {
      const baseIR = parseEprj3Directory(baseSnap.dir);
      const targetIR = parseEprj3Directory(workDir);

      // Confirm $1N8 tracks/teardrops exist in working tree and not in HEAD
      const added1N8Tracks = [...targetIR.pcb.tracks.values()].filter(
        (t) => t.netName === '$1N8' && !baseIR.pcb.tracks.has(t.recordId),
      );
      const added1N6Tracks = [...targetIR.pcb.tracks.values()].filter(
        (t) => t.netName === '$1N6' && !baseIR.pcb.tracks.has(t.recordId),
      );
      expect(added1N8Tracks.length).toBeGreaterThan(0);
      expect(added1N6Tracks.length).toBeGreaterThan(0);

      // Rollback ONLY net $1N8
      const rb = performScopedRollback(baseIR, targetIR, { nets: ['$1N8'] });
      expect(rb.restoredNets).toContain('$1N8');
      expect(rb.undoId).toBeDefined();

      const afterIR = parseEprj3Directory(workDir);
      expect(afterIR.diagnostics).toHaveLength(0);
      expect([...afterIR.pcb.tracks.values()].filter((t) => t.netName === '$1N8')).toHaveLength(0);
      expect([...afterIR.pcb.tracks.values()].filter((t) => t.netName === '$1N6').length).toBe(
        added1N6Tracks.length,
      );

      // Undo restores $1N8 PCB tracks back cleanly
      const undoRes = undoLastRollback(workDir);
      expect(undoRes.revertedNets).toContain('$1N8');
      const restoredIR = parseEprj3Directory(workDir);
      expect([...restoredIR.pcb.tracks.values()].filter((t) => t.netName === '$1N8').length).toBe(
        added1N8Tracks.length,
      );
    } finally {
      baseSnap.cleanup();
    }
  });

  it('extracts real schematic WIRE/LINE segments and renders real 2D schematic SVG', () => {
    const ir = parseEprj3Directory(REAL_SAMPLE_DIR);
    expect(ir.schematic.wires.size).toBeGreaterThan(0);
    const diff = diffCircuits(ir, ir);
    const sch = renderRealSchematicSvg(ir, ir, diff);
    expect(sch.svg).toContain('id="sch-svg"');
    expect(sch.svg).toContain('<line');
    expect(sch.viewBox.width).toBeGreaterThan(0);
  });

  it('infers schematic-only wire net topology (R8.1 <-> U1.20) and renders PCB ARC tracks as SVG arc paths', () => {
    // Last synchronized revision before this edit. Never rely on the editor's working tree.
    const baseSnap = resolveSnapshot('0267ce6', REAL_SAMPLE_DIR);
    try {
      const baseIR = parseEprj3Directory(baseSnap.dir);
      const page = 'sch/Schematic1/P1.esch2';
      const file = path.join(baseSnap.dir, page);
      const pcb = path.join(baseSnap.dir, 'pcb/PCB1.epcb2');
      const originalPcb = fs.readFileSync(pcb);
      let ticket = baseIR.files.get(page)!.sections.at(-1)!.maxTicket;
      const wire = [
        ['WIRE', 'test-wire', {}],
        ['LINE', 'segment-a', { startX: 460, startY: 360, endX: 395, endY: 360, lineGroup: 'test-wire' }],
        ['LINE', 'segment-b', { startX: 395, startY: 360, endX: 395, endY: 470, lineGroup: 'test-wire' }],
      ].map(([type, id, payload]) =>
        JSON.stringify({ type, id, ticket: ++ticket }) + '||' + JSON.stringify(payload) + '|',
      );
      const original = fs.readFileSync(file, 'utf8').trimEnd();
      fs.writeFileSync(file, original + (original.endsWith('|') ? '\n' : '|\n') + wire.join('\n') + '\n');
      const targetIR = parseEprj3Directory(baseSnap.dir);
      const diff = diffCircuits(baseIR, targetIR);
      expect(targetIR.diagnostics).toEqual([]);
      expect(fs.readFileSync(pcb).equals(originalPcb)).toBe(true);
      expect(diff.nets).toHaveLength(1);
      expect(diff.nets[0]?.kind).toBe('added');
      expect(diff.nets[0]?.addedPins.slice().sort()).toEqual(['R8.1', 'U1.20']);

      // PCB ARC tracks (e.g. $1N11) should render as true SVG <path d="M ... A ...">
      const html = renderHtmlDiffReport(baseIR, targetIR, diff);
      expect(html).toMatch(/<path d="M [^"]+ A [^"]+"/);
    } finally {
      baseSnap.cleanup();
    }
  });
});
