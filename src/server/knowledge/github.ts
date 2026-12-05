import {
  extractDocument,
  fileTypeFromName,
  IngestionError,
  isTextType,
  sectionsToMarkdown,
  type ExtractedSection
} from "@/server/knowledge/extract";

/*
 * GitHub learning materials (Phase 3). A teacher links a PUBLIC repository, folder or file; ERA pins the commit,
 * reads the supported text files (Markdown, text, notebooks, code) at that commit and stores their text. Nothing is
 * cloned or executed. Only github.com links are accepted, and every request goes to the fixed GitHub API / raw hosts.
 */

export type GithubSource = { owner: string; repo: string; ref: string | null; path: string };
export type GithubSnapshot = {
  url: string;
  ref: string;
  commit: string;
  files: { path: string; size: number }[];
  text: string;
  bytes: number;
};

const MAX_FILES = 40;
const MAX_TOTAL_BYTES = 2 * 1024 * 1024;
const MAX_FILE_BYTES = 500 * 1024;
const TIMEOUT_MS = 15_000;

const NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const REF = /^[A-Za-z0-9_.\/-]{1,200}$/;

function apiBase() {
  return (process.env.ERA_GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, "");
}
function rawBase() {
  return (process.env.ERA_GITHUB_RAW_URL || "https://raw.githubusercontent.com").replace(/\/+$/, "");
}

function encodePath(path: string) {
  return path.split("/").filter(Boolean).map(encodeURIComponent).join("/");
}

/** https://github.com/{owner}/{repo}[/(tree|blob)/{ref}[/{path}]] → parts. Anything else is rejected. */
export function parseGithubUrl(input: string): GithubSource {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new IngestionError("github-invalid-url");
  }
  if (url.protocol !== "https:" || !["github.com", "www.github.com"].includes(url.hostname.toLowerCase()) || url.port || url.username || url.password) {
    throw new IngestionError("github-invalid-url");
  }
  const parts = url.pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
  const [owner, rawRepo, kind, ref, ...rest] = parts;
  const repo = rawRepo?.replace(/\.git$/, "");
  if (!owner || !repo || !NAME.test(owner) || !NAME.test(repo) || repo === "." || repo === "..") throw new IngestionError("github-invalid-url");
  if (!kind) return { owner, repo, ref: null, path: "" };
  if ((kind !== "tree" && kind !== "blob") || !ref || !REF.test(ref)) throw new IngestionError("github-invalid-url");
  const path = rest.join("/");
  if (rest.some((segment) => segment === "." || segment === ".." || !segment.trim()) || path.length > 500) throw new IngestionError("github-invalid-url");
  return { owner, repo, ref, path };
}

export function githubUrl(source: GithubSource, ref = source.ref) {
  const base = `https://github.com/${source.owner}/${source.repo}`;
  if (!ref) return base;
  return source.path ? `${base}/tree/${ref}/${source.path}` : `${base}/tree/${ref}`;
}

async function request(url: string, accept = "application/vnd.github+json"): Promise<Response> {
  const headers: Record<string, string> = { Accept: accept, "User-Agent": "era-learning-materials" };
  // The optional server token only raises GitHub's rate limit; it is sent to the API host only.
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token && url.startsWith(apiBase())) headers.Authorization = `Bearer ${token}`;
  try {
    return await fetch(url, { headers, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    throw new IngestionError("github-failed", error instanceof Error ? error.message : "network error");
  }
}

async function apiJson<T>(path: string): Promise<T> {
  const response = await request(`${apiBase()}${path}`);
  if (response.status === 404 || response.status === 451) throw new IngestionError("github-not-accessible", `GitHub ${response.status}`);
  if (!response.ok) throw new IngestionError("github-failed", `GitHub ${response.status}`);
  return (await response.json()) as T;
}

/** Repository must be public; the ref (or the default branch) is resolved to a commit SHA. */
export async function resolveGithubCommit(source: GithubSource) {
  const repo = await apiJson<{ private?: boolean; default_branch?: string }>(`/repos/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repo)}`);
  if (repo.private) throw new IngestionError("github-not-accessible", "private repository");
  const ref = source.ref ?? repo.default_branch;
  if (!ref || !REF.test(ref)) throw new IngestionError("github-not-accessible", "no default branch");
  const commit = await apiJson<{ sha?: string }>(
    `/repos/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repo)}/commits/${encodePath(ref)}`
  );
  if (!commit.sha || !/^[0-9a-f]{40}$/.test(commit.sha)) throw new IngestionError("github-not-accessible", "commit not found");
  return { ref, commit: commit.sha };
}

/** Reads the supported files at the pinned commit and turns them into one reviewable Markdown text. */
export async function fetchGithubSnapshot(input: string | GithubSource): Promise<GithubSnapshot> {
  const source = typeof input === "string" ? parseGithubUrl(input) : input;
  const { ref, commit } = await resolveGithubCommit(source);
  const tree = await apiJson<{ truncated?: boolean; tree?: { path: string; type: string; size?: number }[] }>(
    `/repos/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repo)}/git/trees/${commit}?recursive=1`
  );
  if (tree.truncated) throw new IngestionError("github-too-large", "tree truncated");
  const prefix = source.path.replace(/\/+$/, "");
  const inScope = (tree.tree ?? []).filter(
    (entry) => entry.type === "blob" && (!prefix || entry.path === prefix || entry.path.startsWith(`${prefix}/`))
  );
  if (prefix && inScope.length === 0 && !(tree.tree ?? []).some((entry) => entry.path === prefix)) {
    throw new IngestionError("github-not-accessible", "path not found");
  }
  const files = inScope.filter((entry) => {
    const type = fileTypeFromName(entry.path);
    return type !== null && isTextType(type) && (entry.size ?? 0) > 0 && (entry.size ?? 0) <= MAX_FILE_BYTES;
  });
  if (files.length === 0) throw new IngestionError("no-text", "no supported files");
  const total = files.reduce((sum, entry) => sum + (entry.size ?? 0), 0);
  if (files.length > MAX_FILES || total > MAX_TOTAL_BYTES) throw new IngestionError("github-too-large", `${files.length} files, ${total} bytes`);

  files.sort((a, b) => a.path.localeCompare(b.path));
  const sections: ExtractedSection[] = [];
  let bytesRead = 0;
  for (const entry of files) {
    const response = await request(`${rawBase()}/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repo)}/${commit}/${encodePath(entry.path)}`, "*/*");
    if (!response.ok) throw new IngestionError("github-failed", `raw ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > MAX_FILE_BYTES) throw new IngestionError("github-too-large", "file grew");
    bytesRead += bytes.byteLength;
    let extracted: ExtractedSection[];
    try {
      extracted = (await extractDocument(fileTypeFromName(entry.path)!, bytes)).sections;
    } catch (error) {
      // One unreadable file (binary, bad notebook) doesn't block the others.
      if (error instanceof IngestionError) continue;
      throw error;
    }
    for (const section of extracted) {
      sections.push({ ...section, heading: section.heading ? `${entry.path} › ${section.heading}`.slice(0, 200) : entry.path });
    }
  }
  const text = sectionsToMarkdown(sections);
  if (!text.trim()) throw new IngestionError("no-text", "no text in supported files");
  return {
    url: githubUrl(source, ref),
    ref,
    commit,
    files: files.map((entry) => ({ path: entry.path, size: entry.size ?? 0 })),
    text,
    bytes: bytesRead
  };
}
