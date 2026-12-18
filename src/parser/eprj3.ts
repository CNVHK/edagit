import fs from 'node:fs';
import path from 'node:path';
import type {
  CircuitIR,
  ComponentEntity,
  DesignRuleEntity,
  NetEntity,
  ParseDiagnostic,
  V3LogRecord,
} from '../types.js';
import { parseV3Log } from './v3log.js';

function walkDir(dir: string, baseDir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.edagit') {
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkDir(fullPath, baseDir, out);
    } else {
      out.push(path.relative(baseDir, fullPath).replace(/\\/g, '/'));
    }
  }
  return out;
}

function asString(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function asNumber(val: unknown): number | undefined {
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

function inferSheetName(relPath: string): string {
  return path.basename(relPath, path.extname(relPath));
}

function isDrawingFrameComponent(
  compRec: V3LogRecord,
  attrMap: Map<string, string>,
): boolean {
  const attrsField = compRec.payload.attrs;
  if (typeof attrsField === 'object' && attrsField !== null) {
    const devName = (attrsField as Record<string, unknown>).DeviceName;
    if (typeof devName === 'string' && devName.includes('Drawing-Symbol')) {
      return true;
    }
  }
  if (attrMap.has('Title Block') || attrMap.has('Page Size')) {
    return !attrMap.has('Designator');
  }
  return false;
}

export function parseEprj3Directory(rootDir: string): CircuitIR {
  const absRoot = path.resolve(rootDir);
  const diagnostics: ParseDiagnostic[] = [];
  const components = new Map<string, ComponentEntity>();
  const nets = new Map<string, NetEntity>();
  const rules = new Map<string, DesignRuleEntity>();
  const files = new Map<string, ReturnType<typeof parseV3Log>['state']>();

  if (!fs.existsSync(absRoot)) {
    diagnostics.push({
      severity: 'error',
      code: 'PROJECT_DIR_NOT_FOUND',
      filePath: absRoot,
      message: `Project directory does not exist: ${absRoot}`,
    });
    return {
      rootDir: absRoot,
      projectName: path.basename(absRoot),
      components,
      nets,
      rules,
      files,
      diagnostics,
    };
  }

  const allFiles = walkDir(absRoot, absRoot);
  const projectFile = allFiles.find((f) => f.endsWith('.eprj3'));
  const projectName = projectFile
    ? path.basename(projectFile, '.eprj3')
    : path.basename(absRoot);

  // 1. Parse .esch2 and .epcb2 V3 multi-document log files
  const v3Files = allFiles.filter((f) => f.endsWith('.esch2') || f.endsWith('.epcb2'));
  for (const relPath of v3Files) {
    const fullPath = path.join(absRoot, relPath);
    const content = fs.readFileSync(fullPath, 'utf8');
    const parsed = parseV3Log(content, relPath);
    files.set(relPath, parsed.state);
    diagnostics.push(...parsed.diagnostics);

    const sheet = inferSheetName(relPath);

    for (const sec of parsed.state.sections) {
      // Only extract circuit entities from SCH_PAGE and PCB sections (ignore embedded SYMBOL/DEVICE/BLOB libraries)
      if (sec.docType !== 'SCH_PAGE' && sec.docType !== 'PCB') {
        continue;
      }

      // Group ATTR records by parentId for EasyEDA Pro's native COMPONENT + ATTR model
      const attrsByParent = new Map<string, V3LogRecord[]>();
      for (const rec of sec.activeRecords.values()) {
        if (rec.meta.type.toUpperCase() === 'ATTR') {
          const parentId = asString(rec.payload.parentId);
          if (parentId) {
            const list = attrsByParent.get(parentId) ?? [];
            list.push(rec);
            attrsByParent.set(parentId, list);
          }
        }
      }

      for (const record of sec.activeRecords.values()) {
        const recordType = record.meta.type.toUpperCase();
        const p = record.payload;
        const recordId = record.meta.id ?? `${recordType}@${record.lineNumber}`;

        if (recordType === 'COMPONENT' || recordType === 'PART') {
          const childAttrs = attrsByParent.get(recordId) ?? [];
          const attrValues = new Map<string, string>();
          const attrRecordIds: string[] = [];

          for (const a of childAttrs) {
            if (a.meta.id) attrRecordIds.push(a.meta.id);
            const k = asString(a.payload.key);
            const v = asString(a.payload.value);
            if (k && v !== undefined) {
              attrValues.set(k, v);
            }
          }

          if (isDrawingFrameComponent(record, attrValues)) {
            continue;
          }

          const designator =
            asString(p.designator) ??
            attrValues.get('Designator') ??
            asString(p.name) ??
            recordId;

          const existing = components.get(designator);
          const value =
            asString(p.value) ??
            attrValues.get('Value') ??
            attrValues.get('Name') ??
            existing?.value ??
            '';
          const footprint =
            asString(p.footprint) ??
            attrValues.get('Footprint') ??
            existing?.footprint;
          const lcscPart =
            asString(p.lcscPart) ??
            asString(p.supplierPart) ??
            attrValues.get('Supplier Part') ??
            attrValues.get('LCSC Part') ??
            attrValues.get('LCSC Part Name') ??
            existing?.lcscPart;
          const mod = asString(p.module) ?? attrValues.get('Module') ?? existing?.module;

          components.set(designator, {
            recordId,
            attrRecordIds,
            sectionIndex: sec.sectionIndex,
            designator,
            value,
            footprint,
            lcscPart,
            module: mod,
            sheet: asString(p.sheet) ?? existing?.sheet ?? sheet,
            x: asNumber(p.x) ?? existing?.x,
            y: asNumber(p.y) ?? existing?.y,
            rotation: asNumber(p.rotation) ?? existing?.rotation,
            filePath: relPath,
            ticket: record.meta.ticket,
          });
        } else if (recordType === 'NET' || recordType === 'NETLABEL') {
          const name = asString(p.name) ?? asString(p.net) ?? asString(p.text) ?? recordId;
          const pins = Array.isArray(p.pins)
            ? p.pins.filter((item): item is string => typeof item === 'string').sort()
            : [];
          const prev = nets.get(name);
          const mergedPins = prev
            ? [...new Set([...prev.pins, ...pins])].sort()
            : pins;
          nets.set(name, {
            recordId,
            sectionIndex: sec.sectionIndex,
            name,
            pins: mergedPins,
            module: asString(p.module) ?? prev?.module,
            sheet: asString(p.sheet) ?? prev?.sheet ?? sheet,
            filePath: relPath,
            ticket: record.meta.ticket,
          });
        } else if (recordType === 'RULE') {
          const key = asString(p.key) ?? recordId;
          const val = p.value;
          if (typeof val === 'number' || typeof val === 'string' || typeof val === 'boolean') {
            rules.set(key, {
              key,
              value: val,
              unit: asString(p.unit),
              filePath: relPath,
            });
          }
        }
      }
    }
  }

  // 2. Parse .ecfg design rule files (supports both plain JSON and EasyEDA Pro V3 log format)
  const cfgFiles = allFiles.filter((f) => f.endsWith('.ecfg'));
  for (const relPath of cfgFiles) {
    const fullPath = path.join(absRoot, relPath);
    const raw = fs.readFileSync(fullPath, 'utf8').trim();
    if (!raw) continue;

    if (raw.startsWith('{') && raw.includes('||')) {
      // EasyEDA Pro native V3 log .ecfg format
      const parsed = parseV3Log(raw, relPath);
      files.set(relPath, parsed.state);
      diagnostics.push(...parsed.diagnostics);
      for (const rec of parsed.state.activeRecords.values()) {
        if (rec.meta.type.toUpperCase() === 'RULE') {
          const key = asString(rec.payload.key) ?? rec.meta.id ?? '';
          const val = rec.payload.value;
          if (key && (typeof val === 'number' || typeof val === 'string' || typeof val === 'boolean')) {
            rules.set(key, { key, value: val, unit: asString(rec.payload.unit), filePath: relPath });
          }
        }
      }
      continue;
    }

    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const ruleObj =
        typeof parsed.rules === 'object' && parsed.rules !== null
          ? (parsed.rules as Record<string, unknown>)
          : parsed;
      for (const [key, val] of Object.entries(ruleObj)) {
        if (typeof val === 'number' || typeof val === 'string' || typeof val === 'boolean') {
          rules.set(key, { key, value: val, filePath: relPath });
        } else if (typeof val === 'object' && val !== null && 'value' in val) {
          const obj = val as { value?: unknown; unit?: unknown };
          if (
            typeof obj.value === 'number' ||
            typeof obj.value === 'string' ||
            typeof obj.value === 'boolean'
          ) {
            rules.set(key, {
              key,
              value: obj.value,
              unit: asString(obj.unit),
              filePath: relPath,
            });
          }
        }
      }
    } catch {
      diagnostics.push({
        severity: 'error',
        code: 'ECFG_INVALID_JSON',
        filePath: relPath,
        message: `Design rule config file is not valid JSON or V3 log: ${relPath}`,
      });
    }
  }

  return {
    rootDir: absRoot,
    projectName,
    components,
    nets,
    rules,
    files,
    diagnostics,
  };
}
