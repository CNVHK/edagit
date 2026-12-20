import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const extDir = path.join(rootDir, 'extension');
const distDir = path.join(rootDir, 'dist');
const outEext = path.join(distDir, 'edagit-companion.eext');
const tempZip = path.join(distDir, 'edagit-companion.zip');

if (!fs.existsSync(extDir)) {
  console.error(`Extension directory not found: ${extDir}`);
  process.exit(1);
}

fs.mkdirSync(distDir, { recursive: true });
if (fs.existsSync(tempZip)) fs.rmSync(tempZip, { force: true });
if (fs.existsSync(outEext)) fs.rmSync(outEext, { force: true });

if (process.platform === 'win32') {
  const psCmd = `Compress-Archive -Path '${path.join(extDir, '*')}' -DestinationPath '${tempZip}' -Force`;
  execFileSync('powershell.exe', ['-NoProfile', '-Command', psCmd], {
    stdio: 'inherit',
  });
} else {
  execFileSync('zip', ['-r', tempZip, 'extension.json', 'dist', 'iframe'], {
    cwd: extDir,
    stdio: 'inherit',
  });
}

fs.renameSync(tempZip, outEext);
console.log(`Packed EasyEDA Pro companion extension: ${outEext}`);
