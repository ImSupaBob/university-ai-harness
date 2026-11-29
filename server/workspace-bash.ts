import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { workspaceMaxBytes, type WorkspaceFile } from "../shared/workspace.js";
import { checkedFiles, projectPath } from "./workspace.js";
import { HttpError } from "./http-errors.js";

export const bashPayloadBytes = Math.ceil(workspaceMaxBytes * 4 / 3) + 524288;
export const bashRequest = z.object({
  files: z.unknown(),
  command: z.string().min(1).max(6000).refine((command) => !!command.trim()),
  cwd: z.string().max(320),
  timeout: z.number().int().min(100).max(30000),
});
const bashResult = z.object({
  exitCode: z.number().int(),
  timedOut: z.boolean(),
  stdout: z.string().max(18000),
  stderr: z.string().max(18000),
  note: z.string().max(1000).optional(),
  files: z.unknown().optional(),
});
type BashResult = z.infer<typeof bashResult>;

export interface BashRunner {
  run(files: WorkspaceFile[], command: string, cwd: string, timeout: number, signal: AbortSignal): Promise<BashResult>;
}

const unavailable = () => new HttpError(503, "bash_unavailable", "The Bash sandbox could not be started.");

export class DockerBashRunner implements BashRunner {
  constructor(private image: string) {
    if (!/^[\w][\w./:@-]{0,199}$/.test(image)) throw new Error("Invalid WORKSPACE_BASH_IMAGE.");
  }

  async run(files: WorkspaceFile[], command: string, cwd: string, timeout: number, signal: AbortSignal): Promise<BashResult> {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeout + 15000)]);
    deadline.throwIfAborted();
    const name = "agent-workspace-" + randomUUID();
    const arguments_ = [
      "run", "--name", name, "--rm", "--interactive", "--init", "--pull", "never",
      "--network", "none", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
      "--memory", "384m", "--memory-swap", "384m", "--cpus", "1", "--pids-limit", "64", "--ulimit", "nofile=256:256",
      "--log-driver", "none", "--user", "1000:1000", "--workdir", "/workspace",
      "--tmpfs", "/workspace:rw,exec,nosuid,nodev,size=64m,uid=1000,gid=1000,mode=0700",
      "--tmpfs", "/tmp:rw,exec,nosuid,nodev,size=32m,uid=1000,gid=1000,mode=0700",
      this.image,
    ];
    const child = spawn("docker", arguments_, { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    const cleanup = () => {
      child.kill();
      const removal = spawn("docker", ["rm", "--force", name], { windowsHide: true, stdio: "ignore" });
      removal.on("error", () => {});
      removal.unref();
    };
    deadline.addEventListener("abort", cleanup, { once: true });
    try {
      const payload = JSON.stringify({ files, command, cwd, timeout });
      const result = await new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        child.on("error", () => reject(unavailable()));
        child.stdout.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size <= bashPayloadBytes) chunks.push(chunk);
          else { cleanup(); reject(unavailable()); }
        });
        child.on("close", (code) => {
          if (deadline.aborted) reject(deadline.reason);
          else if (code !== 0) reject(unavailable());
          else resolve(Buffer.concat(chunks));
        });
        child.stdin.on("error", () => {});
        child.stdin.end(payload);
        if (deadline.aborted) cleanup();
      });
      return bashResult.parse(JSON.parse(result.toString("utf8")));
    } finally {
      deadline.removeEventListener("abort", cleanup);
    }
  }
}

export function bashRunnerFromEnvironment(): BashRunner | undefined {
  const configured = process.env.WORKSPACE_BASH_URL;
  if (configured) {
    const url = new URL(configured);
    const token = process.env.WORKSPACE_BASH_TOKEN;
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.hash || url.search || !token || token.length < 24) {
      throw new Error("Configure an HTTP(S) WORKSPACE_BASH_URL and a WORKSPACE_BASH_TOKEN of at least 24 characters.");
    }
    return {
      async run(files, command, cwd, timeout, signal) {
        const response = await fetch(url.href, {
          method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(timeout + 17000)]),
          headers: { "content-type": "application/json", authorization: "Bearer " + token },
          body: JSON.stringify({ files, command, cwd, timeout }),
        });
        if (!response.ok || !response.body) { await response.body?.cancel(); throw unavailable(); }
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > bashPayloadBytes) throw unavailable();
            chunks.push(value);
          }
          return bashResult.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } finally {
          await reader.cancel().catch(() => {});
        }
      },
    };
  }
  if (process.env.WORKSPACE_BASH_IMAGE) return new DockerBashRunner(process.env.WORKSPACE_BASH_IMAGE);
}

export function parseBashRequest(body: unknown) {
  const value = bashRequest.parse(body);
  return { ...value, cwd: value.cwd === "." ? "." : projectPath(value.cwd), files: checkedFiles(value.files) };
}
