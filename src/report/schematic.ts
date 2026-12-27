import type { CircuitIR, DocumentSection, SemanticDiff, V3LogRecord } from '../types.js';

type Fields = Record<string, unknown>;
type Point = { x: number; y: number };
const esc = (v: unknown) => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const num = (x: unknown, fallback = 0) => typeof x === 'number' && Number.isFinite(x) ? x : fallback;
const color = (c: unknown, fallback: string) =>
  typeof c === 'string' && /^(#[\da-f]{3,8}|none)$/i.test(c) ? c : fallback;
const degrees = Math.PI / 180;
const round = (x: number) => +x.toFixed(3);
const point = (x: number, y: number) => `${round(x)},${round(y)}`;
const records = (section: DocumentSection) => [...section.activeRecords.values()];
const lookup = (s: DocumentSection) => {
  const attrs = new Map<string, Map<string, Fields>>();
  for (const record of s.activeRecords.values()) {
    if (record.meta.type !== 'ATTR') continue;
    const d = record.payload;
    const key = String(d.parentId ?? '');
    if (!attrs.has(key)) attrs.set(key, new Map());
    attrs.get(key)!.set(String(d.key), d);
  }
  return attrs;
};

class Bounds {
  left = Infinity; right = -Infinity; top = Infinity; bottom = -Infinity;
  add(x: number, y: number) {
    this.left = Math.min(x, this.left);
    this.right = Math.max(x, this.right);
    this.top = Math.min(y, this.top);
    this.bottom = Math.max(y, this.bottom);
  }
  box() {
    if (!Number.isFinite(this.left)) return { minX: 0, minY: 0, width: 800, height: 450 };
    const width = this.right - this.left, height = this.bottom - this.top;
    const padding = Math.max(18, Math.max(width, height) * 0.055);
    return { minX: this.left - padding, minY: this.top - padding,
      width: width + 2 * padding, height: height + 2 * padding };
  }
}

function arc(a: Point, b: Point, c: Point) {
  const u = b.x - a.x, v = b.y - a.y, w = c.x - a.x, z = c.y - a.y;
  const det = u * z - v * w;
  if (Math.abs(det) < 1e-8) return `M${point(a.x,a.y)} L${point(c.x,c.y)}`;
  const r = Math.hypot(u, v) * Math.hypot(w, z) * Math.hypot(u-w, v-z) / (2 * Math.abs(det));
  const major = u * (u-w) + v * (v-z) > 0;
  return `M${point(a.x,a.y)} A${round(r)},${round(r)} 0 ${+major} ${+(det > 0)} ${point(c.x,c.y)}`;
}

function text(p: Point, value: unknown, style: Fields, angle = 0, mirror = false, ink = '#111') {
  if (value == null || value === '') return '';
  const align = String(style.align ?? 'LEFT_BOTTOM');
  const size = num(style.fontSize, 8) || 8;
  const turn = ((angle % 360) + 360) % 360;
  const flip = turn > 90 && turn <= 270;
  const anchor = align.startsWith('CENTER') ? 'middle' : (align.startsWith('RIGHT') !== mirror) !== flip ? 'end' : 'start';
  const dy = align.endsWith('MIDDLE') ? 0.34 : (align.endsWith('TOP') !== flip) ? 0.9 : -0.16;
  const rotate = flip ? turn - 180 : angle;
  return `<text transform="translate(${point(p.x,p.y)}) rotate(${rotate})" text-anchor="${anchor}" font-size="${size}" font-weight="${style.fontWeight ? 'bold' : 'normal'}" stroke="none" fill="${color(style.color, ink)}" dy="${dy}em">${esc(value)}</text>`;
}

function table(d: Fields, pos: (x: number, y: number) => Point, resolve: (v: unknown) => string) {
  if (!Array.isArray(d.rowSizes) || !Array.isArray(d.colSizes) || !Array.isArray(d.tableCell)) return '';
  const offsets = (sizes: unknown[]) => {
    const values = [0];
    for (const size of sizes) values.push(values.at(-1)! + num(size));
    return values;
  };
  const rows = offsets(d.rowSizes), cols = offsets(d.colSizes);
  const origin = pos(num(d.startX), num(d.startY));
  const covered = new Set<string>();
  return d.tableCell.map(cell => {
    const i = num(cell.rowIndex), j = num(cell.columnIndex);
    if (covered.has(i + ':' + j)) return '';
    for (let row = i; row < Math.min(rows.length,i + num(cell.rowSpan,1)); row++) {
      for (let col = j; col < Math.min(cols.length,j + num(cell.colSpan,1)); col++) {
        covered.add(row + ':' + col);
      }
    }
    const x = origin.x + cols[j]!, y = origin.y + rows[i]!;
    const w = cols[j + num(cell.colSpan,1)]! - cols[j]!;
    const h = rows[i + num(cell.rowSpan,1)]! - rows[i]!;
    if (!(w > 0 && h > 0)) return '';
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none"/>` +
      text({ x: x + w / 2, y: y + h / 2 }, resolve(cell.value), { ...cell.fontStyle, align: 'CENTER_MIDDLE' });
  }).join('');
}

function axis(section: DocumentSection) {
  const canvas = records(section).find(r => r.meta.type === 'CANVAS')?.payload;
  const up = canvas?.yAxisDirection ?? records(section).find(r => r.payload.yAxisDirection)?.payload.yAxisDirection;
  return { ox: num(canvas?.originX), oy: num(canvas?.originY), sy: up === 'up' ? -1 : 1 };
}

function draw(records: V3LogRecord[], pos: (x: number, y: number) => Point, angle: number,
  mirror: boolean, blobs: Map<string, string>, resolve: (v: unknown) => string, bounds: Bounds) {
  const body: string[] = [];
  for (const { meta, payload: d } of records) {
    if (d.display === false) continue;
    const style = `stroke="${color(d.strokeColor, '#a00000')}" fill="${color(d.fillColor, 'none')}" stroke-width="${num(d.strokeWidth,1)}"`;
    const tilt = angle + (mirror ? 1 : -1) * num(d.rotation);
    const start = () => pos(num(d.startX), num(d.startY));
    const end = () => pos(num(d.endX), num(d.endY));
    switch (meta.type) {
      case 'PIN': {
        const x = num(d.x), y = num(d.y);
        const a = pos(x,y);
        const r = tilt * degrees, len = num(d.length,10) * (mirror ? -1 : 1);
        const ex = round(a.x + len * Math.cos(r)), ey = round(a.y + len * Math.sin(r));
        bounds.add(ex,ey);
        body.push(`<line class="sch-pin" x1="${round(a.x)}" y1="${round(a.y)}" x2="${ex}" y2="${ey}" stroke="${color(d.color,'#127fca')}" />`);
        if (d.pinShape && d.pinShape !== 'NONE') body.push(`<circle cx="${ex}" cy="${ey}" r="1.5" fill="#127fca" stroke="none"/>`);
        break;
      }
      case 'LINE': case 'ARC': {
        const a = start(), c = end();
        const path = meta.type === 'ARC' ? arc(a, pos(num(d.referX),num(d.referY)), c) : `M${point(a.x,a.y)} L${point(c.x,c.y)}`;
        body.push(`<path d="${path}" ${style}/>`);
        break;
      }
      case 'RECT': {
        const a = pos(num(d.dotX1),num(d.dotY1)), b = pos(num(d.dotX2),num(d.dotY2));
        const w = Math.abs(num(d.dotX2)-num(d.dotX1)), h = Math.abs(num(d.dotY2)-num(d.dotY1));
        body.push(`<rect transform="translate(${point((a.x+b.x)/2,(a.y+b.y)/2)}) rotate(${tilt})" x="${-w/2}" y="${-h/2}" width="${w}" height="${h}" rx="${Math.abs(num(d.radiusX))}" ${style}/>`);
        break;
      }
      case 'POLY': case 'FILL': {
        if (!Array.isArray(d.points)) break;
        const pts = d.points.map(p => pos(num(p.x),num(p.y))).map(p => point(p.x,p.y));
        body.push(`<${d.closed ? 'polygon' : 'polyline'} points="${pts.join(' ')}" ${style}/>`);
        break;
      }
      case 'CIRCLE': case 'ELLIPSE': {
        const p = pos(num(d.centerX),num(d.centerY));
        const extent = Math.max(Math.abs(num(d.radiusX ?? d.radius)), Math.abs(num(d.radiusY ?? d.radius)));
        bounds.add(p.x-extent,p.y-extent);
        bounds.add(p.x+extent,p.y+extent);
        body.push(`<ellipse transform="translate(${point(p.x,p.y)}) rotate(${tilt})" rx="${Math.abs(num(d.radiusX ?? d.radius))}" ry="${Math.abs(num(d.radiusY ?? d.radius))}" ${style}/>`);
        break;
      }
      case 'ATTR':
        if (d.valueVisible !== true || !['Pin Name','Pin Number','Pin Type'].includes(String(d.key))) break;
        // fall through
      case 'TEXT':
        body.push(text(pos(num(d.x),num(d.y)), resolve(d.value), d, tilt, mirror));
        break;
      case 'TABLE':
        body.push(table(d, pos, resolve));
        break;
      case 'OBJ': {
        const href = String(d.content ?? '');
        const data = href.startsWith('blob:') ? blobs.get(href.slice(5)) : href;
        if (!data || !/^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,[a-z0-9+/=]+$/i.test(data)) break;
        const a = start(), w = num(d.width), h = num(d.height);
        const sx = Boolean(d.isMirror) !== mirror ? -1 : 1;
        const cos = Math.cos(tilt*degrees), sin = Math.sin(tilt*degrees);
        for (const x of [0,sx*w]) for (const y of [0,h]) {
          bounds.add(a.x + x*cos - y*sin, a.y + x*sin + y*cos);
        }
        body.push(`<image transform="translate(${point(a.x,a.y)}) rotate(${tilt}) scale(${sx},1)" width="${w}" height="${h}" preserveAspectRatio="none" href="${data}"/>`);
        break;
      }
    }
  }
  return body.join('');
}

export function schematicSheets(ir: CircuitIR) {
  return [...ir.files].filter(([file, state]) => file.endsWith('.esch2') &&
    state.sections.some(s => s.docType === 'SCH_PAGE')).map(([file]) => file)
    .sort((a,b) => a.localeCompare(b, 'zh-CN', {numeric:true}));
}

export function renderRealSchematicSvg(base: CircuitIR, target: CircuitIR, diff: SemanticDiff,
  options?: { sheetFile?: string }) {
  const sheets = [...new Set([...schematicSheets(target), ...schematicSheets(base)])];
  const file = options?.sheetFile && sheets.includes(options.sheetFile) ? options.sheetFile : sheets[0];
  const bounds = new Bounds(), frame = new Bounds();
  const symbols: string[] = [], frames: string[] = [], wires: string[] = [];
  const unresolved: string[] = [];
  const refs = new Set<string>(), nets = new Set<string>();
  const status = new Map(diff.components.map(c => [c.designator, c.kind]));
  const source = file && target.files.has(file) ? target : base;
  const drawnIds = new Set<string>();
  const drawnLines = new Set<string>();
  const axisForPage = (ir: CircuitIR, removed: boolean) => {
    const sections = file && ir.files.get(file)?.sections;
    if (!sections) return;
    const page = sections.find(s => s.docType === 'SCH_PAGE');
    if (!page) return;
    const lib = new Map<string, DocumentSection>();
    const blobs = new Map<string,string>();
    for (const s of sections) {
      if (s.docUuid) lib.set(s.docUuid,s);
      if (s.docType === 'BLOB') for (const [id, r] of s.activeRecords) blobs.set(id,String(r.payload.content));
    }
    const pageAxis = axis(page);
    const pagePos = (x: number, y: number) => ({ x, y: y * pageAxis.sy });
    for (const [id,w] of ir.schematic.wires) {
      if (w.filePath !== file || drawnLines.has(id)) continue;
      drawnLines.add(id);
      if (w.netName) nets.add(w.netName);
      const net = w.netName ? ` data-net="${esc(w.netName)}"` : '';
      const a = pagePos(w.x1,w.y1), b = pagePos(w.x2,w.y2);
      bounds.add(a.x,a.y); bounds.add(b.x,b.y);
      const dots = (w.junctions ?? []).map(p => `<circle cx="${p.x}" cy="${p.y*pageAxis.sy}" r="1.65"/>`).join('');
      wires.push(`<g class="sch-wire net-geom"${net}${removed ? ' stroke-dasharray="4 2" stroke="#c13434"' : ''}><line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/>${dots}</g>`);
    }
    const attrs = lookup(page);
    const cache = new Map<DocumentSection, { parts: V3LogRecord[]; defaults: ReturnType<typeof lookup>; xf: ReturnType<typeof axis> }>();
    const at = (x:number,y:number) => {
      const p = pagePos(x,y);
      bounds.add(p.x,p.y);
      return p;
    };
    for (const [id,rec] of page.activeRecords) {
      const d = rec.payload;
      if (!removed && rec.meta.type === 'ATTR' && d.key === 'NO_CONNECT' && d.value === 'yes' &&
          typeof d.x === 'number' && typeof d.y === 'number') {
        const p = at(d.x, d.y);
        symbols.push(`<path class="sch-nc" transform="translate(${point(p.x,p.y)})" d="M-2,-2L2,2M-2,2L2,-2" stroke="#3b9b2c"/>`);
      }
      if (rec.meta.type === 'ATTR' && !removed && d.valueVisible && d.key === 'NET' && d.value) {
        symbols.push(text(at(num(d.x),num(d.y)), d.value, d, -num(d.rotation), false, '#0000ff'));
      }
      if (rec.meta.type !== 'COMPONENT' && rec.meta.type !== 'PART') continue;
      if (drawnIds.has(id) || typeof d.x !== 'number' || typeof d.y !== 'number') continue;
      drawnIds.add(id);
      const fields = attrs.get(id) ?? new Map<string,Fields>();
      let deviceId = fields.get('Device')?.value;
      const embedded = (d.attrs as Fields | undefined)?.DeviceName;
      if (!deviceId && typeof embedded === 'string') {
        try { deviceId = JSON.parse(embedded)?.uuid; } catch { /* plain device name */ }
      }
      const device = lib.get(String(deviceId))?.activeRecords.get('META');
      const defaults = (device?.payload.attributes ?? {}) as Fields;
      const val = (key: string) => fields.get(key)?.value ?? defaults[key];
      const resolve = (v: unknown) => String(v ?? '').replace(/^=(?=.*\{)/,'')
        .replace(/\{([^{}]+)\}/g, (_, key) => String(val(key) ?? ''));
      const des = String(d.designator ?? fields.get('Designator')?.value ?? '');
      if (des) refs.add(des);
      const isFrame = fields.has('Page Size') || fields.has('Title Block');
      const name = des || String(val('Global Net Name') ?? val('Name') ?? '');
      const origin = pagePos(d.x,d.y);
      const symbolId = val('Symbol') || defaults.Symbol;
      const symbol = lib.get(String(symbolId));
      const angle = -num(d.rotation ?? d.angle), mirror = Boolean(d.isMirror || d.mirror || d.mirrorX);
      const cos = Math.cos(angle*degrees), sin = Math.sin(angle*degrees);
      const box = isFrame ? frame : bounds;
      const body: string[] = [];
      if (symbol?.docType === 'SYMBOL') {
        if (!cache.has(symbol)) cache.set(symbol, { parts: records(symbol), defaults: lookup(symbol), xf: axis(symbol) });
        const { parts, defaults: def, xf } = cache.get(symbol)!;
        const local = (x: number, y: number) => {
          const dx = (x - xf.ox) * (mirror ? -1 : 1), dy = (y - xf.oy) * xf.sy;
          const p = { x: origin.x + dx*cos - dy*sin, y: origin.y + dx*sin + dy*cos };
          box.add(p.x,p.y);
          return p;
        };
        if (isFrame && val('Border') !== '0') {
          const width = Number(val('Width')), height = Number(val('Height'));
          if (width > 0 && height > 0 && Number.isFinite(width + height)) {
            const top = origin.y + Math.min(0, height*pageAxis.sy);
            frame.add(origin.x, top); frame.add(origin.x + width, top + height);
            for (const inset of [0,10]) body.push(`<rect x="${origin.x + inset}" y="${top+inset}" width="${width-2*inset}" height="${height-2*inset}"/>`);
          }
        }
        const part = String(d.partId ?? '');
        const items = parts.filter(r => !part || !r.payload.partId || r.payload.partId === part);
        body.push(draw(items, local, angle, mirror, blobs, resolve, box));
        const attrDefs = def.get(part);
        for (const [key,a] of fields) {
          const style = attrDefs?.get(key);
          if (!(a.valueVisible ?? style?.valueVisible) || typeof a.x !== 'number' || typeof a.y !== 'number') continue;
          const label = resolve(val(key));
          if (!label) continue;
          const p = pagePos(a.x, a.y);
          box.add(p.x,p.y);
          body.push(text(p, (a.keyVisible ? key + ': ' : '') + label, { ...a, align: a.align ?? style?.align },
            -num(a.rotation), false, key === 'Global Net Name' ? '#0000ff' : '#111'));
        }
      } else {
        if (!des && !name) continue;
        unresolved.push(name);
        box.add(origin.x,origin.y);
        body.push(text(origin, name + ' · 缺符号', { fontSize: 7 }, 0, false, '#b42318'));
      }
      const cls = isFrame ? 'sch-frame' : 'sch-comp';
      const kind = removed ? 'removed' : status.get(des) ?? 'unchanged';
      const net = !isFrame && !des && name ? ` data-net="${esc(name)}"` : '';
      const group = `<g class="${cls}" data-id="${esc(name)}" data-symbol="${esc(symbolId)}" data-status="${kind}"${net}><title>${esc(name)}</title>${body.join('')}</g>`;
      (isFrame ? frames : symbols).push(group);
    }
    if (!removed) {
      const graphics = records(page).filter(r => !['LINE','ATTR'].includes(r.meta.type));
      symbols.push(draw(graphics,at,0,false,blobs,String,bounds));
    }
  };
  axisForPage(source, false);
  if (source !== base) axisForPage(base, true);
  const viewBox = Number.isFinite(bounds.left) ? bounds.box() : frame.box();
  if (Number.isFinite(bounds.left)) {
    frame.add(bounds.left,bounds.top); frame.add(bounds.right,bounds.bottom);
  }
  const sheetBox = frame.box();
  const svg = `<svg id="sch-svg" xmlns="http://www.w3.org/2000/svg" class="cad-svg" style="background:white;font-family:Arial,'Microsoft YaHei',sans-serif" viewBox="${viewBox.minX} ${viewBox.minY} ${viewBox.width} ${viewBox.height}" stroke-linecap="round" stroke-linejoin="round">
    <defs><pattern id="schGrid" width="10" height="10" patternUnits="userSpaceOnUse"><circle cx="0.45" cy="0.45" r=".42" fill="#c7cbd0"/></pattern></defs>
    <rect x="-100000" y="-100000" width="200000" height="200000" fill="url(#schGrid)"/>
    <g stroke="#a00000" fill="none">${frames.join('')}</g>
    <g class="layer-sch-wires" stroke="#3b9b2c" fill="#3b9b2c">${wires.join('')}</g>
    <g class="layer-sch-comps" stroke="#a00000" fill="none">${symbols.join('')}</g>
    ${file ? '' : '<text x="400" y="225" text-anchor="middle">未找到原理图页</text>'}
  </svg>`;
  return { svg, viewBox, sheetBox, sheets, file, unresolved, refs: [...refs], nets: [...nets] };
}
