import fs from 'node:fs';
import path from 'node:path';
import type {
  CircuitIR,
  ComponentEntity,
  DesignRuleEntity,
  NetEntity,
  ParseDiagnostic,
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

  // 1. Parse .esch2 and .epcb2 V3 log files
  const v3Files = allFiles.filter((f) => f.endsWith('.esch2') || f.endsWith('.epcb2'));
  for (const relPath of v3Files) {
    const fullPath = path.join(absRoot, relPath);
    const content = fs.readFileSync(fullPath, 'utf8');
    const parsed = parseV3Log(content, relPath);
    files.set(relPath, parsed.state);
    diagnostics.push(...parsed.diagnostics);

    const sheet = inferSheetName(relPath);
    for (const record of parsed.state.activeRecords.values()) {
      const recordType = record.meta.type.toUpperCase();
      const p = record.payload;

      if (recordType === 'COMPONENT' || recordType === 'PART') {
        const designator = asString(p.designator) ?? asString(p.name) ?? record.meta.id;
        const existing = components.get(designator);
        const merged: ComponentEntity = {
          recordId: record.meta.id,
          designator,
          value: asString(p.value) ?? existing?.value ?? '',
          footprint: asString(p.footprint) ?? existing?.footprint,
          lcscPart: asString(p.lcscPart) ?? asString(p.supplierPart) ?? existing?.lcscPart,
          module: asString(p.module) ?? existing?.module,
          sheet: asString(p.sheet) ?? existing?.sheet ?? sheet,
          x: asNumber(p.x) ?? existing?.x,
          y: asNumber(p.y) ?? existing?.y,
          rotation: asNumber(p.rotation) ?? existing?.rotation,
          filePath: relPath,
          ticket: record.meta.ticket,
        };
        components.set(designator, merged);
      } else if (recordType === 'NET') {
        const name = asString(p.name) ?? record.meta.id;
        const pins = Array.isArray(p.pins)
          ? p.pins.filter((item): item is string => typeof item === 'string').sort()
          : [];
        nets.set(name, {
          recordId: record.meta.id,
          name,
          pins,
          module: asString(p.module),
          sheet: asString(p.sheet) ?? sheet,
          filePath: relPath,
          ticket: record.meta.ticket,
        });
      } else if (recordType === 'RULE') {
        const key = asString(p.key) ?? record.meta.id;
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

  // 2. Parse .ecfg design rule files (JSON)
  const cfgFiles = allFiles.filter((f) => f.endsWith('.ecfg'));
  for (const relPath of cfgFiles) {
    const fullPath = path.join(absRoot, relPath);
    const raw = fs.readFileSync(fullPath, 'utf8');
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
        message: `Design rule config file is not valid JSON: ${relPath}`,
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
