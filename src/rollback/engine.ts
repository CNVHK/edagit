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

  // Group compensating V3 log records by relative file path
  const appendsByFile = new Map<string, Array<{ baseRec?: V3LogRecord; targetRec?: V3LogRecord }>>();
  const restoredComponents: string[] = [];
  const restoredNets: string[] = [];
  const restoredRules: string[] = [];

  const queueRecordRollback = (
    filePath: string,
    baseRec?: V3LogRecord,
    targetRec?: V3LogRecord,
  ) => {
    const list = appendsByFile.get(filePath) ?? [];
    list.push({ baseRec, targetRec });
    appendsByFile.set(filePath, list);
  };

  // 1. Components rollback
  for (const designator of targetDesignators) {
    const bComp = base.components.get(designator);
    const tComp = target.components.get(designator);
    const filePath = bComp?.filePath ?? tComp?.filePath;
    if (!filePath) continue;

    const bRec = bComp ? base.files.get(filePath)?.activeRecords.get(bComp.recordId) : undefined;
    const tRec = tComp ? target.files.get(filePath)?.activeRecords.get(tComp.recordId) : undefined;

    if (bRec && (!tRec || JSON.stringify(bRec.payload) !== JSON.stringify(tRec.payload))) {
      queueRecordRollback(filePath, bRec, tRec);
      restoredComponents.push(designator);
    } else if (!bRec && tRec) {
      // Component was added out-of-scope in target -> soft delete it
      queueRecordRollback(filePath, undefined, tRec);
      restoredComponents.push(designator);
    }
  }

  // 2. Nets rollback
  for (const netName of targetNetNames) {
    const bNet = base.nets.get(netName);
    const tNet = target.nets.get(netName);
    const filePath = bNet?.filePath ?? tNet?.filePath;
    if (!filePath) continue;

    const bRec = bNet ? base.files.get(filePath)?.activeRecords.get(bNet.recordId) : undefined;
    const tRec = tNet ? target.files.get(filePath)?.activeRecords.get(tNet.recordId) : undefined;

    if (bRec && (!tRec || JSON.stringify(bRec.payload) !== JSON.stringify(tRec.payload))) {
      queueRecordRollback(filePath, bRec, tRec);
      restoredNets.push(netName);
    } else if (!bRec && tRec) {
      queueRecordRollback(filePath, undefined, tRec);
      restoredNets.push(netName);
    }
  }

  const touchedFiles: string[] = [];
  let writtenRecords = 0;

  // Apply V3 append-only compensating log lines with strict ascending ticket & self-validation
  for (const [relPath, ops] of appendsByFile.entries()) {
    const absPath = path.join(target.rootDir, relPath);
    const currentContent = fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : '';
    let nextTicket = target.files.get(relPath)?.maxTicket ?? 0;

    const newLines: string[] = [];
    for (const op of ops) {
      nextTicket += 1;
      if (op.baseRec) {
        newLines.push(
          formatV3LogLine(
            {
              type: op.baseRec.meta.type,
              id: op.baseRec.meta.id,
              ticket: nextTicket,
              action: 'upsert',
              author: 'edagit-rollback',
            },
            op.baseRec.payload,
          ),
        );
      } else if (op.targetRec) {
        newLines.push(
          formatV3LogLine(
            {
              type: op.targetRec.meta.type,
              id: op.targetRec.meta.id,
              ticket: nextTicket,
              action: 'delete',
              deleted: true,
              author: 'edagit-rollback',
            },
            {},
          ),
        );
      }
    }

    if (newLines.length === 0) continue;

    const separator = currentContent.length > 0 && !currentContent.endsWith('\n') ? '\n' : '';
    const candidateContent = `${currentContent}${separator}${newLines.join('\n')}\n`;

    // Self-check before writing to disk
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
    writtenRecords += newLines.length;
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
      const existing = fs.existsSync(absPath)
        ? (JSON.parse(fs.readFileSync(absPath, 'utf8')) as Record<string, unknown>)
        : {};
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
