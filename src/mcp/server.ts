import readline from 'node:readline';
import { createCandidate } from './candidate.js';
import { parseEprj3Directory } from '../parser/eprj3.js';
import { diffCircuits } from '../diff/engine.js';
import { loadGuardPolicy } from '../guard/policy.js';
import { evaluateGuard } from '../guard/engine.js';
import { parseRollbackDomain, performScopedRollback, undoLastRollback } from '../rollback/engine.js';
import { createCheckpoint, resolveSnapshot } from '../vcs/git.js';
import { detectEasyEdaCli } from '../bridge/easyeda-cli.js';
import { explainHardwareDiff } from '../llm/explain.js';
import type { GuardPolicy, RollbackScope } from '../types.js';

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const point = { type: 'object', required: ['x', 'y'], additionalProperties: false,
  properties: { x: { type: 'number' }, y: { type: 'number' } } };
const TOOLS = [
  {
    name: 'eda_edit_candidate',
    description: 'Create a temporary checkpointed candidate from one PCB. Change resistor values or component origins in mil, using exact prior values. One edit per ref. Does not reroute or update BOM part numbers. Run eda_guard_check on the returned targetDir with projectDir=targetDir and base=checkpoint:before.',
    inputSchema: {
      type: 'object', required: ['projectDir', 'edits'],
      properties: {
        projectDir: { type: 'string' },
        edits: { type: 'array', minItems: 1, maxItems: 64, items: {
          oneOf: ['move', 'resistance'].map(op => ({
            type: 'object', additionalProperties: false, required: ['op', 'ref', 'from', 'to'],
            properties: { op: { const: op }, ref: { type: 'string' },
              from: op === 'move' ? point : { type: 'string' },
              to: op === 'move' ? point : { type: 'string' } },
          })),
        } },
      },
    },
  },
  {
    name: 'eda_project_summary',
    description: 'Inspect an EasyEDA Pro (.eprj3) project directory and return its components, nets, rules, and parse diagnostics.',
    inputSchema: {
      type: 'object',
      properties: {
        refs: { type: 'array', items: { type: 'string' }, description: 'Return only selected components and counts for large projects' },
        projectDir: { type: 'string', description: 'Path to .eprj3 project directory' },
      },
      required: ['projectDir'],
    },
  },
  {
    name: 'eda_checkpoint',
    description: 'Create a lightweight local checkpoint of an .eprj3 project before an AI Agent makes edits.',
    inputSchema: {
      type: 'object',
      properties: {
        projectDir: { type: 'string', description: 'Path to .eprj3 project directory' },
        name: { type: 'string', description: 'Optional checkpoint name' },
      },
      required: ['projectDir'],
    },
  },
  {
    name: 'eda_semantic_diff',
    description: 'Compute four-dimensional circuit semantic diff (components, nets, PCB, rules) between base and target snapshots (directories, checkpoint:<name>, or Git refs).',
    inputSchema: {
      type: 'object',
      properties: {
        base: { type: 'string', description: 'Base directory, checkpoint:<name>, or Git ref (e.g. HEAD)' },
        target: { type: 'string', description: 'Target directory or Git ref' },
        projectDir: { type: 'string', description: 'Project root used when resolving Git refs or checkpoints' },
      },
      required: ['base', 'target'],
    },
  },
  {
    name: 'eda_guard_check',
    description: 'Evaluate guardrail policy (locked modules, electrical integrity, rule downgrades, BOM hygiene) between base and target .eprj3 snapshots.',
    inputSchema: {
      type: 'object',
      properties: {
        base: { type: 'string', description: 'Base directory, checkpoint:<name>, or Git ref' },
        target: { type: 'string', description: 'Target directory' },
        policyPath: { type: 'string', description: 'Path to eda-guard.yaml policy file' },
        projectDir: { type: 'string', description: 'Project root for resolving refs/checkpoints' },
      },
      required: ['base', 'target', 'policyPath'],
    },
  },
  {
    name: 'eda_scoped_rollback',
    description: 'Perform surgical scoped rollback on target .eprj3 directory (by module, components, nets, or rules) without reverting valid edits in other modules.',
    inputSchema: {
      type: 'object',
      properties: {
        base: { type: 'string', description: 'Base directory, checkpoint:<name>, or Git ref to restore from' },
        targetDir: { type: 'string', description: 'Target .eprj3 directory on disk to mutate' },
        policyPath: { type: 'string', description: 'Optional path to eda-guard.yaml (required when rolling back by module)' },
        module: { type: 'string', description: 'Module name to rollback (e.g. mcu)' },
        components: { type: 'array', items: { type: 'string' }, description: 'Designators to rollback' },
        nets: { type: 'array', items: { type: 'string' }, description: 'Net names to rollback' },
        rules: { type: 'boolean', description: 'Whether to rollback .ecfg design rules' },
        domain: { type: 'string', enum: ['all', 'sch', 'pcb'], description: 'Limit component and net changes to a document domain.' },
        dryRun: { type: 'boolean', description: 'Preview rollback without writing files' },
      },
      required: ['base', 'targetDir'],
    },
  },
  {
    name: 'eda_undo_rollback',
    description: 'Undo the most recent scoped rollback on target .eprj3 directory (or a specific undoId), re-applying entities with ascending V3 tickets.',
    inputSchema: {
      type: 'object',
      properties: {
        targetDir: { type: 'string', description: 'Target .eprj3 project directory' },
        undoId: { type: 'string', description: 'Optional specific undoId to revert' },
        dryRun: { type: 'boolean', description: 'Preview undo without writing files' },
      },
      required: ['targetDir'],
    },
  },
  {
    name: 'eda_explain_diff',
    description: 'Generate an engineer-readable review summary for a semantic diff using an OpenAI-compatible LLM (via EDAGIT_LLM_* env vars) with automatic deterministic fallback when offline or unconfigured.',
    inputSchema: {
      type: 'object',
      properties: {
        base: { type: 'string', description: 'Base directory, checkpoint:<name>, or Git ref' },
        target: { type: 'string', description: 'Target directory or Git ref' },
        projectDir: { type: 'string', description: 'Project root used when resolving Git refs or checkpoints' },
        policyPath: { type: 'string', description: 'Optional path to eda-guard.yaml policy file' },
        model: { type: 'string', description: 'Optional model name override' },
        baseUrl: { type: 'string', description: 'Optional OpenAI-compatible base URL override' },
        provider: { type: 'string', description: 'Optional provider display label' },
        offline: { type: 'boolean', description: 'Force offline deterministic rule explanation' },
      },
      required: ['base', 'target'],
    },
  },
];

async function handleToolCall(name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === 'eda_edit_candidate') {
    if (typeof args.projectDir !== 'string' || !args.projectDir) throw new Error('projectDir is required');
    return createCandidate(args.projectDir, args.edits);
  }
  if (name === 'eda_project_summary') {
    const projectDir = String(args.projectDir ?? '.');
    const ir = parseEprj3Directory(projectDir);
    const selected = Array.isArray(args.refs) ? new Set(args.refs.map(String)) : undefined;
    return {
      projectName: ir.projectName,
      componentCount: ir.components.size,
      netCount: ir.nets.size,
      ruleCount: ir.rules.size,
      components: [...ir.components.values()].filter(c => !selected || selected.has(c.designator)),
      nets: selected ? undefined : [...ir.nets.values()],
      rules: selected ? undefined : [...ir.rules.values()],
      diagnostics: ir.diagnostics,
      easyedaCli: selected ? undefined : detectEasyEdaCli(),
    };
  }

  if (name === 'eda_checkpoint') {
    const projectDir = String(args.projectDir ?? '.');
    const cpName = typeof args.name === 'string' ? args.name : undefined;
    return createCheckpoint(projectDir, cpName);
  }

  if (name === 'eda_semantic_diff') {
    const projectDir = typeof args.projectDir === 'string' ? args.projectDir : '.';
    const baseSnap = resolveSnapshot(String(args.base), projectDir);
    const targetSnap = resolveSnapshot(String(args.target), projectDir);
    try {
      const baseIR = parseEprj3Directory(baseSnap.dir);
      const targetIR = parseEprj3Directory(targetSnap.dir);
      return diffCircuits(baseIR, targetIR, {
        baseLabel: baseSnap.label,
        targetLabel: targetSnap.label,
      });
    } finally {
      baseSnap.cleanup();
      targetSnap.cleanup();
    }
  }

  if (name === 'eda_guard_check') {
    const projectDir = typeof args.projectDir === 'string' ? args.projectDir : String(args.target ?? '.');
    const loaded = loadGuardPolicy(String(args.policyPath));
    if (!loaded.policy) {
      return { passed: false, error: loaded.error };
    }
    const baseSnap = resolveSnapshot(String(args.base), projectDir);
    const targetSnap = resolveSnapshot(String(args.target), projectDir);
    try {
      const baseIR = parseEprj3Directory(baseSnap.dir);
      const targetIR = parseEprj3Directory(targetSnap.dir);
      return evaluateGuard(baseIR, targetIR, loaded.policy, {
        baseRefLabel: baseSnap.label,
        targetRefLabel: targetSnap.label,
      });
    } finally {
      baseSnap.cleanup();
      targetSnap.cleanup();
    }
  }

  if (name === 'eda_scoped_rollback') {
    const targetDir = String(args.targetDir);
    let policy: GuardPolicy | undefined;
    if (typeof args.policyPath === 'string') {
      const loaded = loadGuardPolicy(args.policyPath);
      if (!loaded.policy) {
        throw new Error(loaded.error);
      }
      policy = loaded.policy;
    }
    const baseSnap = resolveSnapshot(String(args.base), targetDir);
    try {
      const baseIR = parseEprj3Directory(baseSnap.dir);
      const targetIR = parseEprj3Directory(targetDir);
      const scope: RollbackScope = {
        module: typeof args.module === 'string' ? args.module : undefined,
        components: Array.isArray(args.components) ? args.components.map(String) : undefined,
        nets: Array.isArray(args.nets) ? args.nets.map(String) : undefined,
        rules: Boolean(args.rules),
        domain: parseRollbackDomain(args.domain),
      };
      return performScopedRollback(baseIR, targetIR, scope, {
        policy,
        dryRun: Boolean(args.dryRun),
      });
    } finally {
      baseSnap.cleanup();
    }
  }

  if (name === 'eda_undo_rollback') {
    return undoLastRollback(String(args.targetDir), {
      undoId: typeof args.undoId === 'string' ? args.undoId : undefined,
      dryRun: Boolean(args.dryRun),
    });
  }

  if (name === 'eda_explain_diff') {
    const projectDir = typeof args.projectDir === 'string' ? args.projectDir : '.';
    let policy: GuardPolicy | undefined;
    if (typeof args.policyPath === 'string') {
      const loaded = loadGuardPolicy(args.policyPath);
      if (!loaded.policy) {
        return { error: loaded.error };
      }
      policy = loaded.policy;
    }
    const baseSnap = resolveSnapshot(String(args.base), projectDir);
    const targetSnap = resolveSnapshot(String(args.target), projectDir);
    try {
      const baseIR = parseEprj3Directory(baseSnap.dir);
      const targetIR = parseEprj3Directory(targetSnap.dir);
      const diff = diffCircuits(baseIR, targetIR, {
        baseLabel: baseSnap.label,
        targetLabel: targetSnap.label,
      });
      const guard = policy
        ? evaluateGuard(baseIR, targetIR, policy, {
            baseRefLabel: baseSnap.label,
            targetRefLabel: targetSnap.label,
          })
        : undefined;
      return await explainHardwareDiff(diff, guard, {
        model: typeof args.model === 'string' ? args.model : undefined,
        baseUrl: typeof args.baseUrl === 'string' ? args.baseUrl : undefined,
        provider: typeof args.provider === 'string' ? args.provider : undefined,
        offline: Boolean(args.offline),
      });
    } finally {
      baseSnap.cleanup();
      targetSnap.cleanup();
    }
  }

  throw new Error(`Unknown MCP tool: ${name}`);
}

/**
 * Start a standard JSON-RPC 2.0 MCP Server over stdio (newline-delimited JSON).
 */
export function startMcpStdioServer(): void {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  const send = (msg: Record<string, unknown>) => {
    process.stdout.write(`${JSON.stringify(msg)}\n`);
  };

  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let req: JsonRpcRequest;
    try {
      req = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      return;
    }

    if (req.method === 'notifications/initialized') {
      return;
    }

    try {
      if (req.method === 'initialize') {
        send({
          jsonrpc: '2.0',
          id: req.id ?? null,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'edagit-mcp', version: '0.3.0' },
          },
        });
      } else if (req.method === 'tools/list') {
        send({
          jsonrpc: '2.0',
          id: req.id ?? null,
          result: { tools: TOOLS },
        });
      } else if (req.method === 'tools/call') {
        const params = req.params ?? {};
        const toolName = String(params.name ?? '');
        const toolArgs = (params.arguments as Record<string, unknown>) ?? {};
        const output = await handleToolCall(toolName, toolArgs);
        send({
          jsonrpc: '2.0',
          id: req.id ?? null,
          result: {
            content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
          },
        });
      } else if (req.id !== undefined) {
        send({
          jsonrpc: '2.0',
          id: req.id,
          error: { code: -32601, message: `Method not found: ${req.method}` },
        });
      }
    } catch (err) {
      if (req.id !== undefined) {
        send({
          jsonrpc: '2.0',
          id: req.id,
          error: {
            code: -32000,
            message: err instanceof Error ? err.message : String(err),
          },
        });
      }
    }
  });
}
