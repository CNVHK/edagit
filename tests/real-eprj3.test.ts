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
  resolveSnapshot,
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

describe('Real EasyEDA Pro .eprj3 Integration (edagit_test)', () => {
  it('parses real edagit_test project with 0 diagnostics and filters Drawing-Symbol_A4 frame', () => {
    const ir = parseEprj3Directory(REAL_SAMPLE_DIR);
    expect(ir.projectName).toBe('edagit_test');
    expect(ir.diagnostics).toHaveLength(0);
    // Drawing-Symbol_A4 title block frame must NOT be misclassified as an electronic BOM component
    expect(ir.components.size).toBe(0);
    // Multi-document sections (SYMBOL, DEVICE, BLOB, SCH_PAGE) are preserved in P1.esch2
    const p1 = ir.files.get('sch/Schematic1/P1.esch2');
    expect(p1).toBeDefined();
    expect(p1!.sections.map((s) => s.docType)).toEqual(['SYMBOL', 'DEVICE', 'BLOB', 'SCH_PAGE']);
  });

  it('supports native COMPONENT + ATTR(parentId) diff, guardrail check, scoped rollback, and HTML report on real P1.esch2', () => {
    const workDir = cloneRealSample('edagit-real-');
    const p1Path = path.join(workDir, 'sch/Schematic1/P1.esch2');

    // Append two native EasyEDA Pro components (U1 in locked mcu, U2 in allowed power) into SCH_PAGE section
    const baseAppend = [
      '{"type":"COMPONENT","ticket":96,"id":"comp_u1"}||{"partId":"p1","x":300,"y":400,"rotation":0,"isMirror":false}|',
      '{"type":"ATTR","ticket":97,"id":"attr_u1_des"}||{"key":"Designator","value":"U1","parentId":"comp_u1"}|',
      '{"type":"ATTR","ticket":98,"id":"attr_u1_val"}||{"key":"Value","value":"STM32F103","parentId":"comp_u1"}|',
      '{"type":"ATTR","ticket":99,"id":"attr_u1_fp"}||{"key":"Footprint","value":"LQFP-48","parentId":"comp_u1"}|',
      '{"type":"ATTR","ticket":100,"id":"attr_u1_lcsc"}||{"key":"Supplier Part","value":"C8734","parentId":"comp_u1"}|',
      '{"type":"COMPONENT","ticket":101,"id":"comp_u2"}||{"partId":"p2","x":600,"y":400,"rotation":0,"isMirror":false}|',
      '{"type":"ATTR","ticket":102,"id":"attr_u2_des"}||{"key":"Designator","value":"U2","parentId":"comp_u2"}|',
      '{"type":"ATTR","ticket":103,"id":"attr_u2_val"}||{"key":"Value","value":"AMS1117-3.3","parentId":"comp_u2"}|',
      '{"type":"ATTR","ticket":104,"id":"attr_u2_fp"}||{"key":"Footprint","value":"SOT-223","parentId":"comp_u2"}|',
      '{"type":"ATTR","ticket":105,"id":"attr_u2_lcsc"}||{"key":"Supplier Part","value":"C6186","parentId":"comp_u2"}|',
    ].join('\n');

    const origContent = fs.readFileSync(p1Path, 'utf8');
    fs.writeFileSync(p1Path, `${origContent.trimEnd()}|\n${baseAppend}\n`, 'utf8');

    // Create checkpoint before AI edits
    const cp = createCheckpoint(workDir, 'v1-base');
    expect(cp.name).toBe('v1-base');

    // Simulate AI editing: valid U2 upgrade + accidental locked U1 value mutation
    const aiEditAppend = [
      '{"type":"ATTR","ticket":106,"id":"attr_u2_val"}||{"key":"Value","value":"SY8089","parentId":"comp_u2"}|',
      '{"type":"ATTR","ticket":107,"id":"attr_u1_val"}||{"key":"Value","value":"GD32F103_WRONG","parentId":"comp_u1"}|',
    ].join('\n');
    fs.appendFileSync(p1Path, `${aiEditAppend}\n`, 'utf8');

    const policy: GuardPolicy = {
      version: 1,
      modules: {
        mcu: { components: ['U1'] },
        power: { components: ['U2'] },
      },
      lockedModules: ['mcu'],
      allowedModules: ['power'],
      checks: {
        preventScopeViolation: true,
        preventNetDisconnect: true,
        preventDanglingNets: true,
        preventRuleDowngrade: true,
        requireBomMetadata: true,
      },
    };

    const baseSnap = resolveSnapshot('checkpoint:v1-base', workDir);
    const baseIR = parseEprj3Directory(baseSnap.dir);
    const targetIR = parseEprj3Directory(workDir);

    // 1. Guard catches locked U1 mutation
    const report = evaluateGuard(baseIR, targetIR, policy, { baseRefLabel: 'checkpoint:v1-base' });
    expect(report.passed).toBe(false);
    expect(report.violations.some((v) => v.ruleId === 'scope-violation' && v.entityId === 'U1')).toBe(true);

    // 2. HTML visual diff report renders cleanly with both components & guardrail findings
    const html = renderHtmlDiffReport(baseIR, targetIR, report.diff, report);
    expect(html).toContain('STM32F103');
    expect(html).toContain('SY8089');
    expect(html).toContain('BLOCKED');

    // 3. Surgical rollback restores U1's ATTR record while keeping U2's SY8089 upgrade intact
    const rb = performScopedRollback(baseIR, targetIR, { module: 'mcu' }, { policy });
    expect(rb.restoredComponents).toEqual(['U1']);

    const afterIR = parseEprj3Directory(workDir);
    expect(afterIR.diagnostics).toHaveLength(0);
    expect(afterIR.components.get('U1')?.value).toBe('STM32F103');
    expect(afterIR.components.get('U2')?.value).toBe('SY8089');
    expect(evaluateGuard(baseIR, afterIR, policy).passed).toBe(true);
  });

  it('resolves real Git HEAD commit snapshots without touching working tree', () => {
    const repoDir = cloneRealSample('edagit-git-');
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@edagit.dev'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'edagit-test'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init real eprj3'], { cwd: repoDir, stdio: 'ignore' });

    // Mutate working tree by adding a resistor R1
    const p1Path = path.join(repoDir, 'sch/Schematic1/P1.esch2');
    const orig = fs.readFileSync(p1Path, 'utf8');
    fs.writeFileSync(
      p1Path,
      `${orig.trimEnd()}|\n{"type":"COMPONENT","ticket":96,"id":"c_r1"}||{"x":100,"y":200}|\n{"type":"ATTR","ticket":97,"id":"a_r1_d"}||{"key":"Designator","value":"R1","parentId":"c_r1"}|\n{"type":"ATTR","ticket":98,"id":"a_r1_v"}||{"key":"Value","value":"10k","parentId":"c_r1"}|\n`,
      'utf8',
    );

    const headSnap = resolveSnapshot('HEAD', repoDir);
    try {
      const diff = diffCircuits(parseEprj3Directory(headSnap.dir), parseEprj3Directory(repoDir), {
        baseLabel: 'HEAD',
        targetLabel: 'WORKTREE',
      });
      expect(diff.summary.componentsAdded).toBe(1);
      expect(diff.components[0]?.designator).toBe('R1');
      expect(diff.components[0]?.after?.value).toBe('10k');
    } finally {
      headSnap.cleanup();
    }
  });
});
