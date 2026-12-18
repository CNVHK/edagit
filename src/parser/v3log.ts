import { z } from 'zod';
import type { FileLogState, ParseDiagnostic, V3LogMeta, V3LogRecord } from '../types.js';

const V3MetaSchema = z.object({
  type: z.string().min(1),
  id: z.string().min(1),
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
 * Parse an EasyEDA Pro V3 Append-Only Log file (.esch2 / .epcb2).
 * Format per line: `{"type":"...","id":"...","ticket":1} || {"key":"value"}`
 * Malformed lines are recorded into diagnostics without crashing.
 */
export function parseV3Log(content: string, filePath: string): ParseV3LogResult {
  const diagnostics: ParseDiagnostic[] = [];
  const parsedRecords: V3LogRecord[] = [];

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i]?.trim() ?? '';
    const lineNumber = i + 1;
    if (!rawLine || rawLine.startsWith('#') || rawLine.startsWith('//')) {
      continue;
    }

    const sepIdx = rawLine.indexOf('||');
    if (sepIdx === -1) {
      diagnostics.push({
        severity: 'error',
        code: 'V3_MISSING_DELIMITER',
        filePath,
        lineNumber,
        message: `Line ${lineNumber} is missing '||' V3 log delimiter.`,
      });
      continue;
    }

    const metaStr = rawLine.slice(0, sepIdx).trim();
    const payloadStr = rawLine.slice(sepIdx + 2).trim();

    let rawMeta: unknown;
    let rawPayload: unknown;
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
      continue;
    }

    try {
      rawPayload = payloadStr ? JSON.parse(payloadStr) : {};
    } catch {
      diagnostics.push({
        severity: 'error',
        code: 'V3_INVALID_PAYLOAD_JSON',
        filePath,
        lineNumber,
        message: `Line ${lineNumber} has invalid payload JSON.`,
      });
      continue;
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
      continue;
    }

    parsedRecords.push({
      meta: metaResult.data,
      payload: rawPayload as Record<string, unknown>,
      filePath,
      lineNumber,
    });
  }

  // Replay in ascending ticket order (stable by line number)
  parsedRecords.sort((a, b) => a.meta.ticket - b.meta.ticket || a.lineNumber - b.lineNumber);

  const activeRecords = new Map<string, V3LogRecord>();
  let maxTicket = 0;

  for (const record of parsedRecords) {
    if (record.meta.ticket > maxTicket) {
      maxTicket = record.meta.ticket;
    }
    const isDeleted = record.meta.deleted === true || record.meta.action === 'delete';
    if (isDeleted) {
      activeRecords.delete(record.meta.id);
    } else {
      const prev = activeRecords.get(record.meta.id);
      if (prev) {
        activeRecords.set(record.meta.id, {
          ...record,
          payload: { ...prev.payload, ...record.payload },
        });
      } else {
        activeRecords.set(record.meta.id, record);
      }
    }
  }

  return {
    state: {
      filePath,
      maxTicket,
      activeRecords,
    },
    diagnostics,
  };
}

export function formatV3LogLine(meta: V3LogMeta, payload: Record<string, unknown>): string {
  return `${JSON.stringify(meta)} || ${JSON.stringify(payload)}`;
}
