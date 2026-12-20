import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const rootDir = process.cwd();
const extDir = path.join(rootDir, 'extension');
const iframeHtmlPath = path.join(extDir, 'iframe', 'index.html');
const distDir = path.join(rootDir, 'dist');
const distIndexPath = path.join(distDir, 'index.js');
const outEext = path.join(distDir, 'edagit-companion.eext');
const tempZip = path.join(distDir, 'edagit-companion.zip');

if (!fs.existsSync(extDir)) {
  console.error(`Extension directory not found: ${extDir}`);
  process.exit(1);
}

if (!fs.existsSync(distIndexPath)) {
  console.error(`Built module not found: ${distIndexPath}. Run 'pnpm build' first.`);
  process.exit(1);
}

// Generate standalone workbench HTML directly into extension/iframe/index.html (no nested <iframe>!)
const { renderDesktopWorkbenchHtml } = await import(pathToFileURL(distIndexPath).href);
const standaloneHtml = renderDesktopWorkbenchHtml('edagit', 'http://127.0.0.1:19876');
fs.mkdirSync(path.dirname(iframeHtmlPath), { recursive: true });
fs.writeFileSync(iframeHtmlPath, standaloneHtml, 'utf8');
console.log(`Generated standalone extension UI: ${iframeHtmlPath}`);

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
