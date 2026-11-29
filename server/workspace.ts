import { Buffer } from "node:buffer";
import { z } from "zod";
import { workspaceFileBytes, workspaceMaxBytes, workspaceMaxFiles, type WorkspaceFile, type WorkspaceImage } from "../shared/workspace.js";
import { id, type Account } from "../shared/contracts.js";
import { json, transaction, type Database } from "./db.js";
import { HttpError, invalid, missing } from "./http-errors.js";
import type { BashRunner } from "./workspace-bash.js";

const schema = (properties: Record<string, unknown>, required: string[]) => ({ type: "object", properties, required, additionalProperties: false });
const pathSchema = { type: "string", minLength: 1, maxLength: 320, description: "Path relative to this conversation's project, using forward slashes." };
const textSchema = { type: "string", maxLength: 12000 };
export const workspaceTools = {
  read: { label: "read", description: "Read a UTF-8 project file by line range, or view a PNG, JPEG, GIF, or WebP image.", readOnly: true, schema: schema({
    path: pathSchema, start_line: { type: "integer", minimum: 1 }, lines: { type: "integer", minimum: 1, maximum: 250 },
  }, ["path"]) },
  bash: { label: "bash", description: "Run a Bash command in the project sandbox. Use it to search files, run code, tests, builds, or local Git commands. Network is disabled.", readOnly: false, schema: schema({
    command: { type: "string", minLength: 1, maxLength: 6000 }, cwd: pathSchema,
    timeout_ms: { type: "integer", minimum: 100, maximum: 30000 },
  }, ["command"]) },
  edit: { label: "edit", description: "Replace one exact, unique piece of text in an existing UTF-8 project file. Read the file first.", readOnly: false, schema: schema({
    path: pathSchema, old_text: { ...textSchema, minLength: 1 }, new_text: textSchema,
  }, ["path", "old_text", "new_text"]) },
  write: { label: "write", description: "Create a project file or replace its entire contents with UTF-8 text. Creates missing parent directories.", readOnly: false, schema: schema({
    path: pathSchema, content: textSchema,
  }, ["path", "content"]) },
} as const;

export type WorkspaceTool = keyof typeof workspaceTools;
export function workspaceTool(key: string) {
  if (!key.startsWith("builtin:")) return;
  const name = key.slice(8);
  if (Object.hasOwn(workspaceTools, name)) return name as WorkspaceTool;
}

export function projectPath(input: string) {
  const parts = input.split("/");
  if (input.length > 320 || parts.length > 32 || parts.some((part) =>
    !part || part === "." || part === ".." || Buffer.byteLength(part) > 255 || /[\\:\u0000-\u001f\u007f]/u.test(part))) {
    throw invalid("Use a path inside the project, for example src/main.js.");
  }
  return parts.join("/");
}

export function imageType(bytes: Buffer) {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
  if (bytes.length >= 12 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 13 && /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString("ascii"))) return "image/gif";
  if (bytes.length >= 16 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
}

const base64 = z.base64().or(z.literal(""));
const fileSpec = z.object({
  path: z.string().max(320),
  data: base64,
  executable: z.boolean().optional(),
});
const uploaded = z.array(fileSpec.omit({ executable: true })).min(1).max(80);

export function checkedFiles(input: unknown) {
  const files = z.array(fileSpec).max(workspaceMaxFiles).parse(input);
  const paths = new Set<string>();
  let total = 0;
  for (const file of files) {
    file.path = projectPath(file.path);
    const size = Buffer.from(file.data, "base64").byteLength;
    total += size;
    if (size > workspaceFileBytes || total > workspaceMaxBytes) throw invalid("The project limit is 8 MB total and 2 MB per file.");
    if (paths.has(file.path)) throw invalid("A project path occurs more than once.");
    paths.add(file.path);
  }
  for (const path of paths) {
    for (let end = path.indexOf("/"); end >= 0; end = path.indexOf("/", end + 1)) {
      if (paths.has(path.slice(0, end))) throw invalid("A file already occupies a project directory path.");
    }
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

function fileText(data: Buffer) {
  try {
    if (data.includes(0)) throw new Error("binary");
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    throw invalid("This file needs UTF-8 text or a supported raster image.");
  }
}

function upsert(files: WorkspaceFile[], changes: WorkspaceFile[]) {
  const result = new Map(files.map((file) => [file.path, file]));
  for (const file of changes) result.set(file.path, file);
  return checkedFiles([...result.values()]);
}

export class Workspace {
  constructor(private db: Database, public readonly bash?: BashRunner) {}

  private async files(conversation: string) {
    const { rows: [row] } = await this.db.query<{ files: WorkspaceFile[] }>("SELECT files FROM workspaces WHERE conversation_id=$1", [conversation]);
    return row?.files ?? [];
  }

  async list(user: Account, conversation: string) {
    await this.assertOwner(user, conversation);
    return (await this.files(conversation)).map((file) => {
      const bytes = Buffer.from(file.data, "base64");
      return { path: file.path, size: bytes.length, image: !!imageType(bytes) };
    });
  }

  async download(user: Account, conversation: string, input: unknown) {
    await this.assertOwner(user, conversation);
    const path = projectPath(z.string().parse(input));
    const file = (await this.files(conversation)).find((entry) => entry.path === path);
    if (!file) throw missing("Project file not found.");
    const bytes = Buffer.from(file.data, "base64");
    return { path, bytes, mime: imageType(bytes) };
  }

  private async assertOwner(user: Account, conversation: string) {
    const found = await this.db.query("SELECT 1 FROM conversations WHERE id=$1 AND owner_id=$2", [id.parse(conversation), user.id]);
    if (!found.rowCount) throw missing("Conversation not found.");
  }

  async upload(user: Account, conversation: string, input: unknown) {
    const changes = checkedFiles(uploaded.parse(input));
    await transaction(this.db, async (client) => {
      const found = await client.query("SELECT 1 FROM conversations WHERE id=$1 AND owner_id=$2 FOR UPDATE", [id.parse(conversation), user.id]);
      if (!found.rowCount) throw missing("Conversation not found.");
      const busy = await client.query("SELECT 1 FROM runs WHERE conversation_id=$1 AND status IN ('queued','running','waiting')", [conversation]);
      if (busy.rowCount) throw new HttpError(409, "run_in_progress", "Wait for the current run or stop it before adding files.");
      const { rows: [row] } = await client.query<{ files: WorkspaceFile[] }>("SELECT files FROM workspaces WHERE conversation_id=$1", [conversation]);
      const files = upsert(row?.files ?? [], changes);
      await client.query("INSERT INTO workspaces VALUES($1,$2) ON CONFLICT(conversation_id) DO UPDATE SET files=excluded.files", [conversation, json(files)]);
    });
    return this.list(user, conversation);
  }

  async run(name: WorkspaceTool, runId: string, conversation: string, args: Record<string, unknown>, signal: AbortSignal): Promise<{ text: string; image?: WorkspaceImage }> {
    signal.throwIfAborted();
    const files = await this.files(conversation);
    if (name === "bash") {
      if (!this.bash) throw invalid("The administrator must configure a Bash runner.");
      const cwd = typeof args.cwd === "string" && args.cwd !== "." ? projectPath(args.cwd) : ".";
      const result = await this.bash.run(files, String(args.command), cwd, Number(args.timeout_ms ?? 15000), signal);
      if (result.files) await this.commit(runId, conversation, checkedFiles(result.files), signal);
      const code = result.timedOut ? "Command timed out." : "Exit code " + result.exitCode + ".";
      return { text: [code, result.stdout ? "stdout:\n" + result.stdout : "", result.stderr ? "stderr:\n" + result.stderr : "",
        result.note ?? ""].filter(Boolean).join("\n") };
    }

    const path = projectPath(String(args.path));
    const file = files.find((entry) => entry.path === path);
    if (name === "read") {
      if (!file) throw missing("Project file not found.");
      const bytes = Buffer.from(file.data, "base64");
      const mime = imageType(bytes);
      if (mime) return {
        text: path + " (" + mime + ", " + bytes.length + " bytes). Image is available in Workspace.",
        ...(bytes.length <= 524288 ? { image: { mime, data: file.data } } : {}),
      };
      const lines = fileText(bytes).split(/\r?\n/);
      const start = Number(args.start_line ?? 1);
      const slice = lines.slice(start - 1, start - 1 + Number(args.lines ?? 120));
      return { text: path + " (" + lines.length + " lines)\n" + slice.map((line, i) => (start + i) + "\t" + line).join("\n") };
    }

    let value = String(args.content ?? "");
    if (name === "edit") {
      if (!file) throw missing("Project file not found.");
      const text = fileText(Buffer.from(file.data, "base64"));
      const old = String(args.old_text);
      const start = text.indexOf(old);
      if (start < 0) throw invalid("The exact text was not found. Read the latest file and retry.");
      if (text.indexOf(old, start + 1) >= 0) throw invalid("The text occurs more than once. Include more surrounding text.");
      value = text.slice(0, start) + String(args.new_text) + text.slice(start + old.length);
    }
    await this.commit(runId, conversation, upsert(files, [{ path, data: Buffer.from(value).toString("base64"), ...(file?.executable ? { executable: true } : {}) }]), signal);
    return { text: (name === "edit" ? "Edited " : file ? "Replaced " : "Created ") + path + "." };
  }

  private async commit(run: string, conversation: string, files: WorkspaceFile[], signal: AbortSignal) {
    await transaction(this.db, async (client) => {
      await client.query("SELECT 1 FROM conversations WHERE id=$1 FOR KEY SHARE", [conversation]);
      const active = await client.query("SELECT 1 FROM runs WHERE id=$1 AND conversation_id=$2 AND status='running' FOR UPDATE", [run, conversation]);
      signal.throwIfAborted();
      if (!active.rowCount) throw new HttpError(409, "run_closed", "The run ended before its project changes could be saved.");
      await client.query("INSERT INTO workspaces VALUES($1,$2) ON CONFLICT(conversation_id) DO UPDATE SET files=excluded.files", [conversation, json(files)]);
    });
  }
}
