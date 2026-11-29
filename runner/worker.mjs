import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const root = "/workspace";
const maxBytes = 8 * 1024 * 1024;
const maxFile = 2 * 1024 * 1024;
const maxFiles = 500;
const maxOutput = 9500;
const watchdog = setTimeout(() => process.exit(124), 44000);

function pathFor(path) {
  const parts = path.split("/");
  if (path.length > 320 || parts.length > 32 || parts.some((part) =>
    !part || part === "." || part === ".." || Buffer.byteLength(part) > 255 || /[\\:\u0000-\u001f\u007f]/u.test(part))) {
    throw new Error("Invalid path.");
  }
  return join(root, path);
}

async function commandResult(command, cwd, timeout) {
  const child = spawn("/bin/bash", ["--noprofile", "--norc", "-c", command], {
    cwd,
    env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/tmp", LANG: "C.UTF-8", TERM: "dumb", PYTHONDONTWRITEBYTECODE: "1" },
    detached: true, stdio: ["ignore", "pipe", "pipe"],
  });
  const stdout = [];
  const stderr = [];
  let outBytes = 0;
  let errBytes = 0;
  let timedOut = false;
  const stop = () => {
    if (child.pid) {
      try { process.kill(-child.pid, "SIGKILL"); } catch {}
    }
  };
  child.stdout.on("data", (chunk) => {
    if (outBytes < maxOutput) stdout.push(chunk.subarray(0, maxOutput - outBytes));
    outBytes += chunk.length;
  });
  child.stderr.on("data", (chunk) => {
    if (errBytes < maxOutput) stderr.push(chunk.subarray(0, maxOutput - errBytes));
    errBytes += chunk.length;
  });
  child.on("exit", stop);
  const timer = setTimeout(() => { timedOut = true; stop(); }, timeout);
  try {
    const exitCode = await new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code) => resolve(code ?? (timedOut ? 124 : 1)));
    });
    return {
      exitCode, timedOut, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8"),
      ...(outBytes > maxOutput || errBytes > maxOutput ? { note: "Command output was truncated." } : {}),
    };
  } finally {
    clearTimeout(timer);
    stop();
  }
}

async function snapshot() {
  const files = [];
  let bytes = 0;
  let skipped = false;
  async function visit(parent) {
    for (const entry of await readdir(parent ? pathFor(parent) : root, { withFileTypes: true })) {
      const path = parent ? parent + "/" + entry.name : entry.name;
      const absolute = pathFor(path);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) {
        const handle = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const info = await handle.stat();
          if (!info.isFile() || info.size > maxFile || files.length >= maxFiles || bytes + info.size > maxBytes) throw new Error("Workspace limit.");
          const data = Buffer.alloc(info.size + 1);
          const { bytesRead } = await handle.read(data, 0, data.length, 0);
          if (bytesRead !== info.size) throw new Error("Workspace file changed during capture.");
          bytes += bytesRead;
          files.push({ path, data: data.subarray(0, bytesRead).toString("base64"), ...(info.mode & 0o100 ? { executable: true } : {}) });
        } finally {
          await handle.close();
        }
      } else skipped = true;
    }
  }
  await visit("");
  return { files, skipped };
}

try {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > Math.ceil(maxBytes * 4 / 3) + 524288) throw new Error("Input limit.");
    chunks.push(chunk);
  }
  const { files, command, cwd, timeout } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  for (const file of files) {
    const absolute = pathFor(file.path);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, Buffer.from(file.data, "base64"), { flag: "wx", mode: file.executable ? 0o700 : 0o600 });
  }
  const directory = cwd === "." ? root : pathFor(cwd);
  let result;
  try {
    if (!(await lstat(directory)).isDirectory()) throw new Error();
    result = await commandResult(command, directory, timeout);
  } catch {
    result = { exitCode: 1, timedOut: false, stdout: "", stderr: "Working directory is unavailable." };
  }
  if (result.timedOut) result.note = "Timed-out commands do not save project changes.";
  else {
    try {
      const { files: current, skipped } = await snapshot();
      result.files = current;
      if (skipped) result.note = [result.note, "Only regular files were saved."].filter(Boolean).join(" ");
    } catch {
      result.note = [result.note, "Project changes exceeded a file limit or could not be captured. The previous files were kept."].filter(Boolean).join(" ");
    }
  }
  process.stdout.write(JSON.stringify(result));
} finally {
  clearTimeout(watchdog);
}
