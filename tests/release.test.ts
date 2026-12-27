import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  diffCircuits,
  parseEprj3Directory,
  resolveSnapshot,
  writeReleaseBundle,
} from '../src/index.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('edagit release ECN bundle', () => {
  it('generates formal ECN.md, diff-report.html, and manifest.json from real Git history', () => {
    const projectDir = path.resolve('projects/edagit_test');
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edagit-release-'));
    tempDirs.push(outDir);

    // Compare commit where edagit_test was blank frame vs baseline commit with ESP32S3 + R1~R4
    const baseSnap = resolveSnapshot('3528391', projectDir);
    const targetSnap = resolveSnapshot('d61ff64', projectDir);
    try {
      const baseIR = parseEprj3Directory(baseSnap.dir);
      const targetIR = parseEprj3Directory(targetSnap.dir);
      const diff = diffCircuits(baseIR, targetIR, { baseLabel: 'v0.1', targetLabel: 'v1.0' });

      const bundle = writeReleaseBundle({
        baseIR,
        targetIR,
        diff,
        cliInfo: { available: true, executable: 'lceda-pro.exe' },
        outDir,
        versionTag: 'v1.0.0',
      });

      expect(fs.existsSync(bundle.ecnPath)).toBe(true);
      expect(fs.existsSync(bundle.htmlPath)).toBe(true);
      expect(fs.existsSync(bundle.manifestPath)).toBe(true);

      const ecn = fs.readFileSync(bundle.ecnPath, 'utf8');
      expect(ecn).toContain('Engineering Change Notice (ECN) — v1.0.0');
      expect(ecn).toContain('立创·ESP32S3开发板');
      expect(ecn).toContain('GND');

      const manifest = JSON.parse(fs.readFileSync(bundle.manifestPath, 'utf8'));
      expect(manifest.passedGuard).toBe(true);
      expect(manifest.summary.componentsAdded).toBe(5);
      expect(manifest.summary.netsAdded).toBe(6);
      const forced = writeReleaseBundle({
        baseIR, targetIR, diff, outDir, cliInfo: { available: true },
        drcResult: { executed: true, passed: false, errorCount: 1, summary: 'One issue' },
      });
      expect(forced.passedGuard).toBe(false);
      expect(JSON.parse(fs.readFileSync(forced.manifestPath, 'utf8')).passedGuard).toBe(false);
    } finally {
      baseSnap.cleanup();
      targetSnap.cleanup();
    }
  });
});
