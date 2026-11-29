import { z } from "zod";

export const id = z.uuid();
export const label = z.string().trim().min(1).max(100);
export const email = z.email().max(254).transform((s) => s.toLowerCase());
export const password = z.string().min(12).max(128);
export const credentials = z.object({ email, password: z.string().min(1).max(128) });
export const decision = z.enum(["allow", "approval", "deny"]);
export const toolKey = z.string().regex(/^[\w:.-]{1,240}$/);
export const budgets = z.object({
  tokens: z.number().int().min(1).max(4096),
  modelCalls: z.number().int().min(1).max(6),
  toolCalls: z.number().int().min(0).max(6),
  activeSeconds: z.number().int().min(5).max(120),
  contextBytes: z.number().int().min(4096).max(131072),
});
export type Budget = z.infer<typeof budgets>;
export const defaultBudget: Budget = { tokens: 4096, modelCalls: 6, toolCalls: 6, activeSeconds: 120, contextBytes: 65536 };
export const agentConfig = z.object({
  label,
  description: z.string().trim().max(280),
  instructions: z.string().trim().max(20000),
  routes: z.array(id).max(8),
  tools: z.array(z.object({ key: toolKey, policy: decision.optional() })).max(24),
  skills: z.array(id).max(16),
  budget: budgets,
});
export type AgentConfig = z.infer<typeof agentConfig>;
export const blankAgent: AgentConfig = { label: "New agent", description: "", instructions: "", routes: [], tools: [], skills: [], budget: defaultBudget };
export const accessSpec = z.object({ mode: z.enum(["all", "selected"]), userIds: z.array(id).max(1000) });
export const modelSpec = z.object({
  label,
  connection: z.string().min(1).max(100),
  name: z.string().trim().min(1).max(200),
  supportsTools: z.boolean(),
  supportsImages: z.boolean().optional(),
  includeUsage: z.boolean(),
  tokenField: z.enum(["max_tokens", "max_completion_tokens"]),
  maxOutput: z.number().int().min(1).max(4096),
});
export type ModelSpec = z.infer<typeof modelSpec>;
export type ModelProfile = ModelSpec & { id: string; enabled: boolean };
export type Policy = z.infer<typeof decision>;
export type Account = { id: string; email: string; role: "admin" | "user"; active: boolean; invited?: boolean };
export type ToolSummary = { key: string; label: string; description: string; policy: Policy; readOnly: boolean; enabled: boolean };
export type SkillSummary = { id: string; name: string; description: string; revision: number; created_at: string };
export type CatalogAgent = { id: string; label: string; description: string };
export type RunStatus = "queued" | "running" | "waiting" | "completed" | "failed" | "cancelled" | "interrupted";
export type PendingApproval = { id: string; tool: string; key: string; args: unknown; expiresAt: string };
export type RunEvent = { seq: string; type: string; data: Record<string, unknown> };
