import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createCheckpoint,
  resolveSnapshot,
  diffCircuits,
  evaluateGuard,
  loadGuardPolicy,
  parseEprj3Directory,
  performScopedRollback,
  type GuardPolicy,
} from '../src/index.js';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeProject(dir: string, files: Record<string, string>) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
}

const BASE_SCH = [
  '{"type":"COMPONENT","id":"c_u1","ticket":1} || {"designator":"U1","value":"STM32F103C8T6","footprint":"LQFP-48","lcscPart":"C8734","module":"mcu","x":100,"y":100}',
  '{"type":"COMPONENT","id":"c_r3","ticket":2} || {"designator":"R3","value":"10k","footprint":"R0603","lcscPart":"C25804","module":"mcu","x":120,"y":100}',
  '{"type":"NET","id":"n_nrst","ticket":3} || {"name":"NRST","pins":["U1.7","R3.2"],"module":"mcu"}',
  '{"type":"COMPONENT","id":"c_u2","ticket":4} || {"designator":"U2","value":"AMS1117-3.3","footprint":"SOT-223","lcscPart":"C6186","module":"power","x":200,"y":100}',
  '{"type":"NET","id":"n_3v3","ticket":5} || {"name":"VCC_3V3","pins":["U1.VDD","U2.VOUT"],"module":"power"}',
].join('\n') + '\n';

const BASE_ECFG = JSON.stringify(
  {
    rules: {
      minTrackWidth: { value: 0.2, unit: 'mm' },
      minClearance: { value: 0.15, unit: 'mm' },
    },
  },
  null,
  2,
);

const POLICY: GuardPolicy = {
  version: 1,
  modules: {
    mcu: { components: ['U1', 'R1-R9'], nets: ['NRST', 'MCU_*'] },
    power: { components: ['U2', 'L*', 'R10-R20'], nets: ['VCC_*', 'SW_*'] },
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

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('edagit MVP Acceptance Suite (TC-01 ~ TC-04)', () => {
  it('TC-01: valid power module upgrade passes semantic diff & guard check', () => {
    const baseDir = createTempDir('edagit-base-');
    const targetDir = createTempDir('edagit-tc01-');

    writeProject(baseDir, {
      'DemoBoard.eprj3': '{"name":"DemoBoard","version":3}',
      'sch/main/main.esch2': BASE_SCH,
      'sch/main/main.ecfg': BASE_ECFG,
    });

    const upgradedSch =
      BASE_SCH +
      [
        '{"type":"COMPONENT","id":"c_u2","ticket":6} || {"designator":"U2","value":"SY8089AAAC","footprint":"SOT-23-5","lcscPart":"C78989","module":"power"}',
        '{"type":"COMPONENT","id":"c_l1","ticket":7} || {"designator":"L1","value":"2.2uH","footprint":"IND-SMD_L4.0","lcscPart":"C167220","module":"power"}',
        '{"type":"COMPONENT","id":"c_r11","ticket":8} || {"designator":"R11","value":"100k","footprint":"R0603","lcscPart":"C25803","module":"power"}',
        '{"type":"COMPONENT","id":"c_r12","ticket":9} || {"designator":"R12","value":"22k","footprint":"R0603","lcscPart":"C31850","module":"power"}',
        '{"type":"NET","id":"n_sw","ticket":10} || {"name":"SW_3V3","pins":["U2.LX","L1.1"],"module":"power"}',
      ].join('\n') +
      '\n';

    writeProject(targetDir, {
      'DemoBoard.eprj3': '{"name":"DemoBoard","version":3}',
      'sch/main/main.esch2': upgradedSch,
      'sch/main/main.ecfg': BASE_ECFG,
    });

    const baseIR = parseEprj3Directory(baseDir);
    const targetIR = parseEprj3Directory(targetDir);
    const diff = diffCircuits(baseIR, targetIR);

    expect(diff.summary.componentsModified).toBe(1);
    expect(diff.summary.componentsAdded).toBe(3);
    expect(diff.summary.netsAdded).toBe(1);

    const report = evaluateGuard(baseIR, targetIR, POLICY);
    expect(report.passed).toBe(true);
    expect(report.violations.filter((v) => v.severity === 'error')).toHaveLength(0);
  });

  it('TC-02: blocks out-of-scope MCU modification and silent rule downgrade', () => {
    const baseDir = createTempDir('edagit-base-');
    const targetDir = createTempDir('edagit-tc02-');

    writeProject(baseDir, {
      'DemoBoard.eprj3': '{"name":"DemoBoard","version":3}',
      'sch/main/main.esch2': BASE_SCH,
      'sch/main/main.ecfg': BASE_ECFG,
    });

    const violatedSch =
      BASE_SCH +
      [
        // Valid power change
        '{"type":"COMPONENT","id":"c_u2","ticket":6} || {"designator":"U2","value":"SY8089AAAC","footprint":"SOT-23-5","lcscPart":"C78989","module":"power"}',
        // Accidental AI out-of-scope mutations in locked MCU module
        '{"type":"COMPONENT","id":"c_r3","ticket":7} || {"designator":"R3","value":"100k"}',
        '{"type":"NET","id":"n_nrst","ticket":8} || {"name":"NRST","pins":["U1.7"],"module":"mcu"}',
      ].join('\n') +
      '\n';

    const downgradedEcfg = JSON.stringify(
      {
        rules: {
          minTrackWidth: { value: 0.1, unit: 'mm' },
          minClearance: { value: 0.15, unit: 'mm' },
        },
      },
      null,
      2,
    );

    writeProject(targetDir, {
      'DemoBoard.eprj3': '{"name":"DemoBoard","version":3}',
      'sch/main/main.esch2': violatedSch,
      'sch/main/main.ecfg': downgradedEcfg,
    });

    const report = evaluateGuard(
      parseEprj3Directory(baseDir),
      parseEprj3Directory(targetDir),
      POLICY,
    );

    expect(report.passed).toBe(false);
    expect(report.violations.some((v) => v.ruleId === 'scope-violation' && v.entityId === 'R3')).toBe(true);
    expect(report.violations.some((v) => v.ruleId === 'net-integrity' && v.entityId === 'NRST')).toBe(true);
    expect(report.violations.some((v) => v.ruleId === 'rule-downgrade' && v.entityId === 'minTrackWidth')).toBe(true);
    expect(report.suggestedCommands).toContain('edagit rollback HEAD --scope module:mcu');
    expect(report.suggestedCommands).toContain('edagit rollback HEAD --rules');
  });

  it('TC-03: surgical rollback restores locked MCU & rules while preserving valid POWER upgrade', () => {
    const baseDir = createTempDir('edagit-base-');
    const targetDir = createTempDir('edagit-tc03-');

    writeProject(baseDir, {
      'DemoBoard.eprj3': '{"name":"DemoBoard","version":3}',
      'sch/main/main.esch2': BASE_SCH,
      'sch/main/main.ecfg': BASE_ECFG,
    });

    const mixedSch =
      BASE_SCH +
      [
        '{"type":"COMPONENT","id":"c_u2","ticket":6} || {"designator":"U2","value":"SY8089AAAC","footprint":"SOT-23-5","lcscPart":"C78989","module":"power"}',
        '{"type":"COMPONENT","id":"c_r3","ticket":7} || {"designator":"R3","value":"100k"}',
        '{"type":"NET","id":"n_nrst","ticket":8} || {"name":"NRST","pins":["U1.7"],"module":"mcu"}',
      ].join('\n') +
      '\n';

    const downgradedEcfg = JSON.stringify(
      {
        rules: {
          minTrackWidth: { value: 0.1, unit: 'mm' },
          minClearance: { value: 0.15, unit: 'mm' },
        },
      },
      null,
      2,
    );

    writeProject(targetDir, {
      'DemoBoard.eprj3': '{"name":"DemoBoard","version":3}',
      'sch/main/main.esch2': mixedSch,
      'sch/main/main.ecfg': downgradedEcfg,
    });

    const baseIR = parseEprj3Directory(baseDir);
    const targetIR = parseEprj3Directory(targetDir);

    const rollbackRes = performScopedRollback(
      baseIR,
      targetIR,
      { module: 'mcu', rules: true },
      { policy: POLICY },
    );

    expect(rollbackRes.restoredComponents).toContain('R3');
    expect(rollbackRes.restoredNets).toContain('NRST');
    expect(rollbackRes.restoredRules).toContain('minTrackWidth');

    // Re-parse after rollback and verify: MCU restored, POWER preserved, Guard PASSES!
    const afterIR = parseEprj3Directory(targetDir);
    expect(afterIR.diagnostics).toHaveLength(0);
    expect(afterIR.components.get('R3')?.value).toBe('10k');
    expect(afterIR.nets.get('NRST')?.pins).toEqual(['R3.2', 'U1.7']);
    expect(afterIR.components.get('U2')?.value).toBe('SY8089AAAC'); // Preserved!
    expect(afterIR.rules.get('minTrackWidth')?.value).toBe(0.2);

    const afterReport = evaluateGuard(baseIR, afterIR, POLICY);
    expect(afterReport.passed).toBe(true);
  });

  it('keeps previous checkpoints intact and rejects invalid snapshot names', () => {
    const dir = createTempDir('edagit-cp-');
    writeProject(dir, { 'test.esch2': BASE_SCH });
    const cp = createCheckpoint(dir, '改版前');
    writeProject(dir, { 'test.esch2': 'later' });
    expect(() => createCheckpoint(dir, cp.name)).toThrow();
    expect(fs.readFileSync(path.join(cp.dir, 'test.esch2'), 'utf8')).toBe(BASE_SCH);
    for (const name of ['..', '.', 'a/b', 'a\\b', 'test:1']) {
      expect(() => createCheckpoint(dir, name)).toThrow('Invalid checkpoint');
      expect(() => resolveSnapshot('checkpoint:' + name, dir)).toThrow('Invalid checkpoint');
    }
  });

  it('preserves advanced YAML switches and refuses ambiguous rollback requests before writing', () => {
    const dir = createTempDir('edagit-config-');
    const checks = {
      checkLayerFlip: false, checkStackupChange: false, checkDecouplingRemoved: false,
      checkFootprintChange: false, checkBomValuePartSync: false,
    };
    writeProject(dir, { 'policy.yaml': JSON.stringify({ ...POLICY, checks }), 'main.esch2': BASE_SCH });
    const policy = loadGuardPolicy(path.join(dir, 'policy.yaml')).policy!;
    expect(policy.checks).toMatchObject(checks);
    const ir = parseEprj3Directory(dir);
    expect(() => performScopedRollback(ir, ir, { module: 'mcu' })).toThrow('requires');
    expect(() => performScopedRollback(ir, ir, { module: 'typo' }, { policy })).toThrow('Unknown');
    expect(() => performScopedRollback(ir, ir, { domain: 'pbc' as 'pcb' })).toThrow('domain');
    expect(fs.existsSync(path.join(dir, '.edagit'))).toBe(false);
  });

  it('TC-04: gracefully handles corrupted V3 log lines, missing BOM fields, and invalid policy YAML', () => {
    const baseDir = createTempDir('edagit-base-');
    const badDir = createTempDir('edagit-tc04-');

    writeProject(baseDir, {
      'DemoBoard.eprj3': '{"name":"DemoBoard","version":3}',
      'sch/main/main.esch2': BASE_SCH,
    });

    const brokenSch =
      BASE_SCH +
      [
        'CORRUPTED_LINE_WITHOUT_DELIMITER',
        '{"type":"COMPONENT","id":"c_c99","ticket":6} || {"designator":"C99","value":"100nF","module":"power"}',
      ].join('\n') +
      '\n';

    writeProject(badDir, {
      'DemoBoard.eprj3': '{"name":"DemoBoard","version":3}',
      'sch/main/main.esch2': brokenSch,
      'bad-policy.yaml': 'version: "not-a-number"\nlockedModules: 123',
    });

    // Invalid policy returns clean error instead of throwing
    const badPolicyRes = loadGuardPolicy(path.join(badDir, 'bad-policy.yaml'));
    expect(badPolicyRes.policy).toBeUndefined();
    expect(badPolicyRes.error).toContain('Invalid guard policy schema');

    // Corrupted V3 line + missing BOM metadata reported cleanly without crash
    const report = evaluateGuard(
      parseEprj3Directory(baseDir),
      parseEprj3Directory(badDir),
      POLICY,
    );
    expect(report.passed).toBe(false);
    expect(report.violations.some((v) => v.ruleId === 'parse-error')).toBe(true);
    expect(report.violations.some((v) => v.ruleId === 'bom-hygiene' && v.entityId === 'C99')).toBe(true);
  });
});
