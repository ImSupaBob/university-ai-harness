import { useEffect, useState, type ChangeEvent } from "react";
import { workspaceFileBytes, workspaceMaxBytes, type WorkspaceEntry } from "../shared/workspace";
import { api, errorText } from "./api";
import { Notice } from "./ui";

function encode(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read " + file.name));
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.readAsDataURL(file);
  });
}

export function WorkspacePanel({ conversationId, live, revision }: { conversationId: string; live: boolean; revision: unknown }) {
  const [files, setFiles] = useState<WorkspaceEntry[]>([]);
  const [preview, setPreview] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const base = "/conversations/" + conversationId + "/workspace";
  const url = (path: string, inline = false) => "/api" + base + "/file?" + new URLSearchParams({
    path, ...(inline ? { preview: "true" } : {}),
  });

  useEffect(() => {
    let active = true;
    void api<WorkspaceEntry[]>(base).then((entries) => {
      if (!active) return;
      setFiles(entries);
      setPreview((path) => entries.some((entry) => entry.path === path && entry.image) ? path : "");
    }).catch((failure) => { if (active) setError(errorText(failure)); });
    return () => { active = false; };
  }, [base, revision]);

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    if (!selected.length) return;
    setBusy(true);
    setError("");
    try {
      if (selected.length > 80 || selected.some((file) => file.size > workspaceFileBytes) ||
        selected.reduce((total, file) => total + file.size, 0) > workspaceMaxBytes) {
        throw new Error("Upload up to 80 files, 2 MB per file and 8 MB per workspace.");
      }
      const payload = await Promise.all(selected.map(async (file) => ({
        path: file.webkitRelativePath || file.name,
        data: await encode(file),
      })));
      setFiles(await api<WorkspaceEntry[]>(base, "POST", payload));
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return <details className="workspace">
    <summary>Workspace{files.length > 0 && " (" + files.length + ")"}</summary>
    {error && <Notice kind="error">{error}</Notice>}
    {busy && <Notice>Uploading files…</Notice>}
    <div className="fields-grid">
      <label className="field"><span>Add files</span><input type="file" multiple disabled={live || busy} onChange={(event) => void upload(event)} /></label>
      <label className="field"><span>Add a folder</span><input type="file" {...{ webkitdirectory: "" }} multiple disabled={live || busy} onChange={(event) => void upload(event)} /></label>
    </div>
    {!files.length && <p className="muted">Project files appear here as you upload or create them.</p>}
    {files.length > 0 && <ul className="settings-list">{files.map((file) => <li className="setting" key={file.path}>
      <div><strong>{file.path}</strong><small>{file.size.toLocaleString()} bytes</small></div>
      <div className="actions">
        {file.image && <button type="button" aria-expanded={preview === file.path} onClick={() => setPreview(preview === file.path ? "" : file.path)}>{preview === file.path ? "Hide image" : "Preview"}</button>}
        <a href={url(file.path)} aria-label={"Download " + file.path}>Download</a>
      </div>
    </li>)}</ul>}
    {preview && <figure><img src={url(preview, true)} alt={preview} /><figcaption>{preview}</figcaption></figure>}
  </details>;
}
