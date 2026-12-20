import fs from 'node:fs';
import path from 'node:path';
import type {
  CircuitIR,
  ComponentEntity,
  DesignRuleEntity,
  FootprintPadDef,
  FootprintPolylineDef,
  NetEntity,
  ParseDiagnostic,
  PcbFootprintDef,
  PcbGeometry,
  PcbOutlineEntity,
  PcbPolygonRegionEntity,
  SchematicGeometry,
  V3LogRecord,
} from '../types.js';
import { parseV3Log } from './v3log.js';

interface DeviceLibraryMeta {
  uuid: string;
  title?: string;
  value?: string;
  footprint?: string;
  lcscPart?: string;
}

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

function parseJsonNameField(raw: unknown): { name?: string; uuid?: string } {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const obj = JSON.parse(raw) as { name?: unknown; uuid?: unknown };
    return { name: asString(obj.name), uuid: asString(obj.uuid) };
  } catch {
    return { name: asString(raw) };
  }
}

function parseJsonArrayId(id: string | undefined): string[] | undefined {
  if (!id || !id.startsWith('[')) return undefined;
  try {
    const arr = JSON.parse(id);
    if (Array.isArray(arr)) {
      return arr.map((x) => String(x));
    }
  } catch {
    // ignore
  }
  return undefined;
}

function isNonBomSymbol(
  compRec: V3LogRecord,
  attrValues: Map<string, string>,
  hasDirectDesignator: boolean,
): boolean {
  if (hasDirectDesignator || attrValues.has('Designator')) {
    return false;
  }
  // Real EasyEDA Pro drawing frames and power flags (+5V / GND) have no Designator attribute
  const attrsField = compRec.payload.attrs;
  if (typeof attrsField === 'object' && attrsField !== null) {
    const devName = (attrsField as Record<string, unknown>).DeviceName;
    if (typeof devName === 'string' && devName.includes('Drawing-Symbol')) {
      return true;
    }
  }
  if (attrValues.has('Title Block') || attrValues.has('Page Size')) {
    return true;
  }
  // Power flags / GND symbols in SCH_PAGE have Name like "+5V"/"GND" and no Designator
  if (compRec.docType === 'SCH_PAGE' && !hasDirectDesignator && !attrValues.has('Designator')) {
    return true;
  }
  return false;
}

function extractPcbRuleNumericSummary(
  ruleKey: string,
  payload: Record<string, unknown>,
  relPath: string,
  rules: Map<string, DesignRuleEntity>,
) {
  const ctx = payload.ruleContext;
  if (typeof ctx !== 'object' || ctx === null) return;
  const ctxObj = ctx as Record<string, unknown>;
  const unit = asString(ctxObj.unit) ?? 'mil';

  // Safe clearance matrix: extract minimum numeric clearance
  if (ruleKey === 'SAFE:copperThickness1oz' && Array.isArray(ctxObj.safeSpacing)) {
    let minVal = Infinity;
    for (const layerEntry of ctxObj.safeSpacing as Array<{ content?: unknown }>) {
      if (!Array.isArray(layerEntry?.content)) continue;
      for (const row of layerEntry.content) {
        if (!Array.isArray(row)) continue;
        for (const cell of row) {
          if (typeof cell === 'number' && cell > 0 && cell < minVal) {
            minVal = cell;
          }
        }
      }
    }
    if (Number.isFinite(minVal)) {
      rules.set('pcb.minClearance', {
        key: 'pcb.minClearance',
        value: Number(minVal.toFixed(4)),
        unit,
        filePath: relPath,
      });
    }
  }

  // Track width rule
  if (ruleKey === 'TRACK:copperThickness1oz') {
    const minWidth = asNumber(ctxObj.min) ?? asNumber(ctxObj.minTrackWidth);
    if (minWidth !== undefined) {
      rules.set('pcb.minTrackWidth', {
        key: 'pcb.minTrackWidth',
        value: Number(minWidth.toFixed(4)),
        unit,
        filePath: relPath,
      });
    }
  }

  // Via size rule
  if (ruleKey === 'RADIUS:viaSize') {
    const minDia = asNumber(ctxObj.minDiameter) ?? asNumber(ctxObj.min);
    if (minDia !== undefined) {
      rules.set('pcb.minViaDiameter', {
        key: 'pcb.minViaDiameter',
        value: Number(minDia.toFixed(4)),
        unit,
        filePath: relPath,
      });
    }
  }
}

function parseEasyEdaPathToPoints(rawPath: unknown): { points: Array<{ x: number; y: number }>; closed: boolean } {
  if (!Array.isArray(rawPath) || rawPath.length < 4) return { points: [], closed: false };

  if (rawPath[0] === 'R' && rawPath.length >= 5) {
    const x = Number(rawPath[1]);
    const y = Number(rawPath[2]);
    const w = Number(rawPath[3]);
    const h = Number(rawPath[4]);
    if ([x, y, w, h].every((n) => Number.isFinite(n))) {
      const yBottom = y - h;
      return {
        closed: true,
        points: [
          { x, y: yBottom },
          { x: x + w, y: yBottom },
          { x: x + w, y },
          { x, y },
        ],
      };
    }
  }

  const points: Array<{ x: number; y: number }> = [];
  let i = 0;
  while (i < rawPath.length) {
    const token = rawPath[i];
    if (typeof token === 'string') {
      // Skip command letters like "L", "ARC", "C" and consume numeric pairs
      if (token === 'ARC' || token === 'CARC') {
        // ARC in EasyEDA Pro: ["ARC", angle, endX, endY]
        const ex = Number(rawPath[i + 2]);
        const ey = Number(rawPath[i + 3]);
        if (Number.isFinite(ex) && Number.isFinite(ey)) {
          points.push({ x: ex, y: ey });
        }
        i += 4;
        continue;
      }
      i += 1;
      continue;
    }
    const x = Number(token);
    const y = Number(rawPath[i + 1]);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      points.push({ x, y });
      i += 2;
    } else {
      i += 1;
    }
  }
  return { points, closed: false };
}

function parseBoardOutline(
  recordId: string,
  payload: Record<string, unknown>,
  filePath: string,
): PcbOutlineEntity | undefined {
  const { points, closed } = parseEasyEdaPathToPoints(payload.path);
  if (points.length < 2) return undefined;

  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);

  return {
    recordId,
    kind: closed ? 'rect' : 'polygon',
    points,
    bbox: { minX, minY, maxX, maxY },
    widthMil: Number((maxX - minX).toFixed(2)),
    heightMil: Number((maxY - minY).toFixed(2)),
    filePath,
  };
}

function parsePolygonRegion(
  recordId: string,
  sectionIndex: number,
  category: PcbPolygonRegionEntity['category'],
  payload: Record<string, unknown>,
  filePath: string,
  subType?: string,
): PcbPolygonRegionEntity | undefined {
  // Some EasyEDA Pro fills/pours nest path as [[...]] (complex polygon)
  const rawPath = payload.path ?? payload.outline ?? payload.border;
  let points: Array<{ x: number; y: number }> = [];
  if (Array.isArray(rawPath) && Array.isArray(rawPath[0])) {
    points = parseEasyEdaPathToPoints(rawPath[0]).points;
  } else {
    points = parseEasyEdaPathToPoints(rawPath).points;
  }

  if (points.length < 2) {
    // Fallback for bounding-box or center/width/height objects
    const x = asNumber(payload.x) ?? asNumber(payload.startX);
    const y = asNumber(payload.y) ?? asNumber(payload.startY);
    const w = asNumber(payload.width);
    const h = asNumber(payload.height);
    if (x !== undefined && y !== undefined && w !== undefined && h !== undefined) {
      points = [
        { x, y },
        { x: x + w, y },
        { x: x + w, y: y + h },
        { x, y: y + h },
      ];
    }
  }
  if (points.length < 2) return undefined;

  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return {
    recordId,
    sectionIndex,
    category,
    subType,
    layerId: asNumber(payload.layerId) ?? 1,
    netName: asString(payload.netName) ?? asString(payload.net),
    points,
    bbox: {
      minX: Math.min(...xs),
      minY: Math.min(...ys),
      maxX: Math.max(...xs),
      maxY: Math.max(...ys),
    },
    filePath,
  };
}

export function parseEprj3Directory(rootDir: string): CircuitIR {
  const absRoot = path.resolve(rootDir);
  const diagnostics: ParseDiagnostic[] = [];
  const components = new Map<string, ComponentEntity>();
  const nets = new Map<string, NetEntity>();
  const rules = new Map<string, DesignRuleEntity>();
  const pcb: PcbGeometry = {
    outlines: new Map(),
    tracks: new Map(),
    vias: new Map(),
    pads: new Map(),
    pours: new Map(),
    keepouts: new Map(),
    cutouts: new Map(),
    silks: new Map(),
    teardrops: new Map(),
    footprints: new Map(),
  };
  const schematic: SchematicGeometry = {
    wires: new Map(),
  };
  const files = new Map<string, ReturnType<typeof parseV3Log>['state']>();
  const deviceLib = new Map<string, DeviceLibraryMeta>();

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
      pcb,
      schematic,
      files,
      diagnostics,
    };
  }

  const allFiles = walkDir(absRoot, absRoot);
  const projectFile = allFiles.find((f) => f.endsWith('.eprj3'));
  const projectName = projectFile
    ? path.basename(projectFile, '.eprj3')
    : path.basename(absRoot);

  // Parse all .esch2 first, then .epcb2 (so PCB physical coords & PAD_NET netlist enrich schematic components)
  const v3Files = [
    ...allFiles.filter((f) => f.endsWith('.esch2')).sort(),
    ...allFiles.filter((f) => f.endsWith('.epcb2')).sort(),
  ];

  // Pass 1: parse V3 logs & index embedded DEVICE library metadata
  for (const relPath of v3Files) {
    const fullPath = path.join(absRoot, relPath);
    const content = fs.readFileSync(fullPath, 'utf8');
    const parsed = parseV3Log(content, relPath);
    files.set(relPath, parsed.state);
    diagnostics.push(...parsed.diagnostics);

    for (const sec of parsed.state.sections) {
      if (sec.docType === 'FOOTPRINT' && sec.docUuid) {
        const metaRec = sec.activeRecords.get('META');
        const pads: FootprintPadDef[] = [];
        const polylines: FootprintPolylineDef[] = [];

        for (const rec of sec.activeRecords.values()) {
          const rType = rec.meta.type.toUpperCase();
          const p = rec.payload;
          if (rType === 'PAD') {
            const cx = asNumber(p.centerX) ?? asNumber(p.x);
            const cy = asNumber(p.centerY) ?? asNumber(p.y);
            const defPad =
              typeof p.defaultPad === 'object' && p.defaultPad !== null
                ? (p.defaultPad as Record<string, unknown>)
                : {};
            const w = asNumber(defPad.width) ?? asNumber(p.width) ?? 30;
            const h = asNumber(defPad.height) ?? asNumber(p.height) ?? 30;
            const hole =
              typeof p.hole === 'object' && p.hole !== null
                ? (p.hole as Record<string, unknown>)
                : undefined;
            if (cx !== undefined && cy !== undefined) {
              const rawShape = (asString(defPad.padType) ?? 'RECT').toUpperCase();
              const shape: FootprintPadDef['shape'] =
                rawShape === 'ELLIPSE' || rawShape === 'ROUND'
                  ? 'ELLIPSE'
                  : rawShape === 'OVAL'
                    ? 'OVAL'
                    : rawShape === 'POLYGON'
                      ? 'POLYGON'
                      : 'RECT';
              pads.push({
                num: asString(p.num) ?? '',
                x: cx,
                y: cy,
                angle: asNumber(p.padAngle) ?? 0,
                layerId: asNumber(p.layerId) ?? 1,
                shape,
                width: w,
                height: h,
                holeWidth: hole ? asNumber(hole.width) : undefined,
                holeHeight: hole ? asNumber(hole.height) : undefined,
              });
            }
          } else if (rType === 'POLY') {
            const layerId = asNumber(p.layerId) ?? 3;
            // Keep TopSilk(3), BottomSilk(4), Document/Assembly(48/49)
            if (layerId === 3 || layerId === 4 || layerId === 48 || layerId === 49) {
              const { points, closed } = parseEasyEdaPathToPoints(p.path);
              if (points.length >= 2) {
                polylines.push({
                  layerId,
                  width: asNumber(p.width) ?? 6,
                  closed,
                  points,
                });
              }
            }
          }
        }

        const fpDef: PcbFootprintDef = {
          uuid: sec.docUuid,
          title: metaRec ? asString(metaRec.payload.title) : undefined,
          pads,
          polylines,
        };
        pcb.footprints.set(sec.docUuid, fpDef);
        continue;
      }

      if (sec.docType !== 'DEVICE' || !sec.docUuid) continue;
      const metaRec = sec.activeRecords.get('META');
      if (!metaRec) continue;
      const p = metaRec.payload;
      const attrs =
        typeof p.attributes === 'object' && p.attributes !== null
          ? (p.attributes as Record<string, unknown>)
          : {};
      const fpParsed = parseJsonNameField(attrs.FootprintName);
      deviceLib.set(sec.docUuid, {
        uuid: sec.docUuid,
        title: asString(p.title),
        value: asString(attrs.Value) ?? asString(attrs.Name) ?? asString(p.title),
        footprint: fpParsed.name ?? asString(attrs.Footprint),
        lcscPart:
          asString(attrs['Supplier Part']) ??
          asString(attrs['LCSC Part']) ??
          asString(attrs['Manufacturer Part']),
      });
    }
  }

  // Pass 2: extract components, nets (including PCB PAD_NET), and rules
  for (const relPath of v3Files) {
    const fileState = files.get(relPath);
    if (!fileState) continue;
    const sheet = inferSheetName(relPath);

    for (const sec of fileState.sections) {
      if (sec.docType !== 'SCH_PAGE' && sec.docType !== 'PCB') {
        continue;
      }

      // Group ATTR records by parentId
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

      const compIdToDesignator = new Map<string, string>();

      // 2a. Components
      for (const record of sec.activeRecords.values()) {
        const recordType = record.meta.type.toUpperCase();
        if (recordType !== 'COMPONENT' && recordType !== 'PART') continue;

        const p = record.payload;
        const recordId = record.meta.id ?? `${recordType}@${record.lineNumber}`;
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

        const directDesignator = asString(p.designator);
        if (isNonBomSymbol(record, attrValues, Boolean(directDesignator))) {
          continue;
        }

        const designator =
          directDesignator ??
          attrValues.get('Designator') ??
          asString(p.name) ??
          recordId;

        compIdToDesignator.set(recordId, designator);

        // Inherit metadata from embedded DEVICE library if present
        const attrsObj =
          typeof p.attrs === 'object' && p.attrs !== null
            ? (p.attrs as Record<string, unknown>)
            : {};
        const devNameParsed = parseJsonNameField(attrsObj.DeviceName);
        const devUuid = attrValues.get('Device') ?? devNameParsed.uuid;
        const devMeta = devUuid ? deviceLib.get(devUuid) : undefined;

        const existing = components.get(designator);
        const value =
          asString(p.value) ??
          attrValues.get('Value') ??
          attrValues.get('Name') ??
          devNameParsed.name ??
          devMeta?.value ??
          existing?.value ??
          '';
        const footprint =
          asString(p.footprint) ??
          devMeta?.footprint ??
          attrValues.get('Footprint') ??
          existing?.footprint;
        const lcscPart =
          asString(p.lcscPart) ??
          asString(p.supplierPart) ??
          attrValues.get('Supplier Part') ??
          attrValues.get('LCSC Part') ??
          devMeta?.lcscPart ??
          existing?.lcscPart;
        const mod = asString(p.module) ?? attrValues.get('Module') ?? existing?.module;

        // If already extracted from SCH_PAGE and now seeing PCB, preserve SCH recordId/attrs for schematic rollback,
        // while attaching PCB placement and enriching missing metadata
        const pcbX = asNumber(p.x);
        const pcbY = asNumber(p.y);
        const pcbPlacement =
          sec.docType === 'PCB' && pcbX !== undefined && pcbY !== undefined
            ? {
                recordId,
                sectionIndex: sec.sectionIndex,
                footprintUuid: attrValues.get('Footprint'),
                x: pcbX,
                y: pcbY,
                angle: asNumber(p.angle) ?? asNumber(p.rotation),
                layerId: asNumber(p.layerId),
                filePath: relPath,
              }
            : existing?.pcb;

        const isSch = sec.docType === 'SCH_PAGE';
        const isPcb = sec.docType === 'PCB';

        if (existing && isPcb && existing.filePath.endsWith('.esch2')) {
          components.set(designator, {
            ...existing,
            inPcb: true,
            value: existing.value || value,
            footprint: existing.footprint ?? footprint,
            lcscPart: existing.lcscPart ?? lcscPart,
            pcb: pcbPlacement,
          });
        } else {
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
            inSchematic: isSch || Boolean(existing?.inSchematic),
            inPcb: isPcb || Boolean(existing?.inPcb),
            x: isSch ? asNumber(p.x) ?? existing?.x : existing?.x,
            y: isSch ? asNumber(p.y) ?? existing?.y : existing?.y,
            rotation: asNumber(p.rotation) ?? asNumber(p.angle) ?? existing?.rotation,
            pcb: pcbPlacement,
            filePath: relPath,
            ticket: record.meta.ticket,
          });
        }
      }

      // 2b. Nets, PAD_NET, and Rules
      const padNetPins = new Map<string, Set<string>>();

      for (const record of sec.activeRecords.values()) {
        const recordType = record.meta.type.toUpperCase();
        const p = record.payload;
        const recordId = record.meta.id ?? `${recordType}@${record.lineNumber}`;

        if (recordType === 'PAD_NET') {
          const idParts = parseJsonArrayId(record.meta.id);
          const padNet = asString(p.padNet);
          if (idParts && idParts.length >= 3 && padNet) {
            const compId = idParts[1]!;
            const padNum = idParts[2]!;
            const des = compIdToDesignator.get(compId) ?? compId;
            const set = padNetPins.get(padNet) ?? new Set<string>();
            set.add(`${des}.${padNum}`);
            padNetPins.set(padNet, set);
          }
        } else if (recordType === 'NET' || recordType === 'NETLABEL') {
          const idParts = parseJsonArrayId(record.meta.id);
          const netNameFromArray = idParts && idParts[0] === 'NET' ? asString(idParts[1]) : undefined;
          const name = asString(p.name) ?? asString(p.net) ?? asString(p.text) ?? netNameFromArray;
          if (!name) continue; // Ignore empty placeholder net `["NET",""]`

          const pins = Array.isArray(p.pins)
            ? p.pins.filter((item): item is string => typeof item === 'string').sort()
            : [];
          const prev = nets.get(name);
          const mergedPins = prev ? [...new Set([...prev.pins, ...pins])].sort() : pins;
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
        } else if (sec.docType === 'SCH_PAGE' && recordType === 'LINE') {
          const x1 = asNumber(p.startX) ?? asNumber(p.x1);
          const y1 = asNumber(p.startY) ?? asNumber(p.y1);
          const x2 = asNumber(p.endX) ?? asNumber(p.x2);
          const y2 = asNumber(p.endY) ?? asNumber(p.y2);
          if (x1 !== undefined && y1 !== undefined && x2 !== undefined && y2 !== undefined) {
            schematic.wires.set(recordId, {
              recordId,
              x1,
              y1,
              x2,
              y2,
              lineGroup: asString(p.lineGroup),
              filePath: relPath,
            });
          }
        } else if (sec.docType === 'PCB' && recordType === 'POLY') {
          const polyType = (asString(p.polyType) ?? '').toUpperCase();
          const layerId = asNumber(p.layerId) ?? 1;
          if (polyType === 'BOARD_OUTLINE' || layerId === 11) {
            const outline = parseBoardOutline(recordId, p, relPath);
            if (outline) pcb.outlines.set(recordId, outline);
          } else if (polyType.includes('SLOT') || polyType.includes('CUTOUT') || layerId === 13) {
            const cut = parsePolygonRegion(recordId, sec.sectionIndex, 'cutout', p, relPath, polyType || 'POLY_CUTOUT');
            if (cut) pcb.cutouts.set(recordId, cut);
          } else if (polyType.includes('PROHIBIT') || polyType.includes('KEEPOUT')) {
            const ko = parsePolygonRegion(recordId, sec.sectionIndex, 'keepout', p, relPath, polyType);
            if (ko) pcb.keepouts.set(recordId, ko);
          } else if (layerId === 3 || layerId === 4 || layerId === 48 || layerId === 49) {
            const { points } = parseEasyEdaPathToPoints(p.path);
            if (points.length >= 2) {
              pcb.silks.set(recordId, {
                recordId,
                kind: 'poly',
                layerId,
                width: asNumber(p.width) ?? 6,
                points,
                filePath: relPath,
              });
            }
          }
        } else if (sec.docType === 'PCB' && (recordType === 'LINE' || recordType === 'TRACK' || recordType === 'ARC')) {
          const x1 = asNumber(p.startX) ?? asNumber(p.x1);
          const y1 = asNumber(p.startY) ?? asNumber(p.y1);
          const x2 = asNumber(p.endX) ?? asNumber(p.x2);
          const y2 = asNumber(p.endY) ?? asNumber(p.y2);
          if (x1 !== undefined && y1 !== undefined && x2 !== undefined && y2 !== undefined) {
            pcb.tracks.set(recordId, {
              recordId,
              sectionIndex: sec.sectionIndex,
              isArc: recordType === 'ARC',
              arcAngle: asNumber(p.arcAngle) ?? asNumber(p.angle),
              x1,
              y1,
              x2,
              y2,
              width: asNumber(p.width) ?? asNumber(p.strokeWidth) ?? 10,
              layerId: asNumber(p.layerId) ?? 1,
              netName: asString(p.netName) ?? asString(p.net),
              filePath: relPath,
            });
          }
        } else if (sec.docType === 'PCB' && recordType === 'VIA') {
          const vx = asNumber(p.x) ?? asNumber(p.centerX);
          const vy = asNumber(p.y) ?? asNumber(p.centerY);
          if (vx !== undefined && vy !== undefined) {
            pcb.vias.set(recordId, {
              recordId,
              sectionIndex: sec.sectionIndex,
              x: vx,
              y: vy,
              diameter: asNumber(p.diameter) ?? asNumber(p.outerDiameter) ?? asNumber(p.size) ?? 24,
              holeDiameter: asNumber(p.holeDiameter) ?? asNumber(p.innerDiameter) ?? asNumber(p.holeSize),
              viaType: asString(p.viaType),
              netName: asString(p.netName) ?? asString(p.net),
              filePath: relPath,
            });
          }
        } else if (sec.docType === 'PCB' && recordType === 'PAD') {
          const cx = asNumber(p.centerX) ?? asNumber(p.x);
          const cy = asNumber(p.centerY) ?? asNumber(p.y);
          if (cx !== undefined && cy !== undefined) {
            const defPad =
              typeof p.defaultPad === 'object' && p.defaultPad !== null
                ? (p.defaultPad as Record<string, unknown>)
                : {};
            const hole =
              typeof p.hole === 'object' && p.hole !== null
                ? (p.hole as Record<string, unknown>)
                : undefined;
            const rawShape = (asString(defPad.padType) ?? asString(p.shape) ?? 'ELLIPSE').toUpperCase();
            pcb.pads.set(recordId, {
              recordId,
              sectionIndex: sec.sectionIndex,
              num: asString(p.num) ?? '',
              x: cx,
              y: cy,
              angle: asNumber(p.padAngle) ?? asNumber(p.angle) ?? 0,
              layerId: asNumber(p.layerId) ?? 12,
              shape:
                rawShape === 'RECT'
                  ? 'RECT'
                  : rawShape === 'OVAL'
                    ? 'OVAL'
                    : rawShape === 'POLYGON'
                      ? 'POLYGON'
                      : 'ELLIPSE',
              width: asNumber(defPad.width) ?? asNumber(p.width) ?? 40,
              height: asNumber(defPad.height) ?? asNumber(p.height) ?? 40,
              holeWidth: hole ? asNumber(hole.width) : asNumber(p.holeWidth),
              holeHeight: hole ? asNumber(hole.height) : asNumber(p.holeHeight),
              holeType: hole ? asString(hole.holeType) : asString(p.holeType),
              netName: asString(p.netName) ?? asString(p.net),
              filePath: relPath,
            });
          }
        } else if (sec.docType === 'PCB' && (recordType === 'POUR' || recordType === 'FILL')) {
          const pour = parsePolygonRegion(
            recordId,
            sec.sectionIndex,
            'pour',
            p,
            relPath,
            asString(p.pourType) ?? asString(p.fillStyle) ?? recordType,
          );
          if (pour) pcb.pours.set(recordId, pour);
        } else if (sec.docType === 'PCB' && (recordType === 'REGION' || recordType === 'PROHIBIT' || recordType === 'KEEPOUT')) {
          const regType = (asString(p.regionType) ?? asString(p.prohibitType) ?? recordType).toUpperCase();
          if (regType.includes('SLOT') || regType.includes('CUTOUT')) {
            const cut = parsePolygonRegion(recordId, sec.sectionIndex, 'cutout', p, relPath, regType);
            if (cut) pcb.cutouts.set(recordId, cut);
          } else {
            const ko = parsePolygonRegion(recordId, sec.sectionIndex, 'keepout', p, relPath, regType);
            if (ko) pcb.keepouts.set(recordId, ko);
          }
        } else if (sec.docType === 'PCB' && (recordType === 'STRING' || recordType === 'TEXT')) {
          const text = asString(p.text) ?? asString(p.value) ?? asString(p.content);
          if (text) {
            pcb.silks.set(recordId, {
              recordId,
              kind: 'text',
              layerId: asNumber(p.layerId) ?? 3,
              text,
              x: asNumber(p.x) ?? asNumber(p.startX),
              y: asNumber(p.y) ?? asNumber(p.startY),
              fontSize: asNumber(p.fontSize) ?? 45,
              angle: asNumber(p.angle) ?? asNumber(p.rotation) ?? 0,
              filePath: relPath,
            });
          }
        } else if (sec.docType === 'PCB' && recordType === 'TEARDROP') {
          pcb.teardrops.set(recordId, {
            recordId,
            sectionIndex: sec.sectionIndex,
            layerId: asNumber(p.layerId) ?? 1,
            netName: asString(p.netName) ?? asString(p.net),
            filePath: relPath,
          });
        } else if (recordType === 'RULE') {
          const idParts = parseJsonArrayId(record.meta.id);
          if (idParts && idParts[0] === 'RULE' && idParts.length >= 3) {
            const ruleKey = `${idParts[1]}:${idParts[2]}`;
            extractPcbRuleNumericSummary(ruleKey, p, relPath, rules);
          } else {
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

      // Merge PCB PAD_NET connections into net entities
      for (const [netName, pinSet] of padNetPins.entries()) {
        const existing = nets.get(netName);
        const mergedPins = existing
          ? [...new Set([...existing.pins, ...pinSet])].sort()
          : [...pinSet].sort();
        nets.set(netName, {
          recordId: existing?.recordId ?? `["NET",${JSON.stringify(netName)}]`,
          sectionIndex: existing?.sectionIndex ?? sec.sectionIndex,
          name: netName,
          pins: mergedPins,
          module: existing?.module,
          sheet: existing?.sheet ?? sheet,
          filePath: existing?.filePath ?? relPath,
          ticket: existing?.ticket ?? sec.maxTicket,
        });
      }
    }
  }

  // 3. Parse .ecfg design rule files (supports both plain JSON and EasyEDA Pro V3 log format)
  const cfgFiles = allFiles.filter((f) => f.endsWith('.ecfg'));
  for (const relPath of cfgFiles) {
    const fullPath = path.join(absRoot, relPath);
    const raw = fs.readFileSync(fullPath, 'utf8').trim();
    if (!raw) continue;

    if (raw.startsWith('{') && raw.includes('||')) {
      const parsed = parseV3Log(raw, relPath);
      files.set(relPath, parsed.state);
      diagnostics.push(...parsed.diagnostics);
      for (const rec of parsed.state.activeRecords.values()) {
        if (rec.meta.type.toUpperCase() === 'RULE') {
          const key = asString(rec.payload.key) ?? rec.meta.id ?? '';
          const val = rec.payload.value;
          if (
            key &&
            (typeof val === 'number' || typeof val === 'string' || typeof val === 'boolean')
          ) {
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
    pcb,
    schematic,
    files,
    diagnostics,
  };
}
