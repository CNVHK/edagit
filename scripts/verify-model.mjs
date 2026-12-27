import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const key = process.env.EDAGIT_LLM_API_KEY?.trim();
const model = process.env.EDAGIT_LLM_MODEL?.trim();
const provider = process.env.EDAGIT_LLM_PROVIDER?.trim();
const url = process.env.EDAGIT_LLM_BASE_URL?.trim();
if (!key || !model || !provider || !url) {
  console.error('请指定 EDAGIT_LLM_API_KEY、EDAGIT_LLM_BASE_URL、EDAGIT_LLM_PROVIDER、EDAGIT_LLM_MODEL。离线模式不计入模型验证。');
  process.exit(2);
}
if (!URL.canParse(url) || new URL(url).search || new URL(url).username || new URL(url).password || new URL(url).hash) {
  console.error('请使用不含凭据、查询参数或片段的服务地址。');
  process.exit(2);
}

const cli = 'dist/cli/index.js';
const args = ['explain', 'd61ff64', '0267ce6', '--project', 'projects/edagit_test', '--json'];
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const version = git('rev-parse', 'HEAD');
const cliSha256 = createHash('sha256').update(fs.readFileSync(cli)).digest('hex');
const startedAt = new Date();
const result = JSON.parse(execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8' }));
if (result.mode !== 'llm' || result.fallbackUsed) {
  console.error('未取得在线模型结果，本次不生成验证记录。');
  process.exit(1);
}

const record = {
  startedAt, elapsedMs: Date.now() - startedAt.getTime(), version, cliSha256, node: process.version,
  command: 'node ' + [cli, ...args].join(' '), provider, model, returnedModel: result.returnedModel ?? null,
  endpoint: new URL(url).origin,
  expected: '识别 R5–R8、4 条新增网络与 GND 变化，提示缺少 LCSC 料号并给出可操作的复查建议。',
  summary: result.summary, review: '待人工对照预期结果核验',
};
const json = JSON.stringify(record, null, 2);
if (json.includes(key)) {
  console.error('运行记录含敏感信息，已取消保存。');
  process.exit(1);
}
fs.mkdirSync('review-runs', { recursive: true });
const file = path.join(fs.mkdtempSync('review-runs/model-'), 'record.json');
fs.writeFileSync(file, json + '\n');
console.log('已收到模型输出，请人工复核内容和版本，确认脱敏后再分享。记录路径 ' + file);
