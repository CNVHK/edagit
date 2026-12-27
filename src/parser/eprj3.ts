import fs from 'node:fs';
import path from 'node:path';
import type {
  CircuitIR,
  ComponentEntity,
  DesignRuleEntity,
  FootprintPadDef,
  FootprintPolylineDef,
  NetEntity,
  PanelFileSummary,
  ParseDiagnostic,
  PcbFootprintDef,
  PcbGeometry,
  PcbLayerEntity,
  PcbOutlineEntity,
  PcbPolygonRegionEntity,
  PcbStackupLayerEntity,
  SchematicGeometry,
  SchWireSegmentEntity,
  V3LogRecord,
} from '../types.js';
import { parseV3Log } from './v3log.js';

interface DeviceLibraryMeta {
  uuid: string;
  symbol?: string;
  footprintUuid?: string;
  title?: string;
  value?: string;
  footprint?: string;
  lcscPart?: string;
}

interface SymbolPinDef {
  num: string;
  partId?: string;
  axis: number;
  x: number;
  y: number;
}

interface SchPageConnectivity {
  relPath: string;
  sheet: string;
  sectionIndex: number;
  maxTicket: number;
  pins: Array<{ pinId: string; x: number; y: number }>;
  flags: Array<{ netName: string; x: number; y: number }>;
  wires: SchWireSegmentEntity[];
}

function pointToSegmentDist(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function transformSchPin(
  pin: SymbolPinDef,
  cx: number,
  cy: number,
  rotDeg: number,
  mirror: boolean,
  pageAxis: number,
): { x: number; y: number } {
  const lx = mirror ? -pin.x : pin.x;
  const ly = pin.y * pin.axis;
  const rad = (-rotDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: cx + lx * cos - ly * sin,
    y: cy + (lx * sin + ly * cos) * pageAxis,
  };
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

function asBoolean(val: unknown): boolean | undefined {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const low = val.trim().toLowerCase();
    if (low === 'true' || low === 'yes' || low === '1') return true;
    if (low === 'false' || low === 'no' || low === '0') return false;
  }
  return undefined;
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

function firstContentEntry(obj: unknown): Record<string, unknown> | undefined {
  if (typeof obj !== 'object' || obj === null) return undefined;
  const content = (obj as Record<string, unknown>).content;
  if (Array.isArray(content) && content.length > 0 && typeof content[0] === 'object' && content[0] !== null) {
    return content[0] as Record<string, unknown>;
  }
  return undefined;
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

  const setNumRule = (key: string, value: number | undefined, ruleUnit = unit) => {
    if (value !== undefined && Number.isFinite(value)) {
      rules.set(key, {
        key,
        value: Number(value.toFixed(4)),
        unit: ruleUnit,
        filePath: relPath,
      });
    }
  };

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
      setNumRule('pcb.minClearance', minVal);
    }
  }

  // Track width rule (EasyEDA Pro 4.x nests under track.content[0].stroMin)
  if (ruleKey === 'TRACK:copperThickness1oz') {
    const first = firstContentEntry(ctxObj.track);
    const minWidth =
      (first ? asNumber(first.stroMin) : undefined) ??
      asNumber(ctxObj.min) ??
      asNumber(ctxObj.minTrackWidth);
    setNumRule('pcb.minTrackWidth', minWidth);
  }

  // Via size rule (EasyEDA Pro 4.x uses minRadius / minInner)
  if (ruleKey === 'RADIUS:viaSize') {
    const minDia = asNumber(ctxObj.minRadius) ?? asNumber(ctxObj.minDiameter) ?? asNumber(ctxObj.min);
    setNumRule('pcb.minViaDiameter', minDia);
    setNumRule('pcb.minViaDrill', asNumber(ctxObj.minInner));
  }

  // Differential pair rule
  if (ruleKey === 'DIFFER_ENTAIL:differentialPair') {
    const widthEntry = firstContentEntry(ctxObj.stroWidth);
    const spacingEntry = firstContentEntry(ctxObj.spacing);
    if (widthEntry) setNumRule('pcb.diffPairMinWidth', asNumber(widthEntry.stroMin));
    if (spacingEntry) setNumRule('pcb.diffPairMinSpacing', asNumber(spacingEntry.spacMin));
    setNumRule(
      'pcb.diffPairLengthTolerance',
      asNumber(ctxObj.differPairLenTolerMax),
      asString(ctxObj.toleranceUnit) ?? unit,
    );
  }

  // Other clearances (hole/device clearance)
  if (ruleKey === 'OTHER:otherClearance') {
    setNumRule('pcb.holeClearance', asNumber(ctxObj.holeClearance));
    setNumRule('pcb.deviceClearance', asNumber(ctxObj.deviceClearance));
  }

  // Creepage distance
  if (ruleKey === 'CREEPAGE:creepage') {
    setNumRule('pcb.creepageDistance', asNumber(ctxObj.creepageDistance));
  }

  // Net length tolerance
  if (ruleKey === 'NET_LENGTH_TOLERANCE:netLengthTolerance') {
    setNumRule('pcb.netLengthTolerance', asNumber(ctxObj.netLengthTolerance));
  }

  // Blind/buried via rule count
  if (ruleKey === 'BLIND:blindVia') {
    const blinds = ctxObj.blinds as { content?: unknown } | undefined;
    if (Array.isArray(blinds?.content)) {
      setNumRule('pcb.blindViaCount', blinds.content.length, 'count');
    }
  }

  // Inner plane thermal relief spoke width & clearance
  if (ruleKey === 'PLANE:innerPlane') {
    const padEntry = firstContentEntry(ctxObj.mulPad);
    if (padEntry) {
      setNumRule('pcb.planeThermalSpokeWidth', asNumber(padEntry.spoWidth));
      setNumRule('pcb.planeThermalClearance', asNumber(padEntry.spoSpac));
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

export function parseEprj3Directory(rootDir: string, options?: { boardFile?: string }): CircuitIR {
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
    layers: new Map(),
    stackup: new Map(),
    boards: [],
  };
  const schematic: SchematicGeometry = {
    wires: new Map(),
  };
  const panel = {
    files: new Map<string, PanelFileSummary>(),
  };
  const files = new Map<string, ReturnType<typeof parseV3Log>['state']>();
  const deviceLib = new Map<string, DeviceLibraryMeta>();
  const symbolLib = new Map<string, SymbolPinDef[]>();
  const schPages: SchPageConnectivity[] = [];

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
      panel,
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
  const boardFile = options?.boardFile;
  const pcbFiles = allFiles.filter(f => f.endsWith('.epcb2') && (!boardFile || f === boardFile)).sort();
  pcb.boards.push(...pcbFiles);
  // Select the board before materializing maps. Different layouts commonly reuse record IDs.
  let schFolders: Set<string> | undefined;
  if (boardFile && allFiles.filter(f => f.endsWith('.epcb2')).length > 1) {
    schFolders = new Set();
  }
  if (boardFile && projectFile && schFolders) {
    try {
      const { profile } = JSON.parse(fs.readFileSync(path.join(absRoot, projectFile), 'utf8'));
      const layouts = Object.values<Record<string, unknown>>(profile?.pcbs ?? {});
      const layout = layouts.find(p => p.title === path.basename(boardFile, '.epcb2'));
      if (layout) {
        schFolders = new Set(Object.values<Record<string, unknown>>(profile.schematics ?? {})
          .filter(s => layout.board && s.board === layout.board).map(s => String(s.name)));
      }
    } catch {
      // Without an explicit link, keep this layout PCB-only to avoid cross-board writes.
    }
  }
  const v3Files = [
    ...allFiles.filter(f => f.endsWith('.esch2') && (!schFolders || schFolders.has(f.split('/')[1]!))).sort(),
    ...pcbFiles,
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

      if (sec.docType === 'SYMBOL' && sec.docUuid) {
        const pinNumByParent = new Map<string, string>();
        for (const rec of sec.activeRecords.values()) {
          if (rec.meta.type.toUpperCase() === 'ATTR' && asString(rec.payload.key) === 'Pin Number') {
            const parentId = asString(rec.payload.parentId);
            const val = asString(rec.payload.value);
            if (parentId && val) {
              pinNumByParent.set(parentId, val);
            }
          }
        }
        const canvas = [...sec.activeRecords.values()].find(r => r.meta.type === 'CANVAS')?.payload;
        const pins: SymbolPinDef[] = [];
        for (const rec of sec.activeRecords.values()) {
          if (rec.meta.type.toUpperCase() !== 'PIN') continue;
          const x = asNumber(rec.payload.x);
          const y = asNumber(rec.payload.y);
          if (x === undefined || y === undefined) continue;
          const num =
            (rec.meta.id ? pinNumByParent.get(rec.meta.id) : undefined) ??
            asString(rec.payload.num) ??
            rec.meta.id ??
            '';
          if (num) pins.push({ num, partId: asString(rec.payload.partId),
            x: x - (asNumber(canvas?.originX) ?? 0), y: y - (asNumber(canvas?.originY) ?? 0),
            axis: (canvas?.yAxisDirection ?? rec.payload.yAxisDirection) === 'up' ? -1 : 1,
          });
        }
        if (pins.length > 0) {
          symbolLib.set(sec.docUuid, pins);
        }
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
        symbol: asString(attrs.Symbol),
        footprintUuid: asString(attrs.Footprint),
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

      const pageAxis = sec.docType === 'SCH_PAGE' && [...sec.activeRecords.values()].some(
        rec => rec.payload.yAxisDirection === 'up') ? -1 : 1;
      const compIdToDesignator = new Map<string, string>();
      const schPageConn: SchPageConnectivity | undefined =
        sec.docType === 'SCH_PAGE'
          ? {
              relPath,
              sheet,
              sectionIndex: sec.sectionIndex,
              maxTicket: sec.maxTicket,
              pins: [],
              flags: [],
              wires: [],
            }
          : undefined;
      const wireGroupNetName = new Map<string, string>();
      if (schPageConn) {
        for (const rec of sec.activeRecords.values()) {
          if (rec.meta.type.toUpperCase() === 'ATTR' && asString(rec.payload.key) === 'NET') {
            const parentId = asString(rec.payload.parentId);
            const val = asString(rec.payload.value);
            if (parentId && val) {
              wireGroupNetName.set(parentId, val);
            }
          }
        }
      }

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

        // Filter out empty ghost COMPONENT records left behind after deletion in EasyEDA Pro
        if (
          asNumber(p.x) === undefined &&
          asNumber(p.y) === undefined &&
          !asString(p.partId) &&
          !directDesignator &&
          !attrValues.has('Designator')
        ) {
          continue;
        }

        const deviceName = parseJsonNameField((p.attrs as Record<string,unknown> | undefined)?.DeviceName);
        const deviceId = attrValues.get('Device') || deviceName.uuid;
        const symUuid = attrValues.get('Symbol') || (deviceId && deviceLib.get(deviceId)?.symbol);
        const symPins = schPageConn && symUuid ? symbolLib.get(symUuid)?.filter(pin =>
          !pin.partId || !p.partId || pin.partId === p.partId) : undefined;
        if (isNonBomSymbol(record, attrValues, Boolean(directDesignator))) {
          if (schPageConn) {
            const flagName =
              attrValues.get('Global Net Name') ?? attrValues.get('Name') ?? asString(p.name);
            const cx = asNumber(p.x);
            const cy = asNumber(p.y);
            if (symPins && symPins.length > 0 && flagName && cx !== undefined && cy !== undefined) {
              const rot = asNumber(p.rotation) ?? asNumber(p.angle) ?? 0;
              const mirror = Boolean(p.mirror) || Boolean(p.mirrorX) || Boolean(p.isMirror);
              for (const pin of symPins) {
                const pt = transformSchPin(pin, cx, cy, rot, mirror, pageAxis);
                schPageConn.flags.push({ netName: flagName, x: pt.x, y: pt.y });
              }
            }
          }
          continue;
        }

        const designator =
          directDesignator ??
          attrValues.get('Designator') ??
          asString(p.name) ??
          recordId;

        compIdToDesignator.set(recordId, designator);

        if (schPageConn) {
          const cx = asNumber(p.x);
          const cy = asNumber(p.y);
          if (symPins && symPins.length > 0 && cx !== undefined && cy !== undefined) {
            const rot = asNumber(p.rotation) ?? asNumber(p.angle) ?? 0;
            const mirror = Boolean(p.mirror) || Boolean(p.mirrorX) || Boolean(p.isMirror);
            for (const pin of symPins) {
              const pt = transformSchPin(pin, cx, cy, rot, mirror, pageAxis);
              schPageConn.pins.push({ pinId: `${designator}.${pin.num}`, x: pt.x, y: pt.y });
            }
          }
        }

        // Inherit metadata from embedded DEVICE library if present
        const devMeta = deviceId ? deviceLib.get(deviceId) : undefined;

        const existing = components.get(designator);
        const nameAttr = attrValues.get('Name');
        const value =
          asString(p.value) ??
          attrValues.get('Value') ??
          (nameAttr?.startsWith('={') ? undefined : nameAttr) ??
          devMeta?.value ??
          deviceName.name ??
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
        const dnp =
          asBoolean(p.dnp) ??
          asBoolean(attrValues.get('DNP')) ??
          asBoolean(attrValues.get('Do Not Place')) ??
          existing?.dnp;
        const addIntoBom =
          asBoolean(p.addIntoBom) ??
          asBoolean(attrValues.get('Add into BOM')) ??
          existing?.addIntoBom;
        const convertToPcb =
          asBoolean(p.convertToPcb) ??
          asBoolean(attrValues.get('Convert to PCB')) ??
          existing?.convertToPcb;
        const locked = asBoolean(p.locked) ?? existing?.locked;

        // If already extracted from SCH_PAGE and now seeing PCB, preserve SCH recordId/attrs for schematic rollback,
        // while attaching PCB placement and enriching missing metadata
        const pcbX = asNumber(p.x);
        const pcbY = asNumber(p.y);
        const pcbPlacement =
          sec.docType === 'PCB' && pcbX !== undefined && pcbY !== undefined
            ? {
                recordId,
                sectionIndex: sec.sectionIndex,
                footprintUuid: attrValues.get('Footprint') ?? devMeta?.footprintUuid,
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
            dnp,
            addIntoBom,
            convertToPcb,
            locked,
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
            dnp,
            addIntoBom,
            convertToPcb,
            locked,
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
        } else if (recordType === 'NET' || recordType === 'NETLABEL' || recordType === 'NETPORT' || recordType === 'NETFLAG') {
          const idParts = parseJsonArrayId(record.meta.id);
          const netNameFromArray = idParts && idParts[0] === 'NET' ? asString(idParts[1]) : undefined;
          const name = asString(p.name) ?? asString(p.net) ?? asString(p.text) ?? netNameFromArray;
          if (!name) continue; // Ignore empty placeholder net `["NET",""]`

          if (schPageConn && (recordType === 'NETPORT' || recordType === 'NETFLAG')) {
            const nx = asNumber(p.x);
            const ny = asNumber(p.y);
            if (nx !== undefined && ny !== undefined) {
              schPageConn.flags.push({ netName: name, x: nx, y: ny });
            }
          }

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
            const lineGroup = asString(p.lineGroup);
            const wire: SchWireSegmentEntity = {
              recordId,
              x1,
              y1,
              x2,
              y2,
              lineGroup,
              filePath: relPath,
              netName: lineGroup ? wireGroupNetName.get(lineGroup) : undefined,
            };
            schematic.wires.set(relPath + ':' + recordId, wire);
            schPageConn?.wires.push(wire);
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
        } else if (sec.docType === 'PCB' && recordType === 'LAYER') {
          const idParts = parseJsonArrayId(record.meta.id);
          const layerId =
            asNumber(p.layerId) ??
            (idParts && idParts[0] === 'LAYER' ? Number(idParts[1]) : undefined);
          if (layerId !== undefined && Number.isFinite(layerId)) {
            const entity: PcbLayerEntity = {
              layerId,
              layerType: asString(p.layerType) ?? '',
              layerName: asString(p.layerName) ?? `Layer ${layerId}`,
              use: Boolean(p.use),
              locked: Boolean(p.locked),
              color: asString(p.activeColor),
              filePath: relPath,
            };
            pcb.layers.set(layerId, entity);
          }
        } else if (sec.docType === 'PCB' && recordType === 'LAYER_PHYS') {
          const idParts = parseJsonArrayId(record.meta.id);
          const layerId =
            asNumber(p.layerId) ??
            (idParts && idParts[0] === 'LAYER_PHYS' ? Number(idParts[1]) : undefined);
          if (layerId !== undefined && Number.isFinite(layerId)) {
            const entity: PcbStackupLayerEntity = {
              layerId,
              material: asString(p.material),
              thicknessMil: asNumber(p.thickness) ?? 0,
              permittivity: asNumber(p.permittivity),
              lossTangent: asNumber(p.lossTangent),
              zIndex: asNumber(p.zIndex) ?? 0,
              filePath: relPath,
            };
            pcb.stackup.set(layerId, entity);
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
              startLayer: asNumber(p.startLayer) ?? asNumber(p.fromLayer),
              endLayer: asNumber(p.endLayer) ?? asNumber(p.toLayer),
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

      if (schPageConn) {
        schPages.push(schPageConn);
      }
    }
  }

  // Pass 2.5: Infer schematic net topology from SYMBOL pins + SCH_PAGE wires & power flags
  const TOL = 0.5;
  for (const page of schPages) {
    if (page.wires.length === 0 && page.flags.length === 0) continue;

    // Cluster points within tolerance TOL
    const nodes: Array<{ x: number; y: number }> = [];
    const bins = new Map<string, number[]>();
    const getNode = (x: number, y: number): number => {
      const bx = Math.floor(x / TOL), by = Math.floor(y / TOL);
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
        for (const index of bins.get((bx + i) + ',' + (by + j)) ?? []) {
          const node = nodes[index]!;
          if (Math.hypot(node.x - x, node.y - y) <= TOL) return index;
        }
      }
      const key = bx + ',' + by;
      const bucket = bins.get(key) ?? [];
      bucket.push(nodes.length);
      bins.set(key, bucket);
      nodes.push({ x, y });
      return nodes.length - 1;
    };

    const pinEntries = page.pins.map((p) => ({ pinId: p.pinId, node: getNode(p.x, p.y), x: p.x, y: p.y }));
    const flagEntries = page.flags.map((f) => ({ netName: f.netName, node: getNode(f.x, f.y), x: f.x, y: f.y }));
    const wireEntries = page.wires.map((w) => ({
      wire: w,
      n1: getNode(w.x1, w.y1),
      n2: getNode(w.x2, w.y2),
      x1: w.x1,
      y1: w.y1,
      x2: w.x2,
      y2: w.y2,
      netName: w.netName,
    }));

    const parent = nodes.map((_, i) => i);
    const find = (a: number): number => {
      let r = a;
      while (parent[r] !== r) r = parent[r]!;
      let curr = a;
      while (parent[curr] !== r) {
        const next = parent[curr]!;
        parent[curr] = r;
        curr = next;
      }
      return r;
    };
    const union = (a: number, b: number) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[ra] = rb;
    };

    // Union wire endpoints
    for (const w of wireEntries) {
      union(w.n1, w.n2);
    }

    // Query the narrower coordinate range. A crossing with no endpoint is not a junction.
    const sorted = (axis: 'x' | 'y') => nodes.map((p, i) => ({ v: p[axis], i })).sort((a,b) => a.v - b.v);
    const xs = sorted('x'), ys = sorted('y');
    const degree = nodes.map(() => 0);
    const anchors = new Map<number, SchWireSegmentEntity>();
    for (const p of [...pinEntries, ...flagEntries]) degree[p.node]!++;
    for (const w of wireEntries) {
      for (const n of [w.n1, w.n2]) {
        degree[n]!++;
        anchors.set(n, w.wire);
      }
      const useX = Math.abs(w.x1 - w.x2) < Math.abs(w.y1 - w.y2);
      const index = useX ? xs : ys;
      const a = useX ? w.x1 : w.y1, b = useX ? w.x2 : w.y2;
      const low = Math.min(a, b) - TOL, high = Math.max(a, b) + TOL;
      let l = 0, r = index.length;
      while (l < r) {
        const m = (l + r) >>> 1;
        if (index[m]!.v < low) l = m + 1;
        else r = m;
      }
      for (; l < index.length && index[l]!.v <= high; l++) {
        const ni = index[l]!.i;
        if (ni === w.n1 || ni === w.n2) continue;
        const pt = nodes[ni]!;
        if (pointToSegmentDist(pt.x, pt.y, w.x1, w.y1, w.x2, w.y2) > TOL) continue;
        union(ni, w.n1);
        degree[ni]! += 2;
        anchors.set(ni, w.wire);
      }
    }
    for (const [n, wire] of anchors) {
      if (degree[n]! >= 3) (wire.junctions ??= []).push(nodes[n]!);
    }

    // Union power/net-flag points sharing the same netName
    const flagNodeByName = new Map<string, number>();
    for (const f of flagEntries) {
      const prev = flagNodeByName.get(f.netName);
      if (prev !== undefined) union(prev, f.node);
      else flagNodeByName.set(f.netName, f.node);
    }

    // Union wire segments sharing the same non-empty NET label
    const wireNodeByName = new Map<string, number>();
    for (const w of wireEntries) {
      if (!w.netName) continue;
      const prev = wireNodeByName.get(w.netName);
      if (prev !== undefined) union(prev, w.n1);
      else wireNodeByName.set(w.netName, w.n1);
    }

    // Group pins & explicit net names by root
    const groups = new Map<number, { pins: Set<string>; names: Set<string> }>();
    const ensureGroup = (root: number) => {
      let g = groups.get(root);
      if (!g) {
        g = { pins: new Set(), names: new Set() };
        groups.set(root, g);
      }
      return g;
    };
    for (const p of pinEntries) ensureGroup(find(p.node)).pins.add(p.pinId);
    for (const f of flagEntries) ensureGroup(find(f.node)).names.add(f.netName);
    for (const w of wireEntries) {
      if (w.netName) ensureGroup(find(w.n1)).names.add(w.netName);
    }

    // Build pin -> existing net names map to avoid duplicating already-synced PCB nets
    const existingPinToNets = new Map<string, Set<string>>();
    for (const [netName, netEnt] of nets.entries()) {
      for (const pin of netEnt.pins) {
        const s = existingPinToNets.get(pin) ?? new Set<string>();
        s.add(netName);
        existingPinToNets.set(pin, s);
      }
    }

    // Track pin overlap per group against existing auto-generated '$' nets
    const implicitGroups: Array<{ sortedPins: string[]; root: number }> = [];
    const resolved = new Map<number, string>();
    for (const [root, g] of groups) {
      const sortedPins = [...g.pins].sort();
      if (g.names.size > 0) {
        resolved.set(root, [...g.names][0]!);
        for (const name of g.names) {
          if (sortedPins.length === 0 && !nets.has(name)) continue;
          const existing = nets.get(name);
          const mergedPins = existing
            ? [...new Set([...existing.pins, ...sortedPins])].sort()
            : sortedPins;
          nets.set(name, {
            recordId: existing?.recordId ?? `["NET",${JSON.stringify(name)}]`,
            sectionIndex: existing?.sectionIndex ?? page.sectionIndex,
            name,
            pins: mergedPins,
            module: existing?.module,
            sheet: existing?.sheet ?? page.sheet,
            filePath: existing?.filePath ?? page.relPath,
            ticket: existing?.ticket ?? page.maxTicket,
          });
        }
      } else if (sortedPins.length >= 2) {
        implicitGroups.push({ sortedPins, root });
      }
    }

    // Check which existing '$' nets are referenced by multiple implicit groups (conflict guard)
    const dollarNetGroupCount = new Map<string, number>();
    for (const { sortedPins } of implicitGroups) {
      const touched = new Set<string>();
      for (const pin of sortedPins) {
        for (const en of existingPinToNets.get(pin) ?? []) {
          if (en.startsWith('$')) touched.add(en);
        }
      }
      for (const en of touched) {
        dollarNetGroupCount.set(en, (dollarNetGroupCount.get(en) ?? 0) + 1);
      }
    }

    for (const { sortedPins, root } of implicitGroups) {
      const overlap = new Map<string, number>();
      for (const pin of sortedPins) {
        for (const en of existingPinToNets.get(pin) ?? []) {
          overlap.set(en, (overlap.get(en) ?? 0) + 1);
        }
      }

      let matchedNet: string | undefined;
      let bestCount = 0;
      for (const [en, cnt] of overlap.entries()) {
        if (cnt >= 2 && cnt > bestCount) {
          matchedNet = en;
          bestCount = cnt;
        }
      }
      if (!matchedNet) {
        for (const [en, cnt] of overlap.entries()) {
          if (en.startsWith('$') && cnt >= 1 && dollarNetGroupCount.get(en) === 1) {
            matchedNet = en;
            break;
          }
        }
      }

      if (matchedNet) {
        resolved.set(root, matchedNet);
        const existing = nets.get(matchedNet)!;
        const mergedPins = [...new Set([...existing.pins, ...sortedPins])].sort();
        nets.set(matchedNet, { ...existing, pins: mergedPins });
      } else {
        const label =
          sortedPins.length > 3
            ? `SCH_NET(${sortedPins.slice(0, 3).join(',')},+${sortedPins.length - 3})`
            : `SCH_NET(${sortedPins.join(',')})`;
        resolved.set(root, label);
        const existing = nets.get(label);
        const mergedPins = existing
          ? [...new Set([...existing.pins, ...sortedPins])].sort()
          : sortedPins;
        nets.set(label, {
          recordId: existing?.recordId ?? `["NET",${JSON.stringify(label)}]`,
          sectionIndex: existing?.sectionIndex ?? page.sectionIndex,
          name: label,
          pins: mergedPins,
          module: existing?.module,
          sheet: existing?.sheet ?? page.sheet,
          filePath: existing?.filePath ?? page.relPath,
          ticket: existing?.ticket ?? page.maxTicket,
        });
      }
    }
    for (const w of wireEntries) w.wire.netName ??= resolved.get(find(w.n1));
  }

  // 3. Parse .ecfg design rule files (supports both plain JSON and EasyEDA Pro V3 log format)
  const cfgFiles = allFiles.filter(f => f.endsWith('.ecfg') &&
    (!schFolders || !f.startsWith('sch/') || schFolders.has(f.split('/')[1]!)));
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

  // Derive copper layer count & total physical thickness summary rules from LAYER / LAYER_PHYS
  if (pcb.layers.size > 0) {
    const activeCopperLayers = [...pcb.layers.values()].filter(
      (l) =>
        l.use &&
        (l.layerType === 'TOP' ||
          l.layerType === 'BOTTOM' ||
          l.layerType === 'SIGNAL' ||
          l.layerType === 'PLANE' ||
          l.layerType === 'INNER'),
    );
    if (activeCopperLayers.length > 0) {
      rules.set('pcb.copperLayers', {
        key: 'pcb.copperLayers',
        value: activeCopperLayers.length,
        unit: 'layers',
        filePath: activeCopperLayers[0]!.filePath,
      });
    }
  }
  if (pcb.stackup.size > 0) {
    const totalMil = [...pcb.stackup.values()].reduce((acc, s) => acc + s.thicknessMil, 0);
    const first = [...pcb.stackup.values()][0]!;
    rules.set('pcb.totalThicknessMil', {
      key: 'pcb.totalThicknessMil',
      value: Number(totalMil.toFixed(3)),
      unit: 'mil',
      filePath: first.filePath,
    });
  }

  // 4. Parse .epan2 panelization files
  const panelFiles = allFiles.filter((f) => f.endsWith('.epan2')).sort();
  for (const relPath of panelFiles) {
    const fullPath = path.join(absRoot, relPath);
    const content = fs.readFileSync(fullPath, 'utf8');
    const parsed = parseV3Log(content, relPath);
    files.set(relPath, parsed.state);
    diagnostics.push(...parsed.diagnostics);
    let vcutCount = 0;
    let stampHoleCount = 0;
    let boardRefCount = 0;
    let outlineCount = 0;
    for (const rec of parsed.state.activeRecords.values()) {
      const rt = rec.meta.type.toUpperCase();
      if (rt.includes('VCUT')) vcutCount += 1;
      else if (rt.includes('STAMP') || rt === 'HOLE') stampHoleCount += 1;
      else if (rt === 'BOARD' || rt === 'PANEL_BOARD' || rt === 'REF_BOARD') boardRefCount += 1;
      else if (rt === 'POLY' || rt === 'OUTLINE') outlineCount += 1;
    }
    panel.files.set(relPath, {
      filePath: relPath,
      recordCount: parsed.state.activeRecords.size,
      vcutCount,
      stampHoleCount,
      boardRefCount,
      outlineCount,
    });
  }

  return {
    rootDir: absRoot,
    projectName,
    components,
    nets,
    rules,
    pcb,
    schematic,
    panel,
    files,
    diagnostics,
  };
}
