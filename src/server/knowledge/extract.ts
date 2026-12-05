/*
 * Knowledge Base: file validation and text extraction (Prompt 09, docs/ERA_KNOWLEDGE_BASE.md §3; Phase 3 learning materials).
 * Uploaded files are untrusted: the extension, declared MIME type, magic bytes and size must all agree, and every
 * parser error becomes a safe IngestionError (never a crash, never a "completed" document without text).
 * Notebooks and code files are read as text only: nothing is ever executed.
 */

export const CODE_LANGUAGES = {
  py: "python",
  js: "javascript",
  ts: "typescript",
  sql: "sql",
  r: "r",
  java: "java",
  c: "c",
  cpp: "cpp",
  go: "go",
  sh: "bash"
} as const;

export type CodeFileType = keyof typeof CODE_LANGUAGES;
export type KnowledgeFileType = "pdf" | "docx" | "txt" | "md" | "ipynb" | CodeFileType;

/** `code` marks a section whose text is source code: chunking keeps its line breaks and indentation. */
export type ExtractedSection = { text: string; page?: number; heading?: string; code?: string };
export type ExtractedDocument = { sections: ExtractedSection[]; pageCount: number | null };

export type IngestionErrorCode =
  | "unsupported-type"
  | "mime-mismatch"
  | "file-too-large"
  | "empty-file"
  | "corrupted-file"
  | "no-text"
  | "embedding-failed"
  | "storage-failed"
  | "duplicate"
  | "github-invalid-url"
  | "github-not-accessible"
  | "github-too-large"
  | "github-failed";

const SAFE_MESSAGES: Record<IngestionErrorCode, string> = {
  "unsupported-type": "This file type isn't supported. Upload a PDF, DOCX, TXT, Markdown, notebook (.ipynb) or code file.",
  "mime-mismatch": "The file content doesn't match its extension.",
  "file-too-large": "The file is larger than the Knowledge Base limit.",
  "empty-file": "The file is empty.",
  "corrupted-file": "The file couldn't be read. It may be damaged, encrypted or password-protected.",
  "no-text": "No readable text was found in this file (scanned PDFs need text recognition first).",
  "embedding-failed": "The text was extracted but couldn't be indexed. Try again later.",
  "storage-failed": "The uploaded file couldn't be read from storage. Try uploading it again.",
  duplicate: "This file has already been added here.",
  "github-invalid-url": "Use a GitHub link like https://github.com/owner/repo, or a link to a file or folder in it.",
  "github-not-accessible": "This GitHub repository, branch or path can't be read. Only public repositories are supported.",
  "github-too-large": "This GitHub folder is too large. Link a smaller folder or single files.",
  "github-failed": "GitHub couldn't be reached. Try again later."
};

export class IngestionError extends Error {
  constructor(
    readonly code: IngestionErrorCode,
    readonly logDetail?: string
  ) {
    super(SAFE_MESSAGES[code]);
    this.name = "IngestionError";
  }
}

/** Browsers report code files with many different (or empty) MIME types; the byte check below is the real gate. */
const CODE_MIMES = ["text/plain", ""];
const codeTypes = Object.fromEntries(
  (Object.keys(CODE_LANGUAGES) as CodeFileType[]).map((ext) => [ext, { mimes: CODE_MIMES, label: ext.toUpperCase() }])
) as Record<CodeFileType, { mimes: string[]; label: string }>;

export const KNOWLEDGE_FILE_TYPES: Record<KnowledgeFileType, { mimes: string[]; label: string }> = {
  pdf: { mimes: ["application/pdf"], label: "PDF" },
  docx: { mimes: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"], label: "DOCX" },
  txt: { mimes: ["text/plain"], label: "Text" },
  // Browsers report .md as text/markdown, text/x-markdown or (often) an empty / plain type.
  md: { mimes: ["text/markdown", "text/x-markdown", "text/plain", ""], label: "Markdown" },
  ipynb: { mimes: ["application/x-ipynb+json", "application/json", ""], label: "Notebook" },
  ...codeTypes
};

/** The MIME type the browser should declare for a file (the uploader normalizes it; storage keeps code as text/plain). */
export function canonicalMime(type: KnowledgeFileType) {
  if (type === "ipynb") return "application/x-ipynb+json";
  if (type in CODE_LANGUAGES || type === "txt") return "text/plain";
  if (type === "md") return "text/markdown";
  return KNOWLEDGE_FILE_TYPES[type].mimes[0];
}

export function isCodeType(type: string): type is CodeFileType {
  return type in CODE_LANGUAGES;
}

export function isTextType(type: KnowledgeFileType) {
  return type === "txt" || type === "md" || type === "ipynb" || isCodeType(type);
}

export function knowledgeMaxBytes() {
  const megabytes = Number(process.env.ERA_KB_MAX_FILE_MB ?? "20");
  return (Number.isFinite(megabytes) && megabytes > 0 ? megabytes : 20) * 1024 * 1024;
}

export function fileTypeFromName(filename: string): KnowledgeFileType | null {
  const extension = /\.([A-Za-z0-9]{1,8})$/.exec(filename)?.[1]?.toLowerCase();
  if (extension === "markdown") return "md";
  return extension && extension in KNOWLEDGE_FILE_TYPES ? (extension as KnowledgeFileType) : null;
}

/** Checks the declared metadata before upload (extension, MIME type, size). */
export function validateDeclaredFile(filename: string, mimeType: string, size: number): KnowledgeFileType {
  const type = fileTypeFromName(filename);
  if (!type) throw new IngestionError("unsupported-type");
  if (!KNOWLEDGE_FILE_TYPES[type].mimes.includes(mimeType.toLowerCase())) throw new IngestionError("mime-mismatch");
  if (!Number.isFinite(size) || size <= 0) throw new IngestionError("empty-file");
  if (size > knowledgeMaxBytes()) throw new IngestionError("file-too-large");
  return type;
}

/** Valid UTF-8 without NUL bytes (binary files renamed to .txt/.py are rejected). Returns the decoded text. */
export function decodeUtf8Text(bytes: Uint8Array): string {
  if (bytes.includes(0)) throw new IngestionError("mime-mismatch", "binary content in text file");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/, "");
  } catch {
    throw new IngestionError("corrupted-file", "invalid UTF-8");
  }
}

/** Checks the actual bytes (signature, size, text encoding) before parsing. */
export function validateFileBytes(type: KnowledgeFileType, bytes: Uint8Array) {
  if (bytes.byteLength === 0) throw new IngestionError("empty-file");
  if (bytes.byteLength > knowledgeMaxBytes()) throw new IngestionError("file-too-large");
  const head = Buffer.from(bytes.subarray(0, 8));
  if (type === "pdf" && head.subarray(0, 5).toString("latin1") !== "%PDF-") throw new IngestionError("mime-mismatch", "missing %PDF- signature");
  if (type === "docx" && !(head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04)) {
    throw new IngestionError("mime-mismatch", "missing ZIP signature");
  }
  if (isTextType(type)) decodeUtf8Text(bytes);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decodeEntities(text: string) {
  return text
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&([a-z]+);/gi, (match, name) => ENTITIES[name.toLowerCase()] ?? match);
}

async function extractPdf(bytes: Uint8Array): Promise<ExtractedDocument> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  let pages: string[];
  let totalPages: number;
  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const result = await extractText(pdf, { mergePages: false });
    pages = Array.isArray(result.text) ? result.text : [String(result.text)];
    totalPages = result.totalPages;
  } catch (error) {
    throw new IngestionError("corrupted-file", error instanceof Error ? error.message : "pdf parse failed");
  }
  return { sections: pages.map((text, index) => ({ text, page: index + 1 })), pageCount: totalPages };
}

async function extractDocx(bytes: Uint8Array): Promise<ExtractedDocument> {
  const mammoth = (await import("mammoth")).default;
  let html: string;
  try {
    html = (await mammoth.convertToHtml({ buffer: Buffer.from(bytes) })).value;
  } catch (error) {
    throw new IngestionError("corrupted-file", error instanceof Error ? error.message : "docx parse failed");
  }
  // Keep headings as section boundaries; paragraphs, list items and table cells become paragraphs.
  const sections: ExtractedSection[] = [];
  let current: ExtractedSection = { text: "" };
  for (const match of html.matchAll(/<(h[1-6]|p|li|td|th)[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const text = decodeEntities(match[2].replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")).trim();
    if (!text) continue;
    if (/^h[1-6]$/i.test(match[1])) {
      if (current.text.trim()) sections.push(current);
      current = { heading: text.slice(0, 200), text: "" };
    } else {
      current.text += `${text}\n\n`;
    }
  }
  if (current.text.trim()) sections.push(current);
  return { sections, pageCount: null };
}

/** A fence marker that can't be closed by the content itself. */
export function fenceFor(content: string) {
  const longest = Math.max(2, ...Array.from(content.matchAll(/`{3,}/g), (m) => m[0].length));
  return "`".repeat(longest + 1);
}

export function fenced(code: string, language: string) {
  const fence = fenceFor(code);
  return `${fence}${language}\n${code.replace(/\s+$/, "")}\n${fence}`;
}

/** Markdown → sections split at headings. Fenced code blocks (``` or ~~~, any length) never split a section. */
export function extractMarkdown(text: string): ExtractedDocument {
  const sections: ExtractedSection[] = [];
  let current: ExtractedSection = { text: "" };
  let fence: string | null = null;
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) fence = null;
    }
    const heading = !fence && !marker ? /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line) : null;
    if (heading) {
      if (current.text.trim()) sections.push(current);
      current = { heading: heading[1].slice(0, 200), text: "" };
    } else {
      current.text += `${line}\n`;
    }
  }
  if (current.text.trim()) sections.push(current);
  return { sections, pageCount: null };
}

/** Python: one section per top-level def/class (with the code above it as a module section). */
function extractPython(text: string): ExtractedSection[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const sections: ExtractedSection[] = [];
  let current: { heading?: string; lines: string[] } = { lines: [] };
  const push = () => {
    if (current.lines.join("\n").trim()) sections.push({ heading: current.heading, text: current.lines.join("\n"), code: "python" });
  };
  for (const line of lines) {
    const start = /^(?:async\s+def|def|class)\s+([A-Za-z_]\w*)/.exec(line);
    if (start) {
      // Decorators and comments directly above the definition belong to it.
      const carried: string[] = [];
      while (current.lines.length && /^(@|#)/.test(current.lines[current.lines.length - 1])) carried.unshift(current.lines.pop()!);
      push();
      current = { heading: `${line.startsWith("class") ? "class" : "def"} ${start[1]}`, lines: [...carried, line] };
    } else {
      current.lines.push(line);
    }
  }
  push();
  return sections;
}

export function extractCode(type: CodeFileType, text: string): ExtractedDocument {
  const language = CODE_LANGUAGES[type];
  const sections = type === "py" ? extractPython(text) : text.trim() ? [{ text, code: language }] : [];
  return { sections, pageCount: null };
}

const MAX_OUTPUT_CHARS = 2_000;

function cellSource(source: unknown): string {
  if (typeof source === "string") return source;
  if (Array.isArray(source)) return source.filter((part) => typeof part === "string").join("");
  return "";
}

/** Text outputs only (stream, text/plain results, error names). Images, HTML and widgets are skipped. */
function cellOutputs(outputs: unknown): string {
  if (!Array.isArray(outputs)) return "";
  const parts: string[] = [];
  for (const output of outputs) {
    if (!output || typeof output !== "object") continue;
    const item = output as Record<string, unknown>;
    if (item.output_type === "stream") parts.push(cellSource(item.text));
    else if (item.output_type === "execute_result" || item.output_type === "display_data") {
      const data = item.data as Record<string, unknown> | undefined;
      if (data && "text/plain" in data) parts.push(cellSource(data["text/plain"]));
    } else if (item.output_type === "error") {
      parts.push(`${String(item.ename ?? "Error")}: ${String(item.evalue ?? "")}`);
    }
  }
  // ANSI colour codes from tracebacks are noise.
  const text = parts.join("\n").replace(/\u001b\[[0-9;]*m/g, "").trim();
  return text.length > MAX_OUTPUT_CHARS ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n… (output shortened)` : text;
}

/** Jupyter notebook: markdown and code cells in order, text outputs where practical. Nothing is executed. */
export function extractNotebook(text: string): ExtractedDocument {
  let notebook: { cells?: unknown; metadata?: Record<string, unknown> };
  try {
    notebook = JSON.parse(text);
  } catch {
    throw new IngestionError("corrupted-file", "notebook is not valid JSON");
  }
  if (!notebook || typeof notebook !== "object" || !Array.isArray(notebook.cells)) throw new IngestionError("corrupted-file", "notebook has no cells");
  const metadata = (notebook.metadata ?? {}) as { kernelspec?: { language?: unknown }; language_info?: { name?: unknown } };
  const rawLanguage = metadata.language_info?.name ?? metadata.kernelspec?.language;
  const language = typeof rawLanguage === "string" && /^[\w+#-]{1,20}$/.test(rawLanguage) ? rawLanguage : "python";

  const markdown: string[] = [];
  for (const cell of notebook.cells as unknown[]) {
    if (!cell || typeof cell !== "object") continue;
    const item = cell as Record<string, unknown>;
    const source = cellSource(item.source);
    if (item.cell_type === "markdown" || item.cell_type === "raw") {
      if (source.trim()) markdown.push(source.trim());
    } else if (item.cell_type === "code") {
      if (source.trim()) markdown.push(fenced(source, language));
      const output = cellOutputs(item.outputs);
      if (output) markdown.push(`Output:\n${fenced(output, "text")}`);
    }
  }
  return extractMarkdown(markdown.join("\n\n"));
}

/** Extracts text with structure (PDF pages, DOCX/Markdown headings, notebook cells, code definitions). */
export async function extractDocument(type: KnowledgeFileType, bytes: Uint8Array): Promise<ExtractedDocument> {
  validateFileBytes(type, bytes);
  if (type === "pdf") return extractPdf(bytes);
  if (type === "docx") return extractDocx(bytes);
  const text = decodeUtf8Text(bytes);
  if (type === "md") return extractMarkdown(text);
  if (type === "ipynb") return extractNotebook(text);
  if (isCodeType(type)) return extractCode(type, text);
  return { sections: [{ text }], pageCount: null };
}

/**
 * The reviewable text of a document (shown to the teacher, editable, and used by the study room): Markdown with one
 * `##` heading per section, PDF page markers, and code kept in fenced blocks.
 */
export function sectionsToMarkdown(sections: ExtractedSection[]): string {
  const parts: string[] = [];
  let lastPage: number | undefined;
  for (const section of sections) {
    if (section.page !== undefined && section.page !== lastPage) {
      parts.push(`<!-- page ${section.page} -->`);
      lastPage = section.page;
    }
    if (section.heading) parts.push(`## ${section.heading}`);
    const body = section.code ? fenced(section.text, section.code) : section.text.replace(/\r\n?/g, "\n").trim();
    if (body) parts.push(body);
  }
  return parts.join("\n\n").trim();
}

/** Parses reviewed/edited Markdown back into sections (page markers restore PDF page numbers). */
export function markdownToSections(markdown: string): ExtractedDocument {
  const pages = markdown.split(/^<!-- page (\d+) -->\s*$/m);
  if (pages.length === 1) return extractMarkdown(markdown);
  const sections: ExtractedSection[] = [];
  sections.push(...extractMarkdown(pages[0]).sections);
  let maxPage = 0;
  for (let i = 1; i < pages.length; i += 2) {
    const page = Number(pages[i]);
    maxPage = Math.max(maxPage, page);
    sections.push(...extractMarkdown(pages[i + 1] ?? "").sections.map((section) => ({ ...section, page })));
  }
  return { sections, pageCount: maxPage || null };
}
