import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  diffCircuits,
  evaluateGuard,
  parseEprj3Directory,
  performScopedRollback,
  renderRealPcbSvg,
  renderRealSchematicSvg,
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

function appendToFile(filePath: string, lines: string[]) {
  const orig = fs.readFileSync(filePath, 'utf8').trimEnd();
  const sep = orig.endsWith('|') ? '\n' : '|\n';
  fs.writeFileSync(filePath, `${orig}${sep}${lines.join('\n')}\n`, 'utf8');
}

const DEFAULT_POLICY: GuardPolicy = {
  version: 1,
  modules: {},
  lockedModules: [],
  checks: {
    preventScopeViolation: true,
    preventNetDisconnect: true,
    preventDanglingNets: true,
    preventRuleDowngrade: true,
    requireBomMetadata: false,
  },
};

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('EasyEDA Pro Advanced PCB & Schematic Coverage', () => {
  it('parses real EasyEDA Pro 4.x rules (track, via, diff-pair, clearance, creepage, blind via, plane thermal) and LAYER_PHYS stackup', () => {
    const ir = parseEprj3Directory(REAL_SAMPLE_DIR);
    expect(ir.diagnostics).toHaveLength(0);

    // Physical layers & stackup from real PCB1.epcb2
    expect(ir.pcb.layers.size).toBeGreaterThanOrEqual(20);
    expect(ir.pcb.stackup.size).toBeGreaterThanOrEqual(9);
    expect(ir.pcb.boards).toContain('pcb/PCB1.epcb2');
    expect(ir.rules.get('pcb.copperLayers')?.value).toBe(2);
    expect(Number(ir.rules.get('pcb.totalThicknessMil')?.value)).toBeGreaterThan(50);

    // Advanced EasyEDA Pro 4.x rules
    expect(ir.rules.get('pcb.minTrackWidth')?.value).toBe(5);
    expect(ir.rules.get('pcb.minViaDiameter')?.value).toBeCloseTo(9.8425, 3);
    expect(ir.rules.get('pcb.minViaDrill')?.value).toBeCloseTo(5.9055, 3);
    expect(ir.rules.get('pcb.diffPairMinWidth')?.value).toBe(5);
    expect(ir.rules.get('pcb.diffPairMinSpacing')?.value).toBe(6);
    expect(ir.rules.get('pcb.holeClearance')?.value).toBeCloseTo(11.811, 3);
    expect(ir.rules.get('pcb.creepageDistance')?.value).toBe(0);
    expect(ir.rules.get('pcb.netLengthTolerance')?.value).toBe(1000);
    expect(ir.rules.get('pcb.blindViaCount')?.value).toBe(0);
    expect(ir.rules.get('pcb.planeThermalSpokeWidth')?.value).toBe(10);
    expect(ir.rules.get('pcb.planeThermalClearance')?.value).toBe(10);
  });

  it('detects 4-layer stackup changes, triggers stackup-changed error, and renders inner copper tracks/pours', () => {
    const workDir = cloneRealSample('edagit-4layer-');
    const baseIR = parseEprj3Directory(workDir);
    const pcbPath = path.join(workDir, 'pcb/PCB1.epcb2');
    const maxT = baseIR.files.get('pcb/PCB1.epcb2')!.sections.at(-1)!.maxTicket;

    appendToFile(pcbPath, [
      `{"type":"LAYER","ticket":${maxT + 1},"id":"[\\"LAYER\\",15]"}||{"layerId":15,"layerType":"SIGNAL","layerName":"Inner1","use":true,"show":true,"locked":false,"activeColor":"#00aa88"}|`,
      `{"type":"LAYER","ticket":${maxT + 2},"id":"[\\"LAYER\\",16]"}||{"layerId":16,"layerType":"PLANE","layerName":"Inner2","use":true,"show":true,"locked":false,"activeColor":"#cc9900"}|`,
      `{"type":"LAYER_PHYS","ticket":${maxT + 3},"id":"[\\"LAYER_PHYS\\",15]"}||{"material":null,"thickness":1.378,"permittivity":null,"lossTangent":null,"isKeepIsland":true,"zIndex":2000}|`,
      `{"type":"LINE","ticket":${maxT + 4},"id":"inner_trk_1"}||{"layerId":15,"netName":"GND","startX":300,"startY":400,"endX":800,"endY":400,"width":8}|`,
      `{"type":"POUR","ticket":${maxT + 5},"id":"inner_pour_1"}||{"layerId":16,"netName":"GND","path":["R",200,800,1000,400,0,0]}|`,
    ]);

    const targetIR = parseEprj3Directory(workDir);
    expect(targetIR.rules.get('pcb.copperLayers')?.value).toBe(4);
    const diff = diffCircuits(baseIR, targetIR);
    expect(diff.summary.pcbLayersChanged).toBe(2);
    expect(diff.summary.pcbStackupChanged).toBe(1);

    const report = evaluateGuard(baseIR, targetIR, DEFAULT_POLICY);
    expect(report.passed).toBe(false);
    expect(report.violations.some((v) => v.ruleId === 'stackup-changed')).toBe(true);

    const rendered = renderRealPcbSvg(baseIR, targetIR, diff);
    expect(rendered.svg).toContain('copper-inner');
    expect(rendered.svg).toContain('#00aa88');
    expect(rendered.svg).toContain('pour-inner');
    expect(rendered.svg).toContain('#cc9900');
  });

  it('tracks layer flip, DNP/BOM attrs, ghost components, blind vias, and catches decoupling/footprint/BOM-mismatch guardrails', () => {
    const workDir = cloneRealSample('edagit-mfg-');
    const baseIR = parseEprj3Directory(workDir);
    const p1Path = path.join(workDir, 'sch/Schematic1/P1.esch2');
    const pcbPath = path.join(workDir, 'pcb/PCB1.epcb2');
    const schMaxT = baseIR.files.get('sch/Schematic1/P1.esch2')!.sections.at(-1)!.maxTicket;
    const pcbMaxT = baseIR.files.get('pcb/PCB1.epcb2')!.sections.at(-1)!.maxTicket;

    // Seed baseline with decoupling cap C10 (100nF on GND) and R10 (10K with LCSC C25804)
    appendToFile(p1Path, [
      `{"type":"COMPONENT","ticket":${schMaxT + 1},"id":"c_decoup"}||{"x":200,"y":200}|`,
      `{"type":"ATTR","ticket":${schMaxT + 2},"id":"a_decoup_d"}||{"key":"Designator","value":"C10","parentId":"c_decoup"}|`,
      `{"type":"ATTR","ticket":${schMaxT + 3},"id":"a_decoup_v"}||{"key":"Value","value":"100nF","parentId":"c_decoup"}|`,
      `{"type":"COMPONENT","ticket":${schMaxT + 4},"id":"c_r10"}||{"x":260,"y":200}|`,
      `{"type":"ATTR","ticket":${schMaxT + 5},"id":"a_r10_d"}||{"key":"Designator","value":"R10","parentId":"c_r10"}|`,
      `{"type":"ATTR","ticket":${schMaxT + 6},"id":"a_r10_v"}||{"key":"Value","value":"10K","parentId":"c_r10"}|`,
      `{"type":"ATTR","ticket":${schMaxT + 7},"id":"a_r10_fp"}||{"key":"Footprint","value":"R0603","parentId":"c_r10"}|`,
      `{"type":"ATTR","ticket":${schMaxT + 8},"id":"a_r10_lc"}||{"key":"LCSC Part","value":"C25804","parentId":"c_r10"}|`,
      `{"type":"COMPONENT","ticket":${schMaxT + 9},"id":"ghost_empty"}||{}|`,
    ]);
    appendToFile(pcbPath, [
      `{"type":"COMPONENT","ticket":${pcbMaxT + 1},"id":"pcb_decoup"}||{"x":500,"y":500,"angle":0,"layerId":1}|`,
      `{"type":"ATTR","ticket":${pcbMaxT + 2},"id":"pcb_decoup_d"}||{"key":"Designator","value":"C10","parentId":"pcb_decoup"}|`,
      `{"type":"PAD_NET","ticket":${pcbMaxT + 3},"id":"[\\"PAD_NET\\",\\"pcb_decoup\\",\\"1\\"]"}||{"padNet":"GND"}|`,
      `{"type":"VIA","ticket":${pcbMaxT + 4},"id":"bvia_1"}||{"x":400,"y":400,"diameter":20,"holeDiameter":10,"startLayer":1,"endLayer":15,"netName":"GND"}|`,
    ]);

    const seededBase = parseEprj3Directory(workDir);
    expect(seededBase.components.has('ghost_empty')).toBe(false);
    expect(seededBase.pcb.vias.get('bvia_1')?.startLayer).toBe(1);
    expect(seededBase.pcb.vias.get('bvia_1')?.endLayer).toBe(15);

    const r1 = seededBase.components.get('R1')!;
    const r1Pcb = r1.pcb!;

    // Mutate: delete C10, flip R1 to Bottom Layer (layerId=2) + DNP=true, change R10 value without changing LCSC, change R10 footprint
    appendToFile(p1Path, [
      `{"type":"COMPONENT","ticket":${schMaxT + 20},"id":"c_decoup","deleted":true}||{}|`,
      `{"type":"ATTR","ticket":${schMaxT + 21},"id":"a_r10_v"}||{"key":"Value","value":"4.7K","parentId":"c_r10"}|`,
      `{"type":"ATTR","ticket":${schMaxT + 22},"id":"a_r10_fp"}||{"key":"Footprint","value":"R0402","parentId":"c_r10"}|`,
      `{"type":"ATTR","ticket":${schMaxT + 23},"id":"a_r1_dnp"}||{"key":"DNP","value":"true","parentId":"${r1.recordId}"}|`,
    ]);
    appendToFile(pcbPath, [
      `{"type":"COMPONENT","ticket":${pcbMaxT + 20},"id":"pcb_decoup","deleted":true}||{}|`,
      `{"type":"COMPONENT","ticket":${pcbMaxT + 21},"id":"${r1Pcb.recordId}"}||{"x":${r1Pcb.x},"y":${r1Pcb.y},"angle":${r1Pcb.angle ?? 0},"layerId":2}|`,
      `{"type":"VIA","ticket":${pcbMaxT + 22},"id":"bvia_1"}||{"x":400,"y":400,"diameter":20,"holeDiameter":10,"startLayer":1,"endLayer":2,"netName":"GND"}|`,
    ]);

    const mutated = parseEprj3Directory(workDir);
    const diff = diffCircuits(seededBase, mutated);
    expect(diff.pcb.vias.some((v) => v.recordId === 'bvia_1' && v.kind === 'modified')).toBe(true);
    expect(mutated.components.get('R1')?.dnp).toBe(true);

    const report = evaluateGuard(seededBase, mutated, DEFAULT_POLICY);
    expect(report.violations.some((v) => v.ruleId === 'decoupling-removed' && v.entityId === 'C10')).toBe(true);
    expect(report.violations.some((v) => v.ruleId === 'layer-flip' && v.entityId === 'R1')).toBe(true);
    expect(report.violations.some((v) => v.ruleId === 'footprint-changed' && v.entityId === 'R10')).toBe(true);
    expect(report.violations.some((v) => v.ruleId === 'bom-value-part-mismatch' && v.entityId === 'R10')).toBe(true);
  });

  it('merges multi-sheet Global Net Name ports, parses .epan2 panelization diffs, and filters multi-PCB boards', () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edagit-multi-'));
    tempDirs.push(workDir);
    fs.mkdirSync(path.join(workDir, 'sch'), { recursive: true });
    fs.mkdirSync(path.join(workDir, 'pcb'), { recursive: true });
    fs.mkdirSync(path.join(workDir, 'panel'), { recursive: true });

    const symHead = [
      '{"type":"DOCHEAD","ticket":0,"id":"dh_sym"}||{"docType":"SYMBOL","uuid":"sym_pin1"}|',
      '{"type":"PIN","ticket":1,"id":"p1"}||{"x":0,"y":0}|',
      '{"type":"ATTR","ticket":2,"id":"pa1"}||{"parentId":"p1","key":"Pin Number","value":"1"}|',
    ].join('\n');

    fs.writeFileSync(
      path.join(workDir, 'sch/Page1.esch2'),
      [
        symHead,
        '{"type":"DOCHEAD","ticket":0,"id":"dh_pg1"}||{"docType":"SCH_PAGE","uuid":"pg1"}|',
        '{"type":"COMPONENT","ticket":3,"id":"c1"}||{"x":100,"y":100}|',
        '{"type":"ATTR","ticket":4,"id":"a1d"}||{"parentId":"c1","key":"Designator","value":"U1"}|',
        '{"type":"ATTR","ticket":5,"id":"a1s"}||{"parentId":"c1","key":"Symbol","value":"sym_pin1"}|',
        '{"type":"COMPONENT","ticket":6,"id":"np1"}||{"x":200,"y":100}|',
        '{"type":"ATTR","ticket":7,"id":"np1n"}||{"parentId":"np1","key":"Global Net Name","value":"SPI_CLK"}|',
        '{"type":"ATTR","ticket":8,"id":"np1s"}||{"parentId":"np1","key":"Symbol","value":"sym_pin1"}|',
        '{"type":"LINE","ticket":9,"id":"w1"}||{"startX":100,"startY":100,"endX":200,"endY":100}|',
      ].join('\n') + '\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(workDir, 'sch/Page2.esch2'),
      [
        symHead,
        '{"type":"DOCHEAD","ticket":0,"id":"dh_pg2"}||{"docType":"SCH_PAGE","uuid":"pg2"}|',
        '{"type":"COMPONENT","ticket":3,"id":"c2"}||{"x":100,"y":100}|',
        '{"type":"ATTR","ticket":4,"id":"a2d"}||{"parentId":"c2","key":"Designator","value":"U2"}|',
        '{"type":"ATTR","ticket":5,"id":"a2s"}||{"parentId":"c2","key":"Symbol","value":"sym_pin1"}|',
        '{"type":"COMPONENT","ticket":6,"id":"np2"}||{"x":200,"y":100}|',
        '{"type":"ATTR","ticket":7,"id":"np2n"}||{"parentId":"np2","key":"Global Net Name","value":"SPI_CLK"}|',
        '{"type":"ATTR","ticket":8,"id":"np2s"}||{"parentId":"np2","key":"Symbol","value":"sym_pin1"}|',
        '{"type":"LINE","ticket":9,"id":"w1"}||{"startX":100,"startY":100,"endX":200,"endY":100}|',
      ].join('\n') + '\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(workDir, 'pcb/BoardA.epcb2'),
      [
        '{"type":"DOCHEAD","ticket":0,"id":"dh_ba"}||{"docType":"PCB","uuid":"ba"}|',
        '{"type":"POLY","ticket":1,"id":"outA"}||{"polyType":"BOARD_OUTLINE","layerId":11,"path":["R",0,1000,1000,1000]}|',
        '{"type":"LINE","ticket":2,"id":"trkA"}||{"layerId":1,"netName":"SPI_CLK","startX":100,"startY":100,"endX":500,"endY":100,"width":10}|',
      ].join('\n') + '\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(workDir, 'pcb/BoardB.epcb2'),
      [
        '{"type":"DOCHEAD","ticket":0,"id":"dh_bb"}||{"docType":"PCB","uuid":"bb"}|',
        '{"type":"POLY","ticket":1,"id":"outB"}||{"polyType":"BOARD_OUTLINE","layerId":11,"path":["R",0,800,800,800]}|',
        '{"type":"LINE","ticket":2,"id":"trkB"}||{"layerId":2,"netName":"LED_NET","startX":200,"startY":200,"endX":600,"endY":200,"width":10}|',
      ].join('\n') + '\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(workDir, 'panel/Panel1.epan2'),
      [
        '{"type":"DOCHEAD","ticket":0,"id":"dh_pn1"}||{"docType":"PANEL","uuid":"pn1"}|',
        '{"type":"VCUT","ticket":1,"id":"vc1"}||{"startX":0,"startY":500,"endX":2000,"endY":500}|',
        '{"type":"BOARD","ticket":2,"id":"pb1"}||{"x":0,"y":0}|',
      ].join('\n') + '\n',
      'utf8',
    );

    const baseIR = parseEprj3Directory(workDir);
    expect(baseIR.nets.get('SPI_CLK')?.pins).toEqual(['U1.1', 'U2.1']);
    expect(baseIR.schematic.wires.size).toBe(2);
    const page = renderRealSchematicSvg(baseIR, baseIR, diffCircuits(baseIR, baseIR), { sheetFile: 'sch/Page2.esch2' });
    expect(page.sheets).toHaveLength(2);
    expect(page.svg).toContain('data-id="U2"');
    expect(page.svg).not.toContain('data-id="U1"');
    expect(page.svg).toContain('data-net="SPI_CLK"');
    expect(() => performScopedRollback(baseIR, baseIR, { components: ['U1'] })).toThrow(/one PCB/);
    expect(baseIR.pcb.boards).toEqual(['pcb/BoardA.epcb2', 'pcb/BoardB.epcb2']);
    expect(baseIR.panel.files.get('panel/Panel1.epan2')?.vcutCount).toBe(1);

    // Board filter keeps only BoardB track
    const diffSelf = diffCircuits(baseIR, baseIR);
    const boardB = renderRealPcbSvg(baseIR, baseIR, diffSelf, { boardFile: 'pcb/BoardB.epcb2' });
    expect(boardB.svg).toContain('LED_NET');
    expect(boardB.svg).not.toContain('SPI_CLK');

    // Add a second VCUT line and verify panel diff detects it
    appendToFile(path.join(workDir, 'panel/Panel1.epan2'), [
      '{"type":"VCUT","ticket":3,"id":"vc2"}||{"startX":1000,"startY":0,"endX":1000,"endY":1000}|',
    ]);
    const targetIR = parseEprj3Directory(workDir);
    const panelDiff = diffCircuits(baseIR, targetIR);
    expect(panelDiff.summary.panelChanged).toBe(1);
    expect(targetIR.panel.files.get('panel/Panel1.epan2')?.vcutCount).toBe(2);
  });

  it('supports domain-scoped rollback (--domain pcb keeps schematic value edits, rolls back only PCB placement)', () => {
    const workDir = cloneRealSample('edagit-domain-rb-');
    const baseIR = parseEprj3Directory(workDir);
    const r1 = baseIR.components.get('R1')!;
    const r1Pcb = r1.pcb!;
    const p1Path = path.join(workDir, r1.filePath);
    const pcbPath = path.join(workDir, r1Pcb.filePath);
    const schMaxT = baseIR.files.get(r1.filePath)!.sections[r1.sectionIndex]!.maxTicket;
    const pcbMaxT = baseIR.files.get(r1Pcb.filePath)!.sections[r1Pcb.sectionIndex]!.maxTicket;

    // Modify BOTH schematic value (10K -> 22K) and PCB placement (x + 200, layerId -> 2)
    appendToFile(p1Path, [
      `{"type":"ATTR","ticket":${schMaxT + 1},"id":"dom_r1_val"}||{"key":"Value","value":"22K","parentId":"${r1.recordId}"}|`,
    ]);
    appendToFile(pcbPath, [
      `{"type":"COMPONENT","ticket":${pcbMaxT + 1},"id":"${r1Pcb.recordId}"}||{"x":${r1Pcb.x + 200},"y":${r1Pcb.y},"angle":${r1Pcb.angle ?? 0},"layerId":2}|`,
    ]);

    const mutated = parseEprj3Directory(workDir);
    expect(mutated.components.get('R1')?.value).toBe('22K');
    expect(mutated.components.get('R1')?.pcb?.x).toBe(r1Pcb.x + 200);

    // Rollback ONLY PCB domain
    const rb = performScopedRollback(baseIR, mutated, { components: ['R1'], domain: 'pcb' });
    expect(rb.touchedFiles).toEqual([r1Pcb.filePath]);

    const afterPcbRb = parseEprj3Directory(workDir);
    expect(afterPcbRb.components.get('R1')?.value).toBe('22K'); // schematic edit preserved!
    expect(afterPcbRb.components.get('R1')?.pcb?.x).toBe(r1Pcb.x); // PCB placement restored!
    expect(afterPcbRb.components.get('R1')?.pcb?.layerId).toBe(r1Pcb.layerId);

    // Undo restores PCB placement back to mutated state
    undoLastRollback(workDir);
    const afterUndo = parseEprj3Directory(workDir);
    expect(afterUndo.components.get('R1')?.pcb?.x).toBe(r1Pcb.x + 200);
    expect(afterUndo.components.get('R1')?.value).toBe('22K');
  });
});
