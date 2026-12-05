/**
 * Teacher learning materials core tests (Phase 3): notebook and code extraction, code-preserving chunking, reviewable
 * text, GitHub link parsing, text-only processing without an embedding provider, corrected text, lesson links,
 * teacher isolation and the study-room source — run directly against the code and the isolated local test database.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";

import { prisma } from "@/lib/prisma";
import type { AuthUser } from "@/server/authz";
import { chunkSections, splitFences } from "@/server/knowledge/chunking";
import {
  extractDocument,
  fileTypeFromName,
  IngestionError,
  markdownToSections,
  sectionsToMarkdown,
  validateDeclaredFile
} from "@/server/knowledge/extract";
import { parseGithubUrl } from "@/server/knowledge/github";
import { processKnowledgeDocument, TEXT_ONLY_MODEL } from "@/server/knowledge/ingest";
import { getViewableMaterial, linkableLessons, linkLesson, unlinkLesson, updateMaterial } from "@/server/knowledge/materials";
import { lessonSource } from "@/server/study/service";

const fx = JSON.parse(readFileSync(path.join(process.cwd(), "tests", "security", ".state", "fixtures.json"), "utf8"));
const u = fx.users as Record<string, AuthUser>;
const utf8 = (text: string) => new TextEncoder().encode(text);
const code = (e: unknown) => (e as IngestionError).code;
const HASH = "hash-mat-";

process.env.ERA_EMBEDDING_PROVIDER = "test";
process.env.ERA_ALLOW_TEST_EMBEDDINGS = "1";
after(async () => {
  await prisma.knowledgeDocument.deleteMany({ where: { contentHash: { startsWith: HASH } } });
  await prisma.$disconnect();
});

const notebook = (cells: unknown[], metadata: Record<string, unknown> = { kernelspec: { language: "python" } }) => JSON.stringify({ cells, metadata, nbformat: 4 });

describe("A. Notebooks and code files", () => {
  test("IPYNB: markdown and code cells in order, text outputs kept, images skipped", async () => {
    const bytes = utf8(
      notebook([
        { cell_type: "markdown", source: ["# Loops\n", "Repeat work with `for`."] },
        { cell_type: "code", source: ["for i in range(3):\n", "    print(i)"], outputs: [{ output_type: "stream", text: "0\n1\n2\n" }, { output_type: "display_data", data: { "image/png": "AAAA", "text/html": "<b>x</b>" } }] },
        { cell_type: "markdown", source: "## Errors" },
        { cell_type: "code", source: "1/0", outputs: [{ output_type: "error", ename: "ZeroDivisionError", evalue: "division by zero", traceback: ["\u001b[31mTraceback"] }] }
      ])
    );
    const document = await extractDocument("ipynb", bytes);
    const text = sectionsToMarkdown(document.sections);
    assert.deepEqual(document.sections.map((section) => section.heading), ["Loops", "Errors"]);
    assert.ok(text.indexOf("Repeat work") < text.indexOf("for i in range(3)"), "cell order kept");
    assert.match(text, /```python\nfor i in range\(3\):\n {4}print\(i\)\n```/, "code fenced with indentation");
    assert.match(text, /Output:\n```text\n0\n1\n2\n```/);
    assert.match(text, /ZeroDivisionError: division by zero/);
    assert.doesNotMatch(text, /AAAA|<b>|\u001b/, "images, HTML and ANSI codes are skipped");
  });

  test("IPYNB: invalid JSON or no cells → corrupted-file; huge outputs are shortened", async () => {
    await assert.rejects(extractDocument("ipynb", utf8("{not json")), (e) => code(e) === "corrupted-file");
    await assert.rejects(extractDocument("ipynb", utf8(JSON.stringify({ metadata: {} }))), (e) => code(e) === "corrupted-file");
    const big = await extractDocument("ipynb", utf8(notebook([{ cell_type: "code", source: "print('x')", outputs: [{ output_type: "stream", text: "y".repeat(10_000) }] }])));
    const text = sectionsToMarkdown(big.sections);
    assert.ok(text.length < 3_000 && text.includes("output shortened"));
  });

  test("Python: one section per top-level def/class, decorators kept with their function", async () => {
    const source = "import math\n\n@cache\ndef area(r):\n    return math.pi * r ** 2\n\nclass Circle:\n    def __init__(self, r):\n        self.r = r\n";
    const document = await extractDocument("py", utf8(source));
    assert.deepEqual(document.sections.map((section) => section.heading ?? null), [null, "def area", "class Circle"]);
    assert.ok(document.sections[1].text.startsWith("@cache\ndef area"));
    assert.ok(document.sections.every((section) => section.code === "python"));
  });

  test("code types: declared names and MIME types; binary or invalid UTF-8 is rejected", async () => {
    assert.equal(validateDeclaredFile("q.sql", "text/plain", 10), "sql");
    assert.equal(validateDeclaredFile("app.ts", "", 10), "ts");
    assert.equal(validateDeclaredFile("nb.ipynb", "application/x-ipynb+json", 10), "ipynb");
    assert.throws(() => validateDeclaredFile("tool.exe", "application/octet-stream", 10), (e) => code(e) === "unsupported-type");
    assert.throws(() => validateDeclaredFile("page.html", "text/html", 10), (e) => code(e) === "unsupported-type");
    assert.throws(() => validateDeclaredFile("a.py", "application/x-msdownload", 10), (e) => code(e) === "mime-mismatch");
    assert.equal(fileTypeFromName("notes.markdown"), "md");
    await assert.rejects(extractDocument("py", new Uint8Array([0x4d, 0x5a, 0x00, 0x01])), (e) => code(e) === "mime-mismatch");
    await assert.rejects(extractDocument("js", new Uint8Array([0xff, 0xfe, 0x41])), (e) => code(e) === "corrupted-file");
    await assert.rejects(extractDocument("go", new Uint8Array()), (e) => code(e) === "empty-file");
  });
});

describe("A. Code-preserving chunking and reviewable text", () => {
  test("fenced code keeps indentation; long code is split into fenced pieces; prose overlap never enters code", () => {
    const body = Array.from({ length: 80 }, (_, i) => `    value_${i} = compute(${i})  # step ${i}`).join("\n");
    const sections = [{ heading: "Loops", text: `Intro sentence about loops.\n\n\`\`\`python\ndef run():\n${body}\n\`\`\`\n\nAfter the code.` }];
    const chunks = chunkSections(sections, { size: 600, overlap: 100 });
    const codeChunks = chunks.filter((chunk) => chunk.content.includes("value_"));
    assert.ok(codeChunks.length > 2, "long code split");
    for (const chunk of codeChunks) {
      // A chunk may start with prose, but every code piece inside it is a complete fenced block.
      assert.equal((chunk.content.match(/^```python$/gm) ?? []).length, (chunk.content.match(/^```$/gm) ?? []).length, "fences balanced");
      assert.match(chunk.content, /```python\n[\s\S]*value_/, "code opens with its fence");
      assert.match(chunk.content, /\n {4}value_\d+ = compute/, "indentation kept");
    }
    assert.ok(codeChunks.slice(1).every((chunk) => chunk.content.startsWith("```python\n")), "later pieces start with a fence");
    assert.ok(chunks.some((chunk) => chunk.content.includes("Intro sentence")) && chunks.some((chunk) => chunk.content.includes("After the code.")));
  });

  test("splitFences: 4-backtick fences may contain ``` lines; unclosed fences run to the end", () => {
    const segments = splitFences("a\n````md\n```js\nx\n```\n````\nb\n```py\nopen");
    assert.deepEqual(
      segments.map((segment) => (segment.code ? `code:${segment.language}` : "text")),
      ["text", "code:md", "text", "code:py"]
    );
  });

  test("Markdown review text round-trips, including PDF page markers", () => {
    const text = sectionsToMarkdown([
      { text: "Page one text.", page: 1 },
      { text: "Page two text.", page: 2, heading: "Results" },
      { text: "x = 1\n    y = 2", code: "python" }
    ]);
    assert.match(text, /<!-- page 1 -->[\s\S]*<!-- page 2 -->\n\n## Results/);
    const parsed = markdownToSections(text);
    assert.equal(parsed.pageCount, 2);
    assert.ok(parsed.sections.some((section) => section.page === 2 && section.heading === "Results"));
    assert.ok(parsed.sections.some((section) => section.text.includes("    y = 2")));
  });
});

describe("A. GitHub links", () => {
  test("accepted forms", () => {
    assert.deepEqual(parseGithubUrl("https://github.com/era-demo/lessons"), { owner: "era-demo", repo: "lessons", ref: null, path: "" });
    assert.deepEqual(parseGithubUrl("https://github.com/era-demo/lessons.git"), { owner: "era-demo", repo: "lessons", ref: null, path: "" });
    assert.deepEqual(parseGithubUrl("https://github.com/era-demo/lessons/tree/main/week-1"), { owner: "era-demo", repo: "lessons", ref: "main", path: "week-1" });
    assert.deepEqual(parseGithubUrl("https://www.github.com/era-demo/lessons/blob/v2/a/b.py"), { owner: "era-demo", repo: "lessons", ref: "v2", path: "a/b.py" });
  });

  test("anything else is rejected (other hosts, http, credentials, ports, traversal, odd paths)", () => {
    for (const url of [
      "http://github.com/a/b",
      "https://gitlab.com/a/b",
      "https://github.com.evil.example/a/b",
      "https://user:pw@github.com/a/b",
      "https://github.com:8443/a/b",
      "https://github.com/a",
      "https://github.com/a/b/issues/1",
      "https://github.com/a/b/tree/main/../../x",
      "https://github.com/a/b/tree/ma%20in/x",
      "https://github.com/a/b%2Fc",
      "file:///etc/passwd",
      "not a url"
    ]) {
      assert.throws(() => parseGithubUrl(url), (e) => code(e) === "github-invalid-url", url);
    }
  });
});

describe("B/C. Processing, corrections, links and isolation (database)", () => {
  const ids: Record<string, string> = {};
  const create = (key: string, data: Record<string, unknown>) =>
    prisma.knowledgeDocument
      .create({
        data: {
          title: key,
          originalFilename: `${key}.txt`,
          fileType: "txt",
          mimeType: "text/plain",
          fileSize: 10,
          storagePath: `users/x/knowledge-documents/2026-12/${key}.txt`,
          contentHash: `${HASH}${key}`,
          uploadedById: u.teacherA.id,
          scope: "COURSE",
          courseId: fx.courses.courseA.id,
          ...data
        } as never,
        select: { id: true }
      })
      .then((document) => (ids[key] = document.id));

  before(async () => {
    await prisma.knowledgeDocument.deleteMany({ where: { contentHash: { startsWith: HASH } } });
  });

  test("no embedding provider: COMPLETED as text only (chunks without vectors), text saved for review", async () => {
    const saved = process.env.ERA_EMBEDDING_PROVIDER;
    process.env.ERA_EMBEDDING_PROVIDER = "";
    try {
      await create("textonly", { fileType: "py", originalFilename: "loops.py" });
      const result = await processKnowledgeDocument(ids.textonly, async () => utf8("def loop():\n    for i in range(3):\n        print(i)\n"));
      assert.equal(result.status, "COMPLETED");
      const row = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: ids.textonly } });
      assert.equal(row.embeddingModel, null);
      assert.match(row.extractedText ?? "", /## def loop\n\n```python\ndef loop\(\):\n {4}for i/);
      const chunks = await prisma.$queryRaw<Array<{ model: string; has_vector: boolean }>>`SELECT "embedding_model" AS model, "embedding" IS NOT NULL AS has_vector FROM "knowledge_chunks" WHERE "document_id" = ${ids.textonly}`;
      assert.ok(chunks.length > 0 && chunks.every((chunk) => chunk.model === TEXT_ONLY_MODEL && !chunk.has_vector));
    } finally {
      process.env.ERA_EMBEDDING_PROVIDER = saved;
    }
  });

  test("a configured provider that fails still marks FAILED (text kept for review)", async () => {
    await create("embedfail", {});
    assert.deepEqual(await processKnowledgeDocument(ids.embedfail, async () => utf8("words FORCE_EMBEDDING_FAILURE")), { status: "FAILED", errorCode: "embedding-failed" });
    const row = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: ids.embedfail } });
    assert.match(row.extractedText ?? "", /FORCE_EMBEDDING_FAILURE/);
  });

  test("a teacher's corrected text is used instead of the file", async () => {
    await create("corrected", {
      extractedText: "## Fixed\n\nCORRECTED_TEXT_MARKER replaces a bad OCR line.",
      textEditedAt: new Date(),
      textEditedById: u.teacherA.id
    });
    const result = await processKnowledgeDocument(ids.corrected, async () => {
      throw new Error("the file must not be read");
    });
    assert.equal(result.status, "COMPLETED");
    const chunks = await prisma.knowledgeChunk.findMany({ where: { documentId: ids.corrected } });
    assert.ok(chunks.some((chunk) => chunk.content.includes("CORRECTED_TEXT_MARKER") && chunk.heading === "Fixed"));
  });

  test("teacher isolation: other teachers can't view, edit or link; platform is read-only for teachers", async () => {
    await create("platformDoc", { scope: "PLATFORM", courseId: null, uploadedById: u.admin.id });
    await assert.rejects(getViewableMaterial(u.teacherB, ids.corrected), /not found/i);
    await assert.rejects(updateMaterial(u.teacherB, ids.corrected, { title: "hijack" }), /not found/i);
    await assert.rejects(linkLesson(u.teacherB, ids.corrected, fx.lessons.lessonB1.id), /not found/i);
    await assert.rejects(updateMaterial(u.teacherA, ids.platformDoc, { title: "x" }), /administrators/i);
    await assert.rejects(getViewableMaterial(u.studentA, ids.corrected), /teachers and administrators/i);
    assert.equal((await getViewableMaterial(u.teacherA, ids.platformDoc)).id, ids.platformDoc);
  });

  test("links: own lessons only, idempotent, removable; titles and topics validated", async () => {
    await assert.rejects(linkLesson(u.teacherA, ids.corrected, fx.lessons.lessonB1.id), /not found/i);
    await linkLesson(u.teacherA, ids.corrected, fx.lessons.lessonA1.id);
    const twice = await linkLesson(u.teacherA, ids.corrected, fx.lessons.lessonA1.id);
    assert.deepEqual(twice.lessonLinks.map((item) => item.lessonId), [fx.lessons.lessonA1.id]);
    // A teacher may link a platform material to their own lesson.
    assert.equal((await linkLesson(u.teacherA, ids.platformDoc, fx.lessons.lessonA1.id)).lessonLinks.length, 1);
    assert.equal((await unlinkLesson(u.teacherA, ids.platformDoc, fx.lessons.lessonA1.id)).lessonLinks.length, 0);
    const updated = await updateMaterial(u.teacherA, ids.corrected, { title: "Loops 101", topic: "Loops", description: "For week 1" });
    assert.equal(updated.title, "Loops 101");
    assert.equal(updated.topic, "Loops");
    await assert.rejects(updateMaterial(u.teacherA, ids.corrected, { title: "  " }), /empty/);
    await assert.rejects(updateMaterial(u.teacherA, ids.corrected, { topic: "x".repeat(121) }), /too long/);
    await assert.rejects(updateMaterial(u.teacherA, ids.corrected, { extractedText: "   " }), /empty/);
    const lessonsA = await linkableLessons(u.teacherA);
    assert.ok(lessonsA.every((course) => course.id !== fx.courses.courseB.id));
  });

  test("study room source: linked and lesson materials for students; never teachers-only, unready or other lessons", async () => {
    const lessonId = fx.lessons.lessonA1.id;
    await create("keyOnly", { visibility: "TEACHERS_ONLY", status: "COMPLETED", extractedText: "ANSWER_KEY_SECRET" });
    await create("pending", { status: "PENDING", extractedText: "PENDING_SECRET" });
    await create("lessonScoped", { scope: "LESSON", lessonId, status: "COMPLETED", extractedText: "LESSON_SCOPED_MARKER" });
    await create("otherLesson", { status: "COMPLETED", extractedText: "OTHER_LESSON_SECRET" });
    for (const key of ["keyOnly", "pending"]) await linkLesson(u.teacherA, ids[key], lessonId);
    const source = await lessonSource(lessonId, { title: "L", taughtSummary: null, homework: null, course: { title: "C" } });
    const all = source.materials.map((material) => material.text).join("\n");
    assert.match(all, /CORRECTED_TEXT_MARKER/, "linked, ready, for students");
    assert.match(all, /LESSON_SCOPED_MARKER/);
    for (const secret of ["ANSWER_KEY_SECRET", "PENDING_SECRET", "OTHER_LESSON_SECRET"]) assert.doesNotMatch(all, new RegExp(secret));
  });
});
