import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

const entries = JSON.parse(fs.readFileSync(new URL('./samples.json', import.meta.url)));
const root = 'review-runs/reference';
const verify = (data, file) => data.length === file.size &&
  createHash('sha1').update('blob ' + data.length + '\0').update(data).digest('hex') === file.sha;
for (const source of entries) {
  const queue = [...source.files];
  async function worker() {
    for (let file; (file = queue.shift());) {
      const dest = path.join(root, source.local, file.path);
      if (fs.existsSync(dest)) {
        if (verify(fs.readFileSync(dest), file)) continue;
        throw new Error('Local file differs from pinned sample, refusing to overwrite ' + dest);
      }
      if (!process.argv.includes('--download')) throw new Error('Run pnpm samples first. Missing ' + dest);
      const url = ['https://raw.githubusercontent.com', source.repo, source.revision,
        (source.remote + file.path).split('/').map(encodeURIComponent).join('/')].join('/');
      for (let i = 0; ; i++) {
        try {
          const res = await fetch(url, { signal: AbortSignal.timeout(90000) });
          if (!res.ok) throw new Error(url + ' HTTP ' + res.status);
          const data = Buffer.from(await res.arrayBuffer());
          if (!verify(data, file)) throw new Error('Sample integrity mismatch ' + url);
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, data, { flag: 'wx' });
          break;
        } catch (err) {
          if (i === 2) throw err;
          await wait(1000 * (i + 1));
        }
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  console.log(source.repo, source.revision, source.files.length, 'verified');
}
