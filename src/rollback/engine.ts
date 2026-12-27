import fs from 'node:fs';
import path from 'node:path';
import type {
  CircuitIR,
  GuardPolicy,
  RollbackResult,
  RollbackScope,
  UndoEntry,
  UndoResult,
  V3LogRecord,
} from '../types.js';
import { formatV3LogLine, parseV3Log } from '../parser/v3log.js';
import { parseEprj3Directory } from '../parser/eprj3.js';
import { resolveComponentModule, resolveNetModule } from '../guard/policy.js';

interface SectionPatchOp {
  sectionIndex: number;
  baseRec?: V3LogRecord;
  targetRec?: V3LogRecord;
}

export function parseRollbackDomain(value: unknown): NonNullable<RollbackScope['domain']> {
  if (value === undefined) return 'all';
  if (value === 'all' || value === 'pcb' || value === 'sch') return value;
  throw new Error('Invalid rollback domain. Expected all, pcb or sch.');
}

function getUndoRoot(projectDir: string): string {
  return path.join(path.resolve(projectDir), '.edagit', 'undo');
}

function readUndoStack(projectDir: string): UndoEntry[] {
  const stackPath = path.join(getUndoRoot(projectDir), 'stack.json');
  if (!fs.existsSync(stackPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(stackPath, 'utf8'));
    return Array.isArray(parsed) ? (parsed as UndoEntry[]) : [];
  } catch {
    return [];
  }
}

function writeUndoStack(projectDir: string, stack: UndoEntry[]): void {
  const undoRoot = getUndoRoot(projectDir);
  fs.mkdirSync(undoRoot, { recursive: true });
  fs.writeFileSync(path.join(undoRoot, 'stack.json'), `${JSON.stringify(stack, null, 2)}\n`, 'utf8');
}

function saveUndoBackup(
  targetDir: string,
  touchedFiles: string[],
  restoredComponents: string[],
  restoredNets: string[],
  restoredRules: string[],
  boardFile?: string,
): string {
  const undoId = `undo-${Date.now()}`;
  const backupDir = path.join(getUndoRoot(targetDir), undoId);
  fs.mkdirSync(backupDir, { recursive: true });

  for (const relPath of touchedFiles) {
    const src = path.join(targetDir, relPath);
    if (fs.existsSync(src)) {
      const dst = path.join(backupDir, relPath);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }
  }

  const stack = readUndoStack(targetDir);
  stack.push({
    boardFile,
    undoId,
    timestamp: new Date().toISOString(),
    restoredComponents,
    restoredNets,
    restoredRules,
    touchedFiles,
  });
  writeUndoStack(targetDir, stack);
  return undoId;
}

export function listUndoHistory(targetDir: string): UndoEntry[] {
  return readUndoStack(targetDir);
}

export function performScopedRollback(
  base: CircuitIR,
  target: CircuitIR,
  scope: RollbackScope,
  options?: { policy?: GuardPolicy; dryRun?: boolean; recordUndo?: boolean },
): RollbackResult {
  const dryRun = options?.dryRun ?? false;
  const recordUndo = options?.recordUndo ?? true;
  if (base.pcb.boards.length > 1 || target.pcb.boards.length > 1) {
    throw new Error('Select one PCB before rollback in a multi-board project.');
  }
  const policy = options?.policy;
  const domain = parseRollbackDomain(scope.domain);
  const allowSch = domain === 'all' || domain === 'sch';
  const allowPcb = domain === 'all' || domain === 'pcb';

  const targetDesignators = new Set<string>(scope.components ?? []);
  const targetNetNames = new Set<string>(scope.nets ?? []);

  // Expand module scope into concrete components & nets
  if (scope.module !== undefined) {
    if (!policy) throw new Error('Module rollback requires an eda-guard.yaml policy.');
    if (!scope.module || !Object.hasOwn(policy.modules, scope.module)) {
      throw new Error(`Unknown rollback module: ${scope.module}`);
    }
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
    const isSchFile = filePath.endsWith('.esch2');
    const isPcbFile = filePath.endsWith('.epcb2');
    if (isSchFile && !allowSch) return;
    if (isPcbFile && !allowPcb) return;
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
    const fileAllowed =
      (!bComp || !tComp || bComp.filePath === tComp.filePath) &&
      ((filePath.endsWith('.esch2') && allowSch) ||
        (filePath.endsWith('.epcb2') && allowPcb) ||
        (!filePath.endsWith('.esch2') && !filePath.endsWith('.epcb2')));

    if (fileAllowed) {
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
    }

    if (compTouched) {
      restoredComponents.push(designator);
    }

    // 1b. Also rollback PCB placement record in .epcb2 if component moved/rotated/flipped/added/removed on PCB
    const pcbFile = bComp?.pcb?.filePath ?? tComp?.pcb?.filePath;
    if (allowPcb && pcbFile && (pcbFile !== filePath || bComp?.filePath !== tComp?.filePath)) {
      const pcbSecIdx = tComp?.pcb?.sectionIndex ?? bComp?.pcb?.sectionIndex ?? 0;
      const bPcbSec = base.files.get(pcbFile)?.sections[bComp?.pcb?.sectionIndex ?? pcbSecIdx];
      const tPcbSec = target.files.get(pcbFile)?.sections[pcbSecIdx];
      const bPcbRec = bComp?.pcb ? bPcbSec?.activeRecords.get(bComp.pcb.recordId) : undefined;
      const tPcbRec = tComp?.pcb ? tPcbSec?.activeRecords.get(tComp.pcb.recordId) : undefined;

      let pcbTouched = false;
      if (bPcbRec && (!tPcbRec || JSON.stringify(bPcbRec.payload) !== JSON.stringify(tPcbRec.payload))) {
        queueOp(pcbFile, { sectionIndex: pcbSecIdx, baseRec: bPcbRec, targetRec: tPcbRec });
        pcbTouched = true;
      } else if (!bPcbRec && tPcbRec) {
        queueOp(pcbFile, { sectionIndex: pcbSecIdx, baseRec: undefined, targetRec: tPcbRec });
        pcbTouched = true;
      }

      if (pcbTouched && !restoredComponents.includes(designator)) {
        restoredComponents.push(designator);
      }
    }
  }

  // 2. Nets rollback (NET records + net-scoped PCB tracks, vias, pours, teardrops)
  const reconcilePcbNetMap = (
    baseMap: Map<string, { recordId: string; sectionIndex: number; netName?: string; filePath: string }>,
    targetMap: Map<string, { recordId: string; sectionIndex: number; netName?: string; filePath: string }>,
    netName: string,
  ): boolean => {
    let touched = false;
    const ids = new Set<string>();
    for (const [id, ent] of baseMap.entries()) {
      if (ent.netName === netName) ids.add(id);
    }
    for (const [id, ent] of targetMap.entries()) {
      if (ent.netName === netName) ids.add(id);
    }
    for (const id of ids) {
      const bEnt = baseMap.get(id);
      const tEnt = targetMap.get(id);
      const fp = bEnt?.filePath ?? tEnt?.filePath;
      if (!fp) continue;
      const secIdx = tEnt?.sectionIndex ?? bEnt?.sectionIndex ?? 0;
      const bSec = base.files.get(fp)?.sections[bEnt?.sectionIndex ?? secIdx];
      const tSec = target.files.get(fp)?.sections[secIdx];
      const bRec = bEnt ? bSec?.activeRecords.get(id) : undefined;
      const tRec = tEnt ? tSec?.activeRecords.get(id) : undefined;

      if (bRec && (!tRec || JSON.stringify(bRec.payload) !== JSON.stringify(tRec.payload))) {
        queueOp(fp, { sectionIndex: secIdx, baseRec: bRec, targetRec: tRec });
        touched = true;
      } else if (!bRec && tRec) {
        queueOp(fp, { sectionIndex: secIdx, baseRec: undefined, targetRec: tRec });
        touched = true;
      }
    }
    return touched;
  };

  for (const netName of targetNetNames) {
    let netTouched = false;
    const bNet = base.nets.get(netName);
    const tNet = target.nets.get(netName);
    const filePath = bNet?.filePath ?? tNet?.filePath;
    if (filePath) {
      const netFileAllowed =
        (filePath.endsWith('.esch2') && allowSch) ||
        (filePath.endsWith('.epcb2') && allowPcb) ||
        (!filePath.endsWith('.esch2') && !filePath.endsWith('.epcb2'));
      if (netFileAllowed) {
        const sectionIndex = tNet?.sectionIndex ?? bNet?.sectionIndex ?? 0;
        const bSec = base.files.get(filePath)?.sections[bNet?.sectionIndex ?? sectionIndex];
        const tSec = target.files.get(filePath)?.sections[sectionIndex];

        const bRec = bNet ? bSec?.activeRecords.get(bNet.recordId) : undefined;
        const tRec = tNet ? tSec?.activeRecords.get(tNet.recordId) : undefined;

        if (bRec && (!tRec || JSON.stringify(bRec.payload) !== JSON.stringify(tRec.payload))) {
          queueOp(filePath, { sectionIndex, baseRec: bRec, targetRec: tRec });
          netTouched = true;
        } else if (!bRec && tRec) {
          queueOp(filePath, { sectionIndex, baseRec: undefined, targetRec: tRec });
          netTouched = true;
        }
      }
    }

    if (allowPcb) {
      if (reconcilePcbNetMap(base.pcb.tracks, target.pcb.tracks, netName)) netTouched = true;
      if (reconcilePcbNetMap(base.pcb.vias, target.pcb.vias, netName)) netTouched = true;
      if (reconcilePcbNetMap(base.pcb.pours, target.pcb.pours, netName)) netTouched = true;
      if (reconcilePcbNetMap(base.pcb.teardrops, target.pcb.teardrops, netName)) netTouched = true;
    }

    if (netTouched && !restoredNets.includes(netName)) {
      restoredNets.push(netName);
    }
  }

  const touchedFiles: string[] = [];
  let writtenRecords = 0;

  // Prepare candidate V3 file contents first so we can save undo backup before any mutation
  const pendingWrites = new Map<string, string>();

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

    pendingWrites.set(relPath, candidateContent);
    writtenRecords += fileWritten;
    touchedFiles.push(relPath);
  }

  // 3. Optional .ecfg rules rollback
  if (scope.rules) {
    const rulesByFile = new Map<string, Array<{ key: string; baseVal: unknown }>>();
    for (const [key, bRule] of base.rules.entries()) {
      // Derived PCB measurements have no writable .ecfg record.
      if (!bRule.filePath.endsWith('.ecfg')) continue;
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
        pendingWrites.set(relPath, `${lines.join('\n')}\n`);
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
      pendingWrites.set(relPath, `${JSON.stringify(existing, null, 2)}\n`);
      writtenRecords += updates.length;
      if (!touchedFiles.includes(relPath)) touchedFiles.push(relPath);
    }
  }

  let undoId: string | undefined;
  if (!dryRun && pendingWrites.size > 0) {
    if (recordUndo) {
      undoId = saveUndoBackup(
        target.rootDir,
        touchedFiles,
        restoredComponents,
        restoredNets,
        restoredRules,
        target.pcb.boards[0],
      );
    }
    for (const [relPath, content] of pendingWrites.entries()) {
      const absPath = path.join(target.rootDir, relPath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, content, 'utf8');
    }
  }

  return {
    dryRun,
    undoId,
    restoredComponents,
    restoredNets,
    restoredRules,
    writtenRecords,
    touchedFiles,
  };
}

/**
 * Undo a previous scoped rollback by replaying the pre-rollback entities back with strictly ascending V3 tickets.
 * This guarantees EasyEDA Pro desktop client live-sync picks up the restoration cleanly without losing other edits.
 */
export function undoLastRollback(
  targetDir: string,
  options?: { undoId?: string; dryRun?: boolean },
): UndoResult {
  const absTarget = path.resolve(targetDir);
  const dryRun = options?.dryRun ?? false;
  const stack = readUndoStack(absTarget);

  if (stack.length === 0) {
    throw new Error(`No rollback history found in ${absTarget}.`);
  }

  const idx = options?.undoId
    ? stack.findIndex((e) => e.undoId === options.undoId)
    : stack.length - 1;
  if (idx === -1) {
    throw new Error(`Undo entry '${options?.undoId}' not found.`);
  }

  const entry = stack[idx]!;
  const backupDir = path.join(getUndoRoot(absTarget), entry.undoId);
  if (!fs.existsSync(backupDir)) {
    throw new Error(`Backup files for '${entry.undoId}' are missing at ${backupDir}.`);
  }

  const preRollbackIR = parseEprj3Directory(backupDir);
  const boardFile = entry.boardFile ?? entry.touchedFiles.find(f => f.endsWith('.epcb2'));
  const currentIR = parseEprj3Directory(absTarget, { boardFile });
  if (boardFile && !currentIR.pcb.boards.length) throw new Error('Undo PCB is missing.');

  const onlyPcb = entry.touchedFiles.length > 0 && entry.touchedFiles.every((f) => f.endsWith('.epcb2'));
  const onlySch = entry.touchedFiles.length > 0 && entry.touchedFiles.every((f) => f.endsWith('.esch2'));
  const undoDomain: RollbackScope['domain'] = onlyPcb ? 'pcb' : onlySch ? 'sch' : 'all';

  const res = performScopedRollback(
    preRollbackIR,
    currentIR,
    {
      components: entry.restoredComponents,
      nets: entry.restoredNets,
      rules: entry.restoredRules.length > 0,
      domain: undoDomain,
    },
    { dryRun, recordUndo: false },
  );

  if (!dryRun) {
    stack.splice(idx, 1);
    writeUndoStack(absTarget, stack);
    fs.rmSync(backupDir, { recursive: true, force: true });
  }

  return {
    dryRun,
    undoId: entry.undoId,
    revertedComponents: res.restoredComponents,
    revertedNets: res.restoredNets,
    revertedRules: res.restoredRules,
    writtenRecords: res.writtenRecords,
    touchedFiles: res.touchedFiles,
  };
}
