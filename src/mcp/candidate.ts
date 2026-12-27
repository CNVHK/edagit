import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { parseEprj3Directory } from '../parser/eprj3.js';
import { formatV3LogLine } from '../parser/v3log.js';
import { diffCircuits } from '../diff/engine.js';
import { createCheckpoint } from '../vcs/git.js';
import type { CircuitIR } from '../types.js';

const point = z.object({ x: z.number().finite(), y: z.number().finite() }).strict();
const ref = z.string().min(1).max(64);
const plan = z.array(z.discriminatedUnion('op', [
  z.object({ op: z.literal('move'), ref, from: point, to: point }).strict(),
  z.object({ op: z.literal('resistance'), ref: ref.regex(/^R\d+$/i), from: z.string(),
    to: z.string().max(32).regex(/^\d+(?:\.\d+)?(?:[RrKkMmG]\d*)?(?:Ω|ohms?)?$/i) }).strict(),
])).min(1).max(64);

function counts(ir: CircuitIR) {
  const refs = new Map<string, number>();
  for (const f of ir.files.values()) for (const s of f.sections) {
    if (s.docType !== 'SCH_PAGE' && s.docType !== 'PCB') continue;
    const ids = new Map<string, string>();
    for (const [id, r] of s.activeRecords) {
      const p = r.payload;
      if (r.meta.type === 'ATTR' && p.key === 'Designator') ids.set(String(p.parentId), String(p.value));
      if (['COMPONENT','PART'].includes(r.meta.type) && p.designator) ids.set(id, String(p.designator));
    }
    for (const ref of ids.values()) {
      const key = s.docType + ':' + ref;
      refs.set(key, 1 + (refs.get(key) ?? 0));
    }
  }
  return refs;
}

// No in-place mode. A plan always starts with a private, checkpointed EDA copy.
export function createCandidate(projectDir: string, input: unknown) {
  const edits = plan.parse(input);
  const root = path.resolve(projectDir);
  if (fs.readdirSync(root).filter(f => f.endsWith('.eprj3')).length !== 1) {
    throw new Error('Expected a single .eprj3 project.');
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edagit-candidate-'));
  try {
    fs.cpSync(root, dir, { recursive: true, filter: src => {
      if (src === dir || ['.git','.edagit','node_modules'].includes(path.basename(src))) return false;
      const stat = fs.lstatSync(src);
      return stat.isDirectory() || (stat.isFile() && /\.(eprj3|esch2|epcb2|ecfg|epan2)$/i.test(src));
    } });
    const base = parseEprj3Directory(dir);
    if (base.pcb.boards.length !== 1 || base.diagnostics.length) throw new Error('Expected one cleanly parsed PCB.');
    const refs = counts(base);
    const lines = new Map<string, string[]>();
    const changed = new Set<string>();
    for (const edit of edits) {
      const c = base.components.get(edit.ref);
      const move = edit.op === 'move';
      const loc = move ? c?.pcb : c;
      if (!c || !loc || changed.has(edit.ref) || refs.get((move ? 'PCB:' : 'SCH_PAGE:') + edit.ref) !== 1) {
        throw new Error('Unknown, ambiguous or duplicate edit: ' + edit.ref);
      }
      const sections = base.files.get(loc.filePath)!.sections;
      const section = sections[loc.sectionIndex]!;
      const record = section.activeRecords.get(loc.recordId)!;
      if (section !== sections.at(-1) || record.payload.locked || record.meta.type !== 'COMPONENT') {
        throw new Error('Locked or unsupported record: ' + edit.ref);
      }
      const pending = lines.get(loc.filePath) ?? [];
      const ticket = section.maxTicket + pending.length + 1;
      if (edit.op === 'move') {
        if (loc.x !== edit.from.x || loc.y !== edit.from.y) throw new Error('Stale position: ' + edit.ref);
        pending.push(formatV3LogLine({ type: 'COMPONENT', id: loc.recordId, ticket },
          { ...record.payload, ...edit.to }, { trailingPipe: true }));
      } else {
        if (c.value !== edit.from) throw new Error('Stale resistance: ' + edit.ref);
        const attrs = c.attrRecordIds.map(id => section.activeRecords.get(id)).filter(r => r?.payload.key === 'Value');
        if (attrs.length > 1) throw new Error('Ambiguous resistance: ' + edit.ref);
        const id = attrs[0]?.meta.id ?? randomBytes(8).toString('hex');
        pending.push(formatV3LogLine({ type: 'ATTR', id, ticket },
          { ...attrs[0]?.payload, key: 'Value', parentId: loc.recordId, value: edit.to }, { trailingPipe: true }));
      }
      lines.set(loc.filePath, pending);
      changed.add(edit.ref);
    }
    const checkpoint = createCheckpoint(dir, 'before');
    for (const [file, pending] of lines) {
      const dest = path.join(dir, file);
      const text = fs.readFileSync(dest, 'utf8').trimEnd();
      fs.writeFileSync(dest, text + (text.endsWith('|') ? '\n' : '|\n') + pending.join('\n') + '\n');
    }
    const after = parseEprj3Directory(dir);
    const diff = diffCircuits(base, after);
    if (after.diagnostics.length || diff.components.length !== changed.size ||
      diff.components.some(c => !changed.has(c.designator)) ||
      Object.entries(diff.summary).some(([k,v]) => k !== 'componentsModified' && v !== 0)) {
      throw new Error('Unexpected semantic changes or empty edits.');
    }
    for (const edit of edits) {
      const c = after.components.get(edit.ref)!;
      if (edit.op === 'move' ? c.pcb?.x !== edit.to.x || c.pcb.y !== edit.to.y : c.value !== edit.to) {
        throw new Error('Read-back failed: ' + edit.ref);
      }
    }
    return { targetDir: dir, base: 'checkpoint:' + checkpoint.name, changes: diff.components, requiresReview: true };
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}
