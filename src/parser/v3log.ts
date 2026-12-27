import { z } from 'zod';
import type {
  DocumentSection,
  FileLogState,
  ParseDiagnostic,
  V3LogMeta,
  V3LogRecord,
} from '../types.js';

const V3MetaSchema = z.object({
  type: z.string().min(1),
  id: z.string().min(1).optional(),
  ticket: z.number().int().nonnegative(),
  action: z.enum(['upsert', 'delete']).optional(),
  deleted: z.boolean().optional(),
  author: z.string().optional(),
  timestamp: z.string().optional(),
});

export interface ParseV3LogResult {
  state: FileLogState;
  diagnostics: ParseDiagnostic[];
}

/**
 * Parse an EasyEDA Pro V3 Multi-Document Append-Only Log file (.esch2 / .epcb2 / .ecfg / .epan2).
 *
 * Real EasyEDA Pro format details:
 * - Multiple logical sub-documents separated by `DOCHEAD` lines (e.g. SYMBOL, DEVICE, BLOB, SCH_PAGE, PCB).
 * - Line syntax: `{"type":"...","ticket":N,"id":"..."}||{"key":"value"}|` (trailing `|` optional on last line).
 * - Deletion syntax: `{"type":"ATTR","ticket":34,"id":"e536"}|||` (empty payload after `||`) OR `deleted: true` / `action: "delete"`.
 * - Malformed lines are recorded in diagnostics without crashing.
 */
export function parseV3Log(content: string, filePath: string): ParseV3LogResult {
  const diagnostics: ParseDiagnostic[] = [];
  const sections: DocumentSection[] = [];
  const sectionRecords = new Map<number, V3LogRecord[]>();

  const ensureSection = (docType: string, docUuid?: string, headLine?: string): DocumentSection => {
    const sec: DocumentSection = {
      sectionIndex: sections.length,
      docType,
      docUuid,
      headLine,
      maxTicket: 0,
      rawLines: [],
      activeRecords: new Map<string, V3LogRecord>(),
    };
    sections.push(sec);
    sectionRecords.set(sec.sectionIndex, []);
    return sec;
  };

  let currentSection: DocumentSection | undefined;

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const originalLine = lines[i] ?? '';
    const trimmed = originalLine.trim();
    const lineNumber = i + 1;

    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) {
      continue;
    }

    const sepIdx = trimmed.indexOf('||');
    if (sepIdx === -1) {
      diagnostics.push({
        severity: 'error',
        code: 'V3_MISSING_DELIMITER',
        filePath,
        lineNumber,
        message: `Line ${lineNumber} is missing '||' V3 log delimiter.`,
      });
      if (currentSection) currentSection.rawLines.push(originalLine);
      continue;
    }

    const metaStr = trimmed.slice(0, sepIdx).trim();
    let payloadStr = trimmed.slice(sepIdx + 2).trim();
    // Strip single trailing record terminator `|` used by EasyEDA Pro
    if (payloadStr.endsWith('|')) {
      payloadStr = payloadStr.slice(0, -1).trim();
    }

    let rawMeta: unknown;
    try {
      rawMeta = JSON.parse(metaStr);
    } catch {
      diagnostics.push({
        severity: 'error',
        code: 'V3_INVALID_META_JSON',
        filePath,
        lineNumber,
        message: `Line ${lineNumber} has invalid metadata JSON.`,
      });
      if (currentSection) currentSection.rawLines.push(originalLine);
      continue;
    }

    // Some 4.1 exports omit the sequence number on document boundaries only.
    if (rawMeta && typeof rawMeta === 'object' && 'type' in rawMeta &&
        rawMeta.type === 'DOCHEAD' && !('ticket' in rawMeta)) {
      rawMeta = { ...rawMeta, ticket: 0 };
    }
    // Legacy library PART declarations can be unsequenced in simulation projects.
    if (currentSection?.docType === 'SYMBOL' && rawMeta && typeof rawMeta === 'object' &&
        'type' in rawMeta && rawMeta.type === 'PART' && 'ticket' in rawMeta && rawMeta.ticket === null) {
      rawMeta = { ...rawMeta, ticket: 0 };
    }
    const metaResult = V3MetaSchema.safeParse(rawMeta);
    if (!metaResult.success) {
      diagnostics.push({
        severity: 'error',
        code: 'V3_INVALID_META_SCHEMA',
        filePath,
        lineNumber,
        message: `Line ${lineNumber} metadata failed schema validation: ${metaResult.error.issues
          .map((e) => `${e.path.join('.')}: ${e.message}`)
          .join('; ')}`,
      });
      if (currentSection) currentSection.rawLines.push(originalLine);
      continue;
    }

    const meta = metaResult.data;
    const isEmptyPayloadDelete = payloadStr.length === 0;
    let payloadObj: Record<string, unknown> = {};

    if (!isEmptyPayloadDelete) {
      let rawPayload: unknown;
      try {
        rawPayload = JSON.parse(payloadStr);
      } catch {
        diagnostics.push({
          severity: 'error',
          code: 'V3_INVALID_PAYLOAD_JSON',
          filePath,
          lineNumber,
          message: `Line ${lineNumber} has invalid payload JSON.`,
        });
        if (currentSection) currentSection.rawLines.push(originalLine);
        continue;
      }

      if (typeof rawPayload !== 'object' || rawPayload === null || Array.isArray(rawPayload)) {
        diagnostics.push({
          severity: 'error',
          code: 'V3_INVALID_PAYLOAD_OBJECT',
          filePath,
          lineNumber,
          message: `Line ${lineNumber} payload must be a JSON object.`,
        });
        if (currentSection) currentSection.rawLines.push(originalLine);
        continue;
      }
      payloadObj = rawPayload as Record<string, unknown>;
    }

    if (meta.type.toUpperCase() === 'DOCHEAD') {
      const docType = typeof payloadObj.docType === 'string' ? payloadObj.docType : 'UNKNOWN';
      const docUuid = typeof payloadObj.uuid === 'string' ? payloadObj.uuid : undefined;
      currentSection = ensureSection(docType, docUuid, originalLine);
      currentSection.rawLines.push(originalLine);
      if (meta.ticket > currentSection.maxTicket) {
        currentSection.maxTicket = meta.ticket;
      }
      continue;
    }

    if (!currentSection) {
      currentSection = ensureSection('SCH_PAGE');
    }
    currentSection.rawLines.push(originalLine);

    if (meta.ticket > currentSection.maxTicket) {
      currentSection.maxTicket = meta.ticket;
    }

    const normalizedMeta: V3LogMeta = isEmptyPayloadDelete
      ? { ...meta, deleted: true, action: 'delete' }
      : meta;

    sectionRecords.get(currentSection.sectionIndex)!.push({
      meta: normalizedMeta,
      payload: payloadObj,
      filePath,
      lineNumber,
      sectionIndex: currentSection.sectionIndex,
      docType: currentSection.docType,
    });
  }

  // Replay records per section in ascending ticket order
  const globalActiveRecords = new Map<string, V3LogRecord>();
  let globalMaxTicket = 0;

  for (const sec of sections) {
    const recs = sectionRecords.get(sec.sectionIndex) ?? [];
    recs.sort((a, b) => a.meta.ticket - b.meta.ticket || a.lineNumber - b.lineNumber);

    for (const record of recs) {
      if (record.meta.ticket > sec.maxTicket) {
        sec.maxTicket = record.meta.ticket;
      }
      const recordKey = record.meta.id ?? `${record.meta.type}@${record.lineNumber}`;
      const isDeleted = record.meta.deleted === true || record.meta.action === 'delete';

      if (isDeleted) {
        sec.activeRecords.delete(recordKey);
      } else {
        const prev = sec.activeRecords.get(recordKey);
        if (prev) {
          sec.activeRecords.set(recordKey, {
            ...record,
            payload: { ...prev.payload, ...record.payload },
          });
        } else {
          sec.activeRecords.set(recordKey, record);
        }
      }
    }

    if (sec.maxTicket > globalMaxTicket) {
      globalMaxTicket = sec.maxTicket;
    }

    // Populate flattened active records (prefer primary page/pcb sections on ID collision)
    const isPrimary = sec.docType === 'SCH_PAGE' || sec.docType === 'PCB' || sec.docType === 'SCH';
    for (const [id, rec] of sec.activeRecords.entries()) {
      if (isPrimary || !globalActiveRecords.has(id)) {
        globalActiveRecords.set(id, rec);
      }
    }
  }

  return {
    state: {
      filePath,
      maxTicket: globalMaxTicket,
      sections,
      activeRecords: globalActiveRecords,
    },
    diagnostics,
  };
}

export function formatV3LogLine(
  meta: V3LogMeta,
  payload: Record<string, unknown>,
  options?: { trailingPipe?: boolean },
): string {
  const trailing = options?.trailingPipe ? '|' : '';
  const isDelete = meta.deleted === true || meta.action === 'delete';
  if (isDelete && Object.keys(payload).length === 0) {
    const cleanMeta: Record<string, unknown> = {
      type: meta.type,
      ticket: meta.ticket,
    };
    if (meta.id) cleanMeta.id = meta.id;
    return `${JSON.stringify(cleanMeta)}|||`;
  }
  return `${JSON.stringify(meta)}||${JSON.stringify(payload)}${trailing}`;
}
