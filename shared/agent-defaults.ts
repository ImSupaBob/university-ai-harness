import type { AgentConfig, Budget } from "./contracts.js";

export const defaultBudget: Budget = { tokens: 4096, modelCalls: 6, toolCalls: 6, activeSeconds: 120, contextBytes: 65536 };
export const blankAgent: AgentConfig = { label: "New agent", description: "", instructions: "", routes: [], tools: [], skills: [], budget: defaultBudget };
