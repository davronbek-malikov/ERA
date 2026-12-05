/**
 * Teacher learning materials — HTTP tests against the production build (Phase 3). Real flow: signed upload → PUT
 * bytes to (fake) storage → register → background processing → review/correct → link lessons → new versions;
 * GitHub links against the fake GitHub on the storage server. Every rule is also checked for the wrong user.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { PrismaClient } from "@prisma/client";

import { as, assertNoLeak, call, fx, get, post, STORAGE } from "./helpers.mjs";

const prisma = new PrismaClient();
const PREFIX = "MAT-";
after(async () => {
  await prisma.knowledgeDocument.deleteMany({ where: { title: { startsWith: PREFIX } } });
  await prisma.$disconnect();
});

const { users: u, courses: c, lessons: l } = fx;
const teacherA = as(u.teacherA);
const teacherB = as(u.teacherB);
const student = as(u.studentA);
const admin = as(u.admin);

const patch = (url, options) => call("PATCH", url, options);
const del = (url, options) => call("DELETE", url, options);

const MIME = { ipynb: "application/x-ipynb+json", md: "text/markdown" };
const mimeOf = (filename) => MIME[filename.split(".").pop()] ?? "text/plain";

async function waitReady(id, session = teacherA) {
  let document;
  for (let i = 0; i < 80; i++) {
    document = (await get(`/api/knowledge/documents/${id}`, { session })).data?.document;
    if (document && document.status !== "PENDING" && document.status !== "PROCESSING") return document;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return document;
}

async function upload(session, filename, content) {
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
  const type = mimeOf(filename);
  const signed = await post("/api/admin/storage/upload", { session, json: { filename, contentType: type, folder: "knowledge-documents", fileSize: bytes.length } });
  if (signed.status !== 200) return { signed };
  const put = await fetch(signed.data.uploadUrl, { method: "PUT", body: bytes, headers: { "content-type": type } });
  assert.equal(put.status, 200);
  return { signed, file: { storagePath: signed.data.path, filename, mimeType: type, fileSize: bytes.length } };
}

async function addMaterial(session, filename, content, extra = {}) {
  const { signed, file } = await upload(session, filename, content);
  if (!file) return { signed };
  const registered = await post("/api/knowledge/documents", {
    session,
    json: { ...file, title: `${PREFIX}${filename}`, scope: "COURSE", courseId: c.courseA.id, ...extra }
  });
  return { registered, document: registered.status === 202 ? await waitReady(registered.data.document.id, session) : null };
}

const NOTEBOOK = JSON.stringify({
  metadata: { kernelspec: { language: "python" } },
  cells: [
    { cell_type: "markdown", source: ["# Dictionaries\n", "NOTEBOOK_MARKER maps keys to values."] },
    { cell_type: "code", source: "ages = {'Ali': 12}\nfor name in ages:\n    print(name)", outputs: [{ output_type: "stream", text: "Ali\n" }] }
  ]
});

describe("Learning materials: files, review, links, versions", () => {
  const ids = {};

  before(async () => {
    await prisma.knowledgeDocument.deleteMany({ where: { title: { startsWith: PREFIX } } });
  });

  test("notebook upload: processed, cells in order, code fenced with indentation; no storage path or hash exposed", async () => {
    const { registered, document } = await addMaterial(teacherA, "dicts.ipynb", NOTEBOOK, { topic: "Dictionaries", description: "Week 3" });
    assert.equal(registered.status, 202, registered.text);
    ids.notebook = document.id;
    assert.equal(document.status, "COMPLETED", document.errorMessage ?? "");
    assert.equal(document.topic, "Dictionaries");
    assert.equal(document.sourceType, "FILE");
    assert.match(document.extractedText, /NOTEBOOK_MARKER[\s\S]*```python\nages = \{'Ali': 12\}\nfor name in ages:\n {4}print\(name\)\n```/);
    assert.match(document.extractedText, /Output:\n```text\nAli\n```/);
    assert.equal(document.storagePath, undefined);
    assert.equal(document.contentHash, undefined);
  });

  test("code files upload (.py, .ts, .sql) and keep indentation", async () => {
    const py = await addMaterial(teacherA, "loops.py", "def walk(items):\n    for item in items:\n        yield item\n");
    assert.equal(py.document.status, "COMPLETED");
    assert.match(py.document.extractedText, /## def walk\n\n```python\ndef walk\(items\):\n {4}for item in items:\n {8}yield item/);
    ids.python = py.document.id;
    const ts = await addMaterial(teacherA, "sum.ts", "export const sum = (a: number, b: number) => a + b;\n");
    assert.equal(ts.document.status, "COMPLETED");
    const sql = await addMaterial(teacherA, "join.sql", "SELECT s.name\n  FROM students s\n  JOIN marks m ON m.student_id = s.id;\n");
    assert.match(sql.document.extractedText, /```sql\nSELECT s\.name\n {2}FROM students s/);
  });

  test("invalid files are rejected safely: executables, HTML, binary code, broken notebooks", async () => {
    for (const [filename, contentType] of [["run.exe", "application/octet-stream"], ["page.html", "text/html"], ["x.php", "text/plain"]]) {
      const signed = await post("/api/admin/storage/upload", { session: teacherA, json: { filename, contentType, folder: "knowledge-documents", fileSize: 10 } });
      assert.equal(signed.status, 400, filename);
    }
    const binary = await addMaterial(teacherA, "binary.py", Buffer.from([0x4d, 0x5a, 0x00, 0x00, 0x50]));
    assert.equal(binary.registered.status, 400);
    assert.equal(binary.registered.data.code, "mime-mismatch");
    const broken = await addMaterial(teacherA, "broken.ipynb", "{ not json");
    assert.equal(broken.registered.status, 202);
    assert.equal(broken.document.status, "FAILED");
    assert.equal(broken.document.errorCode, "corrupted-file");
    assertNoLeak(assert, JSON.stringify(broken.document), "broken notebook");
  });

  test("duplicates in the same place → 409", async () => {
    const again = await addMaterial(teacherA, "dicts.ipynb", NOTEBOOK);
    assert.equal(again.registered.status, 409);
    assert.equal(again.registered.data.code, "duplicate");
  });

  test("teacher corrects the extracted text → re-processed from the correction; others can't", async () => {
    const text = "## Dictionaries\n\nCORRECTED_BY_TEACHER keys must be unique.";
    const other = await patch(`/api/knowledge/documents/${ids.notebook}`, { session: teacherB, json: { extractedText: "hijack" } });
    assert.equal(other.status, 404);
    const asStudent = await patch(`/api/knowledge/documents/${ids.notebook}`, { session: student, json: { title: "x" } });
    assert.equal(asStudent.status, 403);
    const saved = await patch(`/api/knowledge/documents/${ids.notebook}`, { session: teacherA, json: { extractedText: text, title: `${PREFIX}Dictionaries` } });
    assert.equal(saved.status, 200, saved.text);
    assert.ok(saved.data.document.textEditedAt);
    const document = await waitReady(ids.notebook);
    assert.equal(document.status, "COMPLETED");
    assert.equal(document.extractedText, text);
    const chunks = await prisma.knowledgeChunk.findMany({ where: { documentId: ids.notebook } });
    assert.ok(chunks.length > 0 && chunks.every((chunk) => !chunk.content.includes("NOTEBOOK_MARKER")) && chunks.some((chunk) => chunk.content.includes("CORRECTED_BY_TEACHER")));
    // Undo: back to the file's own text.
    const reset = await patch(`/api/knowledge/documents/${ids.notebook}`, { session: teacherA, json: { resetText: true } });
    assert.equal(reset.status, 200);
    const restored = await waitReady(ids.notebook);
    assert.equal(restored.textEditedAt, null);
    assert.match(restored.extractedText, /NOTEBOOK_MARKER/);
  });

  test("lesson links: own lessons only; other teachers and students can't link", async () => {
    const linked = await post(`/api/knowledge/documents/${ids.notebook}/lessons`, { session: teacherA, json: { lessonId: l.lessonA1.id } });
    assert.equal(linked.status, 200, linked.text);
    assert.deepEqual(linked.data.document.lessonLinks.map((item) => item.lessonId), [l.lessonA1.id]);
    assert.equal((await post(`/api/knowledge/documents/${ids.notebook}/lessons`, { session: teacherA, json: { lessonId: l.lessonB1.id } })).status, 404);
    assert.equal((await post(`/api/knowledge/documents/${ids.notebook}/lessons`, { session: teacherB, json: { lessonId: l.lessonB1.id } })).status, 404);
    assert.equal((await post(`/api/knowledge/documents/${ids.notebook}/lessons`, { session: student, json: { lessonId: l.lessonA1.id } })).status, 403);
    assert.equal((await post(`/api/knowledge/documents/${ids.notebook}/lessons`, { session: teacherA, json: { lessonId: "../x" } })).status, 400);
    const list = await get("/api/knowledge/documents", { session: teacherA });
    assert.equal(list.data.documents.find((document) => document.id === ids.notebook)._count.lessonLinks, 1);
    // Link to the second lesson, then remove it again.
    assert.equal((await post(`/api/knowledge/documents/${ids.notebook}/lessons`, { session: teacherA, json: { lessonId: l.lessonA2Draft.id } })).status, 200);
    const removed = await del(`/api/knowledge/documents/${ids.notebook}/lessons`, { session: teacherA, json: { lessonId: l.lessonA2Draft.id } });
    assert.equal(removed.data.document.lessonLinks.length, 1);
  });

  test("new file version: version +1, links kept, re-processed; same file → 409; other teacher → 404", async () => {
    const same = await upload(teacherA, "loops.py", "def walk(items):\n    for item in items:\n        yield item\n");
    const sameVersion = await post(`/api/knowledge/documents/${ids.python}/version`, { session: teacherA, json: same.file });
    assert.equal(sameVersion.status, 409);
    assert.equal(sameVersion.data.code, "same-version");
    await post(`/api/knowledge/documents/${ids.python}/lessons`, { session: teacherA, json: { lessonId: l.lessonA1.id } });
    const next = await upload(teacherA, "loops_v2.py", "def walk(items):\n    for item in reversed(items):\n        yield item  # VERSION_TWO\n");
    assert.equal((await post(`/api/knowledge/documents/${ids.python}/version`, { session: teacherB, json: next.file })).status, 404);
    const replaced = await post(`/api/knowledge/documents/${ids.python}/version`, { session: teacherA, json: next.file });
    assert.equal(replaced.status, 202, replaced.text);
    const document = await waitReady(ids.python);
    assert.equal(document.version, 2);
    assert.equal(document.originalFilename, "loops_v2.py");
    assert.equal(document.lessonLinks.length, 1);
    assert.match(document.extractedText, /VERSION_TWO/);
    // The previous file was removed from storage.
    const log = await (await fetch(`${STORAGE}/__log`)).json();
    assert.ok(log.some((entry) => entry.method === "DELETE" && entry.authorized && (entry.body?.prefixes ?? []).some((p) => p.endsWith("loops.py"))), "old file deleted");
  });

  test("teacher pages: library and detail for the owner; other teacher 404; /teacher/knowledge → library", async () => {
    const library = await get("/teacher/materials", { session: teacherA });
    assert.equal(library.status, 200);
    const detail = await get(`/teacher/materials/${ids.notebook}`, { session: teacherA });
    assert.equal(detail.status, 200);
    assert.match(detail.text, /Dictionaries/);
    // Streaming pages answer 200 with the not-found content: what matters is that nothing of the material is shown.
    const other = await get(`/teacher/materials/${ids.notebook}`, { session: teacherB });
    assert.ok([200, 404].includes(other.status));
    assert.doesNotMatch(other.text, /MAT-Dictionaries|NOTEBOOK_MARKER|CORRECTED_BY_TEACHER/);
    const old = await get("/teacher/knowledge", { session: teacherA });
    assert.ok([307, 308].includes(old.status) && old.location?.endsWith("/teacher/materials"), `${old.status} ${old.location}`);
    const asStudent = await get(`/teacher/materials/${ids.notebook}`, { session: student });
    assert.ok([302, 303, 307, 308].includes(asStudent.status));
    assert.doesNotMatch(asStudent.text, /NOTEBOOK_MARKER/);
    const adminDetail = await get(`/admin/knowledge/${ids.notebook}`, { session: admin });
    assert.equal(adminDetail.status, 200);
  });
});

describe("Learning materials: GitHub", () => {
  let id;

  test("public repository: pinned commit, supported text files only, ready to review", async () => {
    const response = await post("/api/knowledge/documents", {
      session: teacherA,
      json: { source: "github", githubUrl: "https://github.com/era-demo/lessons", title: `${PREFIX}GitHub lessons`, scope: "COURSE", courseId: c.courseA.id }
    });
    assert.equal(response.status, 202, response.text);
    id = response.data.document.id;
    const document = await waitReady(id);
    assert.equal(document.status, "COMPLETED", document.errorMessage ?? "");
    assert.equal(document.sourceType, "GITHUB");
    assert.match(document.githubCommit, /^[0-9a-f]{40}$/);
    assert.equal(document.githubRef, "main");
    assert.match(document.extractedText, /GITHUB_README_MARKER/);
    assert.match(document.extractedText, /## lessons\/loops\.py › def count\n\n```python\ndef count\(limit\):\n {4}for i in range\(limit\):/);
    assert.match(document.extractedText, /lessons\/intro\.ipynb › Lists/);
    assert.doesNotMatch(document.extractedText, /PNGDATA/);
  });

  test("refresh: no change → same version; new commit → version +1 with the new text", async () => {
    const unchanged = await post(`/api/knowledge/documents/${id}/refresh`, { session: teacherA });
    assert.equal(unchanged.status, 200, unchanged.text);
    assert.equal(unchanged.data.changed, false);
    assert.equal((await post(`/api/knowledge/documents/${id}/refresh`, { session: teacherB })).status, 404);
    await fetch(`${STORAGE}/__github/bump`, { method: "POST" });
    const changed = await post(`/api/knowledge/documents/${id}/refresh`, { session: teacherA });
    assert.equal(changed.status, 202, changed.text);
    assert.equal(changed.data.changed, true);
    const document = await waitReady(id);
    assert.equal(document.version, 2);
    assert.match(document.extractedText, /# revision 2/);
    // A file version can't be uploaded onto a GitHub material.
    const file = await upload(teacherA, "other.md", "# Other\n\ntext");
    assert.equal((await post(`/api/knowledge/documents/${id}/version`, { session: teacherA, json: file.file })).status, 400);
  });

  test("private, missing, oversized and non-GitHub links are rejected with safe messages", async () => {
    const cases = [
      ["https://github.com/era-demo/secret", 400, "github-not-accessible"],
      ["https://github.com/era-demo/nope", 400, "github-not-accessible"],
      ["https://github.com/era-demo/lessons/tree/main/missing-folder", 400, "github-not-accessible"],
      ["https://github.com/era-demo/huge", 413, "github-too-large"],
      ["https://gitlab.com/era-demo/lessons", 400, "github-invalid-url"],
      ["http://127.0.0.1:3951/__log", 400, "github-invalid-url"]
    ];
    for (const [githubUrl, status, code] of cases) {
      const response = await post("/api/knowledge/documents", { session: teacherA, json: { source: "github", githubUrl, scope: "COURSE", courseId: c.courseA.id } });
      assert.equal(response.status, status, `${githubUrl}: ${response.text}`);
      assert.equal(response.data.code, code, githubUrl);
      assertNoLeak(assert, response.text, githubUrl);
    }
  });

  test("GitHub sources follow the same scope rules: no other teacher's course, no student", async () => {
    const otherCourse = await post("/api/knowledge/documents", { session: teacherA, json: { source: "github", githubUrl: "https://github.com/era-demo/lessons", scope: "COURSE", courseId: c.courseB.id } });
    assert.equal(otherCourse.status, 404);
    const asStudent = await post("/api/knowledge/documents", { session: student, json: { source: "github", githubUrl: "https://github.com/era-demo/lessons", scope: "COURSE", courseId: c.courseA.id } });
    assert.equal(asStudent.status, 403);
  });

  test("deleting a GitHub material works (no stored file)", async () => {
    const removed = await del(`/api/knowledge/documents/${id}`, { session: teacherA });
    assert.equal(removed.status, 200);
    assert.equal(await prisma.knowledgeDocument.count({ where: { id } }), 0);
  });
});
