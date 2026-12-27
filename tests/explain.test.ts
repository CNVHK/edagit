import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  diffCircuits,
  explainHardwareDiff,
  getLlmProviderStatus,
  parseEprj3Directory,
  resolveSnapshot,
} from '../src/index.js';

const REAL_SAMPLE_DIR = path.resolve('projects/edagit_test');
const openServers: http.Server[] = [];

afterEach(async () => {
  while (openServers.length > 0) {
    const s = openServers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
});

describe('Multi-Model Explain & Deterministic Fallback', () => {
  it('generates deterministic engineering review summary offline with zero API key', async () => {
    const baseSnap = resolveSnapshot('d61ff64', REAL_SAMPLE_DIR);
    try {
      const baseIR = parseEprj3Directory(baseSnap.dir);
      const targetIR = parseEprj3Directory(REAL_SAMPLE_DIR);
      const diff = diffCircuits(baseIR, targetIR, { baseLabel: 'd61ff64', targetLabel: 'WORKTREE' });

      const res = await explainHardwareDiff(diff, undefined, { apiKey: '', offline: true });
      expect(res.mode).toBe('deterministic');
      expect(res.fallbackUsed).toBe(false);
      expect(res.summary).toContain('工程变更摘要');
      expect(res.summary).toContain('deterministic-v1');
      expect(res.promptChars).toBeGreaterThan(50);
    } finally {
      baseSnap.cleanup();
    }
  });

  it('calls any OpenAI-compatible provider via baseUrl/model override and degrades gracefully on failing model', async () => {
    let capturedAuth = '';
    let capturedModel = '';

    const mockServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        capturedAuth = String(req.headers.authorization ?? '');
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model?: string };
        capturedModel = body.model ?? '';
        if (capturedModel === 'invalid-model-xyz') {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: capturedAuth } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: 'test-model-revision',
            choices: [
              {
                message: {
                  content: '本次改版新增了上拉电阻与走线，建议在嘉立创 EDA 中复跑 DRC 后提交。',
                },
              },
            ],
          }),
        );
      });
    });
    openServers.push(mockServer);
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockServer.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected TCP address');
    const mockBaseUrl = `http://127.0.0.1:${addr.port}/v1`;

    const ir = parseEprj3Directory(REAL_SAMPLE_DIR);
    const diff = diffCircuits(ir, ir, { baseLabel: 'HEAD', targetLabel: 'WORKTREE' });

    // 1. Valid provider call
    const okRes = await explainHardwareDiff(diff, undefined, {
      apiKey: 'test-key-never-logged',
      baseUrl: mockBaseUrl,
      model: 'deepseek-chat',
      provider: 'DeepSeek',
    });
    expect(okRes.mode).toBe('llm');
    expect(okRes.returnedModel).toBe('test-model-revision');
    expect(okRes.fallbackUsed).toBe(false);
    expect(capturedAuth).toBe('Bearer test-key-never-logged');
    expect(capturedModel).toBe('deepseek-chat');
    expect(okRes.summary).toContain('[解释来源: DeepSeek / deepseek-chat]');

    // 2. Switching to an unavailable/invalid model automatically falls back without throwing
    const degraded = await explainHardwareDiff(diff, undefined, {
      apiKey: 'test-key-never-logged',
      baseUrl: mockBaseUrl,
      model: 'invalid-model-xyz',
      provider: 'MockProvider',
    });
    expect(degraded.mode).toBe('deterministic');
    expect(degraded.fallbackUsed).toBe(true);
    expect(degraded.fallbackReason).toContain('HTTP 404');
    expect(JSON.stringify(degraded)).not.toContain('test-key-never-logged');
    expect(degraded.summary).toContain('已安全降级为确定性规则审查');

    // 3. Provider status never exposes API key
    const st = getLlmProviderStatus({
      apiKey: 'secret-token',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
    });
    expect(st.configured).toBe(true);
    expect(st.provider).toBe('DeepSeek');
    expect(JSON.stringify(st)).not.toContain('secret-token');
  });
});
