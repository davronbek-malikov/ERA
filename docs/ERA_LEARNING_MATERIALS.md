# ERA Learning Materials (Phase 3)

**Audience:** engineers working on ERA's teacher materials, Knowledge Base and study room.

Teachers keep all lesson materials in one library: the Knowledge Base (`knowledge_documents`). There is no second
store. Pages: `/teacher/materials` (library), `/teacher/materials/[id]` (one material); admins use
`/admin/knowledge` and `/admin/knowledge/[id]`. `/teacher/knowledge` redirects to the library.

## Sources

| Source | Types | How it's read |
|---|---|---|
| File upload | PDF, DOCX, TXT, Markdown | As before (pages, headings) |
| File upload | Jupyter `.ipynb` | Markdown and code cells in order; text outputs (stream, `text/plain`, error name) kept, max 2,000 chars per cell; images, HTML and widgets skipped. Never executed. |
| File upload | Code: `.py .js .ts .sql .r .java .c .cpp .go .sh` | UTF-8 text; Python split per top-level `def`/`class`. Never executed. |
| GitHub link | Public repo, folder or file | Commit pinned; supported text files only; max 40 files, 2 MB total, 500 KB per file |

- Uploads: private bucket, folder `knowledge-documents`; code is stored as `text/plain`.
- Every file is checked: extension, declared MIME type, size, real bytes (PDF/ZIP signature, UTF-8 without NUL).
- GitHub: only `https://github.com/{owner}/{repo}[/(tree|blob)/{ref}/{path}]`. Private repos are refused.
  `GITHUB_TOKEN` (optional) only raises the rate limit; it is sent to the API host only.

## Processing

```
register → PENDING → PROCESSING → extract → save reviewable text → chunk → embed (if configured) → COMPLETED
                                                                                     any failure → FAILED
```

- The reviewable text (`extracted_text`) is Markdown: `##` per section, `<!-- page N -->` markers for PDFs, code in
  fenced blocks. Chunking keeps code indentation and splits long code into fenced pieces.
- No embedding provider (`ERA_EMBEDDING_PROVIDER` unset): the material still completes, **text only** (chunks with
  `embedding_model = "none"`, no vector). The library shows "text only". ERA Tutor search needs a provider.
- A configured provider that fails → FAILED, as before. "Retry" re-processes.

## Teacher workflow

| Step | API |
|---|---|
| Upload a file | `POST /api/admin/storage/upload` → PUT → `POST /api/knowledge/documents` (+ `description`, `topic`) |
| Link GitHub | `POST /api/knowledge/documents` `{ source: "github", githubUrl, … }` |
| Review the text | `GET /api/knowledge/documents/[id]` (includes `extractedText`, `lessonLinks`) |
| Correct the text / edit details | `PATCH /api/knowledge/documents/[id]` `{ extractedText }` or `{ title, topic, description }`; `{ resetText: true }` undoes a correction |
| Link / unlink a lesson | `POST` / `DELETE /api/knowledge/documents/[id]/lessons` `{ lessonId }` |
| New file version | `POST /api/knowledge/documents/[id]/version` (same bytes → 409 `same-version`) |
| GitHub refresh | `POST /api/knowledge/documents/[id]/refresh` → `changed: false`, or version +1 |

- A corrected text is used from then on (also after "Retry"). A new file version or GitHub change clears it.
- Duplicates: same content hash in the same place → 409.

## Permissions (server-side, `src/server/knowledge/access.ts` + `materials.ts`)

| | View | Edit, version, delete | Link to lessons |
|---|---|---|---|
| Teacher | Own course/lesson materials, own private, platform | Own course/lesson materials, own private | Lessons of own courses only |
| Admin | All | All | All lessons |
| Student | — | — | — |

Another teacher's material is "not found" (404), never "forbidden".

## Study room

`lessonSource()` (`src/server/study/service.ts`) adds, after the lesson's own uploads, every material that is:
- linked to the lesson, or uploaded for it (lesson scope);
- `COMPLETED`;
- visible to students (`TEACHERS_ONLY` is never used: the guide is shown to students).

## Migration

`prisma/migrations/16_learning_materials`:
- `knowledge_documents`: `description`, `topic`, `source_type`, `github_url`, `github_ref`, `github_commit`,
  `version`, `extracted_text`, `text_edited_at`, `text_edited_by_id`; `storage_path` becomes nullable.
- New table `knowledge_document_lessons` (RLS enabled).
- Additions only; rollback SQL is in the file header.

## Tests

- `tests/security/materials-core.test.ts`: extraction, chunking, GitHub link parsing, text-only processing,
  corrections, links, isolation, study-room source.
- `tests/security/materials.test.mjs`: HTTP flow incl. fake GitHub (`tests/security/fake-services.mjs`).
