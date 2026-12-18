import fs from 'node:fs';
import path from 'node:path';
import type {
  CircuitIR,
  GuardPolicy,
  RollbackResult,
  RollbackScope,
  V3LogRecord,
} from '../types.js';
import { formatV3LogLine, parseV3Log } from '../parser/v3log.js';
import { resolveComponentModule, resolveNetModule } from '../guard/policy.js';

interface SectionPatchOp {
  sectionIndex: number;
  baseRec?: V3LogRecord;
  targetRec?: V3LogRecord;
}

export function performScopedRollback(
  base: CircuitIR,
  target: CircuitIR,
  scope: RollbackScope,
  options?: { policy?: GuardPolicy; dryRun?: boolean },
): RollbackResult {
  const dryRun = options?.dryRun ?? false;
  const policy = options?.policy;

  const targetDesignators = new Set<string>(scope.components ?? []);
  const targetNetNames = new Set<string>(scope.nets ?? []);

  // Expand module scope into concrete components & nets
  if (scope.module && policy) {
    for (const comp of [...base.components.values(), ...target.components.values()]) {
      if (resolveComponentModule(comp, policy) === scope.module) {
        targetDesignators.add(comp.designator);
      }
    }
    for (const net of [...base.nets.values(), ...target.nets.values()]) {
      if (resolveNetModule(net, policy) === scope.module) {
        targetNetNames.add(net.name);
      }
    }
  }

  const opsByFile = new Map<string, SectionPatchOp[]>();
  const restoredComponents: string[] = [];
  const restoredNets: string[] = [];
  const restoredRules: string[] = [];

  const queueOp = (filePath: string, op: SectionPatchOp) => {
    const list = opsByFile.get(filePath) ?? [];
    list.push(op);
    opsByFile.set(filePath, list);
  };

  // 1. Components rollback (including EasyEDA Pro child ATTR records by parentId)
  for (const designator of targetDesignators) {
    const bComp = base.components.get(designator);
    const tComp = target.components.get(designator);
    const filePath = bComp?.filePath ?? tComp?.filePath;
    if (!filePath) continue;

    const sectionIndex = tComp?.sectionIndex ?? bComp?.sectionIndex ?? 0;
    const bSec = base.files.get(filePath)?.sections[bComp?.sectionIndex ?? sectionIndex];
    const tSec = target.files.get(filePath)?.sections[sectionIndex];

    const bRec = bComp ? bSec?.activeRecords.get(bComp.recordId) : undefined;
    const tRec = tComp ? tSec?.activeRecords.get(tComp.recordId) : undefined;

    let compTouched = false;

    if (bRec && (!tRec || JSON.stringify(bRec.payload) !== JSON.stringify(tRec.payload))) {
      queueOp(filePath, { sectionIndex, baseRec: bRec, targetRec: tRec });
      compTouched = true;
    } else if (!bRec && tRec) {
      queueOp(filePath, { sectionIndex, baseRec: undefined, targetRec: tRec });
      compTouched = true;
    }

    // Also reconcile child ATTR records belonging to this component
    const allAttrIds = new Set<string>([
      ...(bComp?.attrRecordIds ?? []),
      ...(tComp?.attrRecordIds ?? []),
    ]);
    for (const attrId of allAttrIds) {
      const bAttr = bSec?.activeRecords.get(attrId);
      const tAttr = tSec?.activeRecords.get(attrId);
      if (bAttr && (!tAttr || JSON.stringify(bAttr.payload) !== JSON.stringify(tAttr.payload))) {
        queueOp(filePath, { sectionIndex, baseRec: bAttr, targetRec: tAttr });
        compTouched = true;
      } else if (!bAttr && tAttr) {
        queueOp(filePath, { sectionIndex, baseRec: undefined, targetRec: tAttr });
        compTouched = true;
      }
    }

    if (compTouched) {
      restoredComponents.push(designator);
    }
  }

  // 2. Nets rollback
  for (const netName of targetNetNames) {
    const bNet = base.nets.get(netName);
    const tNet = target.nets.get(netName);
    const filePath = bNet?.filePath ?? tNet?.filePath;
    if (!filePath) continue;

    const sectionIndex = tNet?.sectionIndex ?? bNet?.sectionIndex ?? 0;
    const bSec = base.files.get(filePath)?.sections[bNet?.sectionIndex ?? sectionIndex];
    const tSec = target.files.get(filePath)?.sections[sectionIndex];

    const bRec = bNet ? bSec?.activeRecords.get(bNet.recordId) : undefined;
    const tRec = tNet ? tSec?.activeRecords.get(tNet.recordId) : undefined;

    if (bRec && (!tRec || JSON.stringify(bRec.payload) !== JSON.stringify(tRec.payload))) {
      queueOp(filePath, { sectionIndex, baseRec: bRec, targetRec: tRec });
      restoredNets.push(netName);
    } else if (!bRec && tRec) {
      queueOp(filePath, { sectionIndex, baseRec: undefined, targetRec: tRec });
      restoredNets.push(netName);
    }
  }

  const touchedFiles: string[] = [];
  let writtenRecords = 0;

  // Rebuild file by appending compensating lines to the exact DocumentSection with strictly ascending tickets
  for (const [relPath, ops] of opsByFile.entries()) {
    const fileState = target.files.get(relPath);
    if (!fileState) continue;

    const opsBySection = new Map<number, SectionPatchOp[]>();
    for (const op of ops) {
      const list = opsBySection.get(op.sectionIndex) ?? [];
      list.push(op);
      opsBySection.set(op.sectionIndex, list);
    }

    const absPath = path.join(target.rootDir, relPath);
    const useTrailingPipe = fileState.sections.some((s) =>
      s.rawLines.some((l) => l.trimEnd().endsWith('|')),
    );

    const rebuiltLines: string[] = [];
    let fileWritten = 0;

    for (const sec of fileState.sections) {
      rebuiltLines.push(...sec.rawLines);
      const secOps = opsBySection.get(sec.sectionIndex);
      if (!secOps || secOps.length === 0) continue;

      let nextTicket = sec.maxTicket;
      // Ensure previous line in section has trailing pipe if file uses trailing pipes
      if (useTrailingPipe && rebuiltLines.length > 0) {
        const lastIdx = rebuiltLines.length - 1;
        if (!rebuiltLines[lastIdx]!.trimEnd().endsWith('|')) {
          rebuiltLines[lastIdx] = `${rebuiltLines[lastIdx]!.trimEnd()}|`;
        }
      }

      for (const op of secOps) {
        nextTicket += 1;
        if (op.baseRec) {
          rebuiltLines.push(
            formatV3LogLine(
              {
                type: op.baseRec.meta.type,
                id: op.baseRec.meta.id,
                ticket: nextTicket,
              },
              op.baseRec.payload,
              { trailingPipe: useTrailingPipe },
            ),
          );
        } else if (op.targetRec) {
          rebuiltLines.push(
            formatV3LogLine(
              {
                type: op.targetRec.meta.type,
                id: op.targetRec.meta.id,
                ticket: nextTicket,
                deleted: true,
                action: 'delete',
              },
              {},
              { trailingPipe: useTrailingPipe },
            ),
          );
        }
        fileWritten += 1;
      }
    }

    if (fileWritten === 0) continue;

    const candidateContent = `${rebuiltLines.join('\n')}\n`;

    // Self-verification before writing to disk
    const verify = parseV3Log(candidateContent, relPath);
    const hasFatalParseError = verify.diagnostics.some((d) => d.severity === 'error');
    if (hasFatalParseError) {
      throw new Error(
        `Self-verification failed for ${relPath} during rollback: ${verify.diagnostics
          .map((d) => d.message)
          .join('; ')}`,
      );
    }

    if (!dryRun) {
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, candidateContent, 'utf8');
    }
    writtenRecords += fileWritten;
    touchedFiles.push(relPath);
  }

  // 3. Optional .ecfg rules rollback
  if (scope.rules) {
    const rulesByFile = new Map<string, Array<{ key: string; baseVal: unknown }>>();
    for (const [key, bRule] of base.rules.entries()) {
      const tRule = target.rules.get(key);
      if (!tRule || tRule.value !== bRule.value) {
        const list = rulesByFile.get(bRule.filePath) ?? [];
        list.push({ key, baseVal: bRule.value });
        rulesByFile.set(bRule.filePath, list);
        restoredRules.push(key);
      }
    }

    for (const [relPath, updates] of rulesByFile.entries()) {
      if (!relPath.endsWith('.ecfg')) continue;
      const absPath = path.join(target.rootDir, relPath);
      const raw = fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8').trim() : '';
      if (raw.includes('||')) {
        // V3 log format .ecfg: append compensating RULE records
        const parsed = parseV3Log(raw, relPath);
        const lines = raw.split(/\r?\n/);
        let nextTicket = parsed.state.maxTicket;
        for (const u of updates) {
          nextTicket += 1;
          lines.push(
            formatV3LogLine(
              { type: 'RULE', id: u.key, ticket: nextTicket },
              { key: u.key, value: u.baseVal },
              { trailingPipe: true },
            ),
          );
        }
        if (!dryRun) {
          fs.writeFileSync(absPath, `${lines.join('\n')}\n`, 'utf8');
        }
        writtenRecords += updates.length;
        if (!touchedFiles.includes(relPath)) touchedFiles.push(relPath);
        continue;
      }

      const existing = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const container =
        typeof existing.rules === 'object' && existing.rules !== null
          ? (existing.rules as Record<string, unknown>)
          : existing;
      for (const u of updates) {
        const cur = container[u.key];
        if (typeof cur === 'object' && cur !== null && 'value' in cur) {
          (cur as Record<string, unknown>).value = u.baseVal;
        } else {
          container[u.key] = u.baseVal;
        }
      }
      if (!dryRun) {
        fs.writeFileSync(absPath, `${JSON.stringify(existing, null, 2)}\n`, 'utf8');
      }
      writtenRecords += updates.length;
      if (!touchedFiles.includes(relPath)) touchedFiles.push(relPath);
    }
  }

  return {
    dryRun,
    restoredComponents,
    restoredNets,
    restoredRules,
    writtenRecords,
    touchedFiles,
  };
}
