import fs from 'node:fs';
import YAML from 'yaml';
import { z } from 'zod';
import type { ComponentEntity, GuardPolicy, NetEntity } from '../types.js';

const ModuleRuleSchema = z.object({
  components: z.array(z.string()).optional(),
  nets: z.array(z.string()).optional(),
  sheets: z.array(z.string()).optional(),
});

const GuardPolicySchema = z.object({
  version: z.number().int().default(1),
  modules: z.record(z.string(), ModuleRuleSchema).default({}),
  lockedModules: z.array(z.string()).default([]),
  allowedModules: z.array(z.string()).optional(),
  checks: z
    .object({
      preventScopeViolation: z.boolean().default(true),
      preventNetDisconnect: z.boolean().default(true),
      preventDanglingNets: z.boolean().default(true),
      preventRuleDowngrade: z.boolean().default(true),
      requireBomMetadata: z.boolean().default(true),
      checkSchPcbSync: z.boolean().default(true),
      checkOutOfBoard: z.boolean().default(true),
      checkStackupChange: z.boolean().default(true),
      checkDecouplingRemoved: z.boolean().default(true),
      checkFootprintChange: z.boolean().default(true),
      checkLayerFlip: z.boolean().default(true),
      checkBomValuePartSync: z.boolean().default(true),
    })
    .default({}),
});

export interface LoadPolicyResult {
  policy?: GuardPolicy;
  error?: string;
}

export function loadGuardPolicy(policyPath: string): LoadPolicyResult {
  if (!fs.existsSync(policyPath)) {
    return { error: `Policy file not found: ${policyPath}` };
  }
  try {
    const raw = fs.readFileSync(policyPath, 'utf8');
    const parsed = YAML.parse(raw);
    const validated = GuardPolicySchema.safeParse(parsed ?? {});
    if (!validated.success) {
      return {
        error: `Invalid guard policy schema: ${validated.error.issues
          .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
          .join('; ')}`,
      };
    }
    return { policy: validated.data };
  } catch (err) {
    return {
      error: `Failed to parse policy YAML (${policyPath}): ${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  }
}

export function matchPattern(value: string, pattern: string): boolean {
  const trimmed = pattern.trim();
  // Range pattern like R1-R10
  const rangeMatch = /^([A-Za-z]+)(\d+)-([A-Za-z]+)?(\d+)$/.exec(trimmed);
  if (rangeMatch) {
    const prefix = rangeMatch[1]!;
    const start = Number(rangeMatch[2]!);
    const endPrefix = rangeMatch[3] ?? prefix;
    const end = Number(rangeMatch[4]!);
    if (prefix.toLowerCase() === endPrefix.toLowerCase()) {
      const valMatch = /^([A-Za-z]+)(\d+)$/.exec(value);
      if (valMatch && valMatch[1]!.toLowerCase() === prefix.toLowerCase()) {
        const num = Number(valMatch[2]!);
        return num >= Math.min(start, end) && num <= Math.max(start, end);
      }
      return false;
    }
  }
  // Wildcard pattern like MCU_* or R*
  const escaped = trimmed.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i').test(value);
}

export function resolveComponentModule(
  comp: ComponentEntity | undefined,
  policy: GuardPolicy,
): string | undefined {
  if (!comp) return undefined;
  if (comp.module && policy.modules[comp.module]) {
    return comp.module;
  }
  for (const [modName, rule] of Object.entries(policy.modules)) {
    if (rule.components?.some((pat) => matchPattern(comp.designator, pat))) {
      return modName;
    }
    if (comp.sheet && rule.sheets?.some((pat) => matchPattern(comp.sheet!, pat))) {
      return modName;
    }
  }
  return comp.module;
}

export function resolveNetModule(
  net: NetEntity | undefined,
  policy: GuardPolicy,
): string | undefined {
  if (!net) return undefined;
  if (net.module && policy.modules[net.module]) {
    return net.module;
  }
  for (const [modName, rule] of Object.entries(policy.modules)) {
    if (rule.nets?.some((pat) => matchPattern(net.name, pat))) {
      return modName;
    }
    if (net.sheet && rule.sheets?.some((pat) => matchPattern(net.sheet!, pat))) {
      return modName;
    }
  }
  return net.module;
}
