import type { ExtractedSection } from "@/server/knowledge/extract";

/*
 * Text cleaning and chunking (Prompt 09, docs/ERA_KNOWLEDGE_BASE.md §3). Chunks follow paragraph boundaries, never
 * cross a heading, keep the PDF page range they came from, and overlap by a configurable number of characters so
 * that an idea split between two chunks is still retrievable.
 */

export type ChunkOptions = { size: number; overlap: number };

export type TextChunk = {
  index: number;
  content: string;
  heading: string | null;
  pageStart: number | null;
  pageEnd: number | null;
};

export function chunkOptionsFromEnv(): ChunkOptions {
  const size = Number(process.env.ERA_KB_CHUNK_SIZE ?? "1200");
  const overlap = Number(process.env.ERA_KB_CHUNK_OVERLAP ?? "200");
  const safeSize = Number.isInteger(size) && size >= 200 && size <= 8000 ? size : 1200;
  const safeOverlap = Number.isInteger(overlap) && overlap >= 0 && overlap < safeSize / 2 ? overlap : 200;
  return { size: safeSize, overlap: safeOverlap };
}

/** Removes control characters, joins hyphenated line breaks, normalizes whitespace; keeps paragraph breaks. */
export function cleanText(text: string) {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/­/g, "")
    .replace(/(\p{L})-\n(\p{Ll})/gu, "$1$2")
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

type Unit = { text: string; heading: string | null; page: number | null; code?: boolean };

type Segment = { code: false; text: string } | { code: true; language: string; body: string };

/** Splits text into prose and fenced code blocks (``` / ~~~ of any length). An unclosed fence runs to the end. */
export function splitFences(text: string): Segment[] {
  const segments: Segment[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let prose: string[] = [];
  let code: { fence: string; language: string; lines: string[] } | null = null;
  for (const line of lines) {
    if (code) {
      const marker = /^\s*(`{3,}|~{3,})\s*$/.exec(line)?.[1];
      if (marker && marker[0] === code.fence[0] && marker.length >= code.fence.length) {
        segments.push({ code: true, language: code.language, body: code.lines.join("\n") });
        code = null;
      } else {
        code.lines.push(line);
      }
      continue;
    }
    const open = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)/.exec(line);
    if (open) {
      if (prose.length) segments.push({ code: false, text: prose.join("\n") });
      prose = [];
      code = { fence: open[1], language: open[2] ?? "", lines: [] };
    } else {
      prose.push(line);
    }
  }
  if (code) segments.push({ code: true, language: code.language, body: code.lines.join("\n") });
  if (prose.length) segments.push({ code: false, text: prose.join("\n") });
  return segments;
}

/** Code keeps indentation and line breaks; only control characters, trailing spaces and blank-line runs are cleaned. */
function cleanCode(text: string) {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\n+|\n+$/g, "");
}

/** Code longer than a chunk is split at line boundaries (blank lines preferred); every piece stays a fenced block. */
function splitCode(body: string, language: string, size: number): string[] {
  const fence = "`".repeat(Math.max(3, ...Array.from(body.matchAll(/`{3,}/g), (m) => m[0].length + 1)));
  const wrap = (code: string) => `${fence}${language}\n${code}\n${fence}`;
  const budget = Math.max(100, size - language.length - fence.length * 2 - 2);
  if (body.length <= budget) return [wrap(body)];
  const pieces: string[] = [];
  let current: string[] = [];
  let length = 0;
  for (const line of body.split("\n")) {
    const tooLong = length + line.length + 1 > budget && current.length > 0;
    // Prefer breaking at a blank line once the piece is at least half full.
    const goodBreak = line.trim() === "" && length > budget / 2;
    if (tooLong || goodBreak) {
      if (current.join("").trim()) pieces.push(current.join("\n"));
      current = [];
      length = 0;
      if (goodBreak && !tooLong) continue;
    }
    // A single very long line (minified code) is cut hard.
    for (let start = 0; start < Math.max(line.length, 1); start += budget) {
      const part = line.slice(start, start + budget);
      if (length + part.length + 1 > budget && current.length) {
        pieces.push(current.join("\n"));
        current = [];
        length = 0;
      }
      current.push(part);
      length += part.length + 1;
    }
  }
  if (current.join("").trim()) pieces.push(current.join("\n"));
  return pieces.map(wrap);
}

/** Splits an over-long paragraph at sentence boundaries, then at word boundaries. */
function splitLong(text: string, size: number): string[] {
  if (text.length <= size) return [text];
  const sentences = text.match(/[^.!?。\n]+[.!?。]*\s*/g) ?? [text];
  const out: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    if ((current + sentence).length > size && current) {
      out.push(current.trim());
      current = "";
    }
    if (sentence.length > size) {
      for (let start = 0; start < sentence.length; start += size) {
        let end = Math.min(start + size, sentence.length);
        const space = sentence.lastIndexOf(" ", end);
        if (end < sentence.length && space > start + size / 2) end = space;
        out.push(sentence.slice(start, end).trim());
        start = end - size;
      }
    } else {
      current += sentence;
    }
  }
  if (current.trim()) out.push(current.trim());
  return out.filter(Boolean);
}

function overlapTail(text: string, overlap: number) {
  if (overlap <= 0 || text.length <= overlap) return overlap > 0 ? text : "";
  const tail = text.slice(-overlap);
  const space = tail.indexOf(" ");
  return space >= 0 ? tail.slice(space + 1) : tail;
}

export function chunkSections(sections: ExtractedSection[], options: ChunkOptions): TextChunk[] {
  const units: Unit[] = [];
  for (const section of sections) {
    const heading = section.heading ?? null;
    const page = section.page ?? null;
    const segments: Segment[] = section.code ? [{ code: true, language: section.code, body: section.text }] : splitFences(section.text);
    for (const segment of segments) {
      if (segment.code) {
        const body = cleanCode(segment.body);
        if (!body.trim()) continue;
        for (const piece of splitCode(body, segment.language, options.size)) units.push({ text: piece, heading, page, code: true });
        continue;
      }
      const cleaned = cleanText(segment.text);
      for (const paragraph of cleaned.split(/\n{2,}/)) {
        const text = paragraph.replace(/\n/g, " ").trim();
        if (!text) continue;
        for (const piece of splitLong(text, options.size)) units.push({ text: piece, heading, page });
      }
    }
  }

  const chunks: TextChunk[] = [];
  let parts: Unit[] = [];
  let carry = "";

  const flush = () => {
    if (parts.length === 0) return;
    const body = parts.map((part) => part.text).join("\n\n");
    // Overlap text is prose only: it is never glued onto the opening fence of a code block.
    const content = carry && !parts[0].code ? `${carry} ${body}` : body;
    const pages = parts.map((part) => part.page).filter((page): page is number => page !== null);
    chunks.push({
      index: chunks.length,
      content,
      heading: parts[0].heading,
      pageStart: pages.length ? Math.min(...pages) : null,
      pageEnd: pages.length ? Math.max(...pages) : null
    });
    carry = parts[parts.length - 1].code ? "" : overlapTail(body, options.overlap);
    parts = [];
  };

  for (const unit of units) {
    const headingChanged = parts.length > 0 && unit.heading !== parts[0].heading;
    if (headingChanged) {
      flush();
      carry = ""; // never carry text across a heading
    }
    const length = parts.reduce((sum, part) => sum + part.text.length + 2, carry.length);
    if (parts.length > 0 && length + unit.text.length > options.size) flush();
    parts.push(unit);
  }
  flush();
  return chunks;
}
