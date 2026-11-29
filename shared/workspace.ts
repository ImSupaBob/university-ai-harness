export const workspaceFileBytes = 2 * 1024 * 1024;
export const workspaceMaxBytes = 8 * 1024 * 1024;
export const workspaceMaxFiles = 500;

export type WorkspaceImage = { mime: string; data: string };
export type WorkspaceFile = { path: string; data: string; executable?: boolean };
export type WorkspaceEntry = { path: string; size: number; image: boolean };
