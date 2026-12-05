"use client";

import * as React from "react";
import Link from "next/link";
import { FileUp, GitBranch, RotateCcw, Trash2, Upload } from "lucide-react";

import { useT } from "@/components/i18n/locale-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Alert, Progress } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { DataTable, type DataTableColumn } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { formatShortDate } from "@/lib/format";
import { cn } from "@/lib/utils";

/*
 * Learning materials library (Knowledge Base, Prompt 09 + Phase 3), shared by /admin/knowledge and /teacher/materials.
 * Files go to private storage (signed upload) and are registered; GitHub links are fetched by the server. Processing
 * runs in the background. The server decides every permission; this screen only offers the choices the role has.
 */

type Scope = "PLATFORM" | "COURSE" | "LESSON" | "TEACHER_PRIVATE";
type Status = "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED";

export type KnowledgeDocumentRow = {
  id: string;
  title: string;
  originalFilename: string;
  fileType: string;
  fileSize: number;
  scope: Scope;
  visibility: "STUDENTS" | "TEACHERS_ONLY";
  status: Status;
  errorMessage: string | null;
  pageCount: number | null;
  chunkCount: number;
  embeddingModel: string | null;
  createdAt: string;
  description: string | null;
  topic: string | null;
  sourceType: "FILE" | "GITHUB";
  githubCommit: string | null;
  version: number;
  textEditedAt: string | null;
  uploadedBy: { name: string };
  course: { title: string } | null;
  lesson: { title: string } | null;
  _count: { lessonLinks: number };
};

type CourseOption = { id: string; title: string; lessons: Array<{ id: string; title: string }> };

type KnowledgeManagerProps = {
  role: "admin" | "teacher";
  courses: CourseOption[];
  /** Server-side search index configuration; without it materials are ready as text only. */
  embeddingConfigured: boolean;
  /** Base path of the material detail page (review text, links, versions). Omit to show no detail links. */
  detailBase?: string;
};

export const CODE_EXTENSIONS = ["py", "js", "ts", "sql", "r", "java", "c", "cpp", "go", "sh"];
export const KNOWLEDGE_ACCEPT = [".pdf", ".docx", ".txt", ".md", ".markdown", ".ipynb", ...CODE_EXTENSIONS.map((ext) => `.${ext}`)].join(",");

const SCOPE_LABEL: Record<Scope, string> = {
  PLATFORM: "Platform-wide",
  COURSE: "Course",
  LESSON: "Lesson",
  TEACHER_PRIVATE: "Private (only me)"
};
export const STATUS: Record<Status, { label: string; variant: "neutral" | "primary" | "success" | "error" }> = {
  PENDING: { label: "Waiting", variant: "neutral" },
  PROCESSING: { label: "Processing", variant: "primary" },
  COMPLETED: { label: "Ready", variant: "success" },
  FAILED: { label: "Failed", variant: "error" }
};

export function formatSize(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** The MIME type sent for a file. Code and notebooks get a fixed type (browsers report e.g. .ts as video/mp2t). */
export function mimeFor(file: File) {
  const extension = /\.([A-Za-z0-9]+)$/.exec(file.name)?.[1]?.toLowerCase() ?? "";
  if (extension === "ipynb") return "application/x-ipynb+json";
  if (CODE_EXTENSIONS.includes(extension) || extension === "txt") return "text/plain";
  if (extension === "md" || extension === "markdown") return "text/markdown";
  return file.type;
}

export async function json<T>(response: Response) {
  const payload = (await response.json().catch(() => null)) as ({ ok?: boolean; error?: string } & T) | null;
  if (!response.ok || !payload || payload.ok === false) throw new Error(payload?.error ?? "Something went wrong. Please try again.");
  return payload;
}

/** Signed upload to private storage. Returns the stored object path. */
export async function uploadKnowledgeFile(file: File, onProgress?: (value: number) => void) {
  const mimeType = mimeFor(file);
  const signed = await json<{ uploadUrl: string; path: string }>(
    await fetch("/api/admin/storage/upload", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: file.name, contentType: mimeType || "application/octet-stream", folder: "knowledge-documents", fileSize: file.size })
    })
  );
  onProgress?.(25);
  const put = await fetch(signed.uploadUrl, { method: "PUT", headers: { "Content-Type": mimeType || "application/octet-stream" }, body: file });
  if (!put.ok) throw new Error("The upload didn't complete. Please try again.");
  onProgress?.(70);
  return { storagePath: signed.path, filename: file.name, mimeType, fileSize: file.size };
}

export function KnowledgeManager({ role, courses, embeddingConfigured, detailBase }: KnowledgeManagerProps) {
  const T = useT();
  const scopes: Scope[] = role === "admin" ? ["PLATFORM", "COURSE", "LESSON"] : ["COURSE", "LESSON", "TEACHER_PRIVATE"];
  const [documents, setDocuments] = React.useState<KnowledgeDocumentRow[]>([]);
  const [loadState, setLoadState] = React.useState<"loading" | "ready" | "error">("loading");
  const [source, setSource] = React.useState<"file" | "github">("file");
  const [file, setFile] = React.useState<File | null>(null);
  const [githubUrl, setGithubUrl] = React.useState("");
  const [title, setTitle] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [topic, setTopic] = React.useState("");
  const [scope, setScope] = React.useState<Scope>(scopes[0]);
  const [courseId, setCourseId] = React.useState(courses[0]?.id ?? "");
  const [lessonId, setLessonId] = React.useState("");
  const [teachersOnly, setTeachersOnly] = React.useState(false);
  const [progress, setProgress] = React.useState<number | null>(null);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [filter, setFilter] = React.useState("");
  const fileInput = React.useRef<HTMLInputElement>(null);

  const lessons = courses.find((course) => course.id === courseId)?.lessons ?? [];

  const load = React.useCallback(async () => {
    try {
      const payload = await json<{ documents: KnowledgeDocumentRow[] }>(await fetch("/api/knowledge/documents", { cache: "no-store" }));
      setDocuments(payload.documents);
      setLoadState("ready");
    } catch {
      setLoadState("error");
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  // While anything is waiting or processing, refresh its status every few seconds.
  const busy = documents.some((document) => document.status === "PENDING" || document.status === "PROCESSING");
  React.useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => void load(), 3000);
    return () => window.clearInterval(timer);
  }, [busy, load]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setFormError(null);
    if (source === "file" && !file) return setFormError(T("Choose a file to upload."));
    if (source === "github" && !githubUrl.trim()) return setFormError(T("Paste a GitHub link."));
    if ((scope === "COURSE" || scope === "LESSON") && !courseId) return setFormError(T("Choose a course."));
    if (scope === "LESSON" && !lessonId) return setFormError(T("Choose a lesson."));

    const common = {
      title: title.trim() || undefined,
      description: description.trim() || undefined,
      topic: topic.trim() || undefined,
      scope,
      visibility: scope === "TEACHER_PRIVATE" || teachersOnly ? "TEACHERS_ONLY" : "STUDENTS",
      ...(scope === "COURSE" || scope === "LESSON" ? { courseId } : {}),
      ...(scope === "LESSON" ? { lessonId } : {})
    };
    try {
      setProgress(5);
      let body: Record<string, unknown>;
      if (source === "file") {
        const uploaded = await uploadKnowledgeFile(file!, setProgress);
        body = { ...uploaded, ...common };
      } else {
        setProgress(30);
        body = { source: "github", githubUrl: githubUrl.trim(), ...common };
      }
      await json(await fetch("/api/knowledge/documents", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
      setProgress(100);
      toast({ title: T("Material added"), description: T("It's being processed. It's ready to use when it shows Ready.") });
      setFile(null);
      setGithubUrl("");
      setTitle("");
      setDescription("");
      setTopic("");
      if (fileInput.current) fileInput.current.value = "";
      await load();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : T("The material couldn't be added."));
    } finally {
      setProgress(null);
    }
  }

  async function remove(document: KnowledgeDocumentRow) {
    try {
      await json(await fetch(`/api/knowledge/documents/${document.id}`, { method: "DELETE" }));
      toast({ title: T("Material deleted") });
      await load();
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : T("The material couldn't be deleted."), variant: "error" });
    }
  }

  async function retry(document: KnowledgeDocumentRow) {
    try {
      await json(await fetch(`/api/knowledge/documents/${document.id}/reprocess`, { method: "POST" }));
      await load();
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : T("The material couldn't be processed again."), variant: "error" });
    }
  }

  const canChange = (document: KnowledgeDocumentRow) => role === "admin" || document.scope !== "PLATFORM";

  const query = filter.trim().toLowerCase();
  const rows = query
    ? documents.filter((document) =>
        [document.title, document.topic, document.originalFilename, document.course?.title, document.lesson?.title].some((value) => value?.toLowerCase().includes(query))
      )
    : documents;

  const columns: DataTableColumn<KnowledgeDocumentRow>[] = [
    {
      key: "title",
      header: T("Material"),
      mobile: "title",
      cell: (document) => (
        <div className="flex min-w-0 flex-col">
          {detailBase ? (
            <Link href={`${detailBase}/${document.id}`} className="truncate font-medium text-primary hover:underline">
              {document.title}
            </Link>
          ) : (
            <span className="truncate font-medium">{document.title}</span>
          )}
          <span className="truncate text-xs text-muted-foreground">
            {document.sourceType === "GITHUB" ? `GitHub · ${document.originalFilename}` : `${document.originalFilename} · ${formatSize(document.fileSize)}`}
            {document.version > 1 ? ` · v${document.version}` : ""}
          </span>
          {document.topic ? <span className="truncate text-xs text-muted-foreground">{T("Topic: {topic}", { topic: document.topic })}</span> : null}
        </div>
      )
    },
    {
      key: "scope",
      header: T("Used for"),
      mobile: "detail",
      cell: (document) => (
        <div className="flex flex-col text-sm">
          <span>
            {T(SCOPE_LABEL[document.scope])}
            {document.lesson ? `: ${document.lesson.title}` : document.course ? `: ${document.course.title}` : ""}
          </span>
          {document._count.lessonLinks > 0 ? (
            <span className="text-xs text-muted-foreground">{T("Linked to {count} lessons", { count: document._count.lessonLinks })}</span>
          ) : null}
          <span className="text-xs text-muted-foreground">{document.visibility === "TEACHERS_ONLY" ? T("Teachers only") : T("Students can get answers from it")}</span>
        </div>
      )
    },
    {
      key: "status",
      header: T("Status"),
      mobile: "detail",
      cell: (document) => (
        <div className="flex flex-col gap-1">
          <Badge variant={STATUS[document.status].variant} className="w-fit">
            {T(STATUS[document.status].label)}
          </Badge>
          {document.status === "COMPLETED" ? (
            <span className="text-xs text-muted-foreground">
              {T("{count} passages", { count: document.chunkCount })}
              {document.pageCount ? ` · ${T("{count} pages", { count: document.pageCount })}` : ""}
              {!document.embeddingModel ? ` · ${T("text only")}` : ""}
            </span>
          ) : null}
          {document.textEditedAt ? <span className="text-xs text-muted-foreground">{T("Text corrected")}</span> : null}
          {document.status === "FAILED" && document.errorMessage ? <span className="text-xs text-error">{document.errorMessage}</span> : null}
        </div>
      )
    },
    {
      key: "uploaded",
      header: T("Added"),
      mobile: "hidden",
      cell: (document) => (
        <span className="text-sm text-muted-foreground">
          {formatShortDate(document.createdAt)} · {document.uploadedBy.name}
        </span>
      )
    }
  ];

  return (
    <div className="flex flex-col gap-6">
      {!embeddingConfigured ? (
        <Alert variant="info" title={T("Search index isn't configured")}>
          {T("Materials are processed as text and can be reviewed, linked to lessons and used for study guides. ERA Tutor search starts working when an embedding provider is set on the server.")}
        </Alert>
      ) : null}

      <form onSubmit={submit} className="grid gap-4 rounded-xl border border-border bg-card p-4 sm:grid-cols-2" aria-label={T("Add a material")}>
        <div role="tablist" aria-label={T("Source")} className="flex gap-2 sm:col-span-2">
          {(
            [
              ["file", <FileUp key="i" />, T("Upload a file")],
              ["github", <GitBranch key="i" />, T("GitHub link")]
            ] as const
          ).map(([value, icon, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={source === value}
              onClick={() => (setSource(value), setFormError(null))}
              className={cn(
                "inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm [&_svg]:size-4",
                source === value ? "border-primary bg-primary/10 font-medium text-primary" : "border-border text-muted-foreground hover:bg-muted"
              )}
            >
              {icon}
              {label}
            </button>
          ))}
        </div>
        {source === "file" ? (
          <Field id="kb-file" label={T("File")} hint={T("PDF, DOCX, TXT, Markdown, Jupyter notebook (.ipynb) or code (.py, .js, .ts, .sql, .r, .java, .c, .cpp, .go, .sh), up to 20 MB.")} className="sm:col-span-2">
            <Input id="kb-file" ref={fileInput} type="file" accept={KNOWLEDGE_ACCEPT} onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
          </Field>
        ) : (
          <Field id="kb-github" label={T("GitHub link")} hint={T("A public repository, folder or file, e.g. https://github.com/owner/repo/tree/main/lessons. Up to 40 text files.")} className="sm:col-span-2">
            <Input id="kb-github" type="url" inputMode="url" placeholder="https://github.com/…" value={githubUrl} maxLength={600} onChange={(event) => setGithubUrl(event.target.value)} />
          </Field>
        )}
        <Field id="kb-title" label={T("Title")} hint={T("Optional. Defaults to the file name.")}>
          <Input id="kb-title" value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} />
        </Field>
        <Field id="kb-topic" label={T("Topic")} hint={T("Optional, e.g. Loops or SQL joins.")}>
          <Input id="kb-topic" value={topic} maxLength={120} onChange={(event) => setTopic(event.target.value)} />
        </Field>
        <Field id="kb-description" label={T("Description")} hint={T("Optional. What this material covers.")} className="sm:col-span-2">
          <Textarea id="kb-description" rows={2} value={description} maxLength={2000} onChange={(event) => setDescription(event.target.value)} />
        </Field>
        <Field id="kb-scope" label={T("Who is it for?")}>
          <Select id="kb-scope" value={scope} onChange={(event) => setScope(event.target.value as Scope)}>
            {scopes.map((value) => (
              <option key={value} value={value}>
                {T(SCOPE_LABEL[value])}
              </option>
            ))}
          </Select>
        </Field>
        {scope === "COURSE" || scope === "LESSON" ? (
          <Field id="kb-course" label={T("Course")}>
            <Select id="kb-course" value={courseId} onChange={(event) => (setCourseId(event.target.value), setLessonId(""))}>
              {courses.length === 0 ? <option value="">{T("No courses available")}</option> : null}
              {courses.map((course) => (
                <option key={course.id} value={course.id}>
                  {course.title}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        {scope === "LESSON" ? (
          <Field id="kb-lesson" label={T("Lesson")}>
            <Select id="kb-lesson" value={lessonId} onChange={(event) => setLessonId(event.target.value)}>
              <option value="">{T("Choose a lesson")}</option>
              {lessons.map((lesson) => (
                <option key={lesson.id} value={lesson.id}>
                  {lesson.title}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        {scope !== "TEACHER_PRIVATE" ? (
          <label className="flex items-start gap-2 text-sm sm:col-span-2">
            <input type="checkbox" className="mt-1" checked={teachersOnly} onChange={(event) => setTeachersOnly(event.target.checked)} />
            <span>
              {T("Teachers only")}
              <span className="block text-xs text-muted-foreground">{T("For answer keys, assessments and teacher notes. Students never see it: not in ERA Tutor, not in study guides.")}</span>
            </span>
          </label>
        ) : null}
        {formError ? (
          <Alert variant="error" className="sm:col-span-2">
            {formError}
          </Alert>
        ) : null}
        <div className="flex items-center gap-3 sm:col-span-2">
          <Button type="submit" loading={progress !== null}>
            <Upload />
            {T("Add material")}
          </Button>
          {progress !== null ? <Progress value={progress} label={T("Upload progress")} className="max-w-xs flex-1" /> : null}
        </div>
      </form>

      {documents.length > 5 ? (
        <Field id="kb-filter" label={T("Find a material")} className="max-w-sm">
          <Input id="kb-filter" type="search" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder={T("Title, topic, course or lesson")} />
        </Field>
      ) : null}

      {loadState === "error" ? (
        <Alert variant="error">{T("The materials couldn't load. Refresh the page to try again.")}</Alert>
      ) : (
        <DataTable
          caption={T("Learning materials")}
          columns={columns}
          rows={rows}
          getRowKey={(document) => document.id}
          emptyState={<p className="py-6 text-center text-sm text-muted-foreground">{loadState === "loading" ? T("Loading materials…") : T("No materials yet.")}</p>}
          rowActions={(document) =>
            canChange(document) ? (
              <div className="flex items-center gap-1">
                {document.status === "FAILED" ? (
                  <Button variant="ghost" size="sm" onClick={() => void retry(document)} aria-label={T("Process {title} again", { title: document.title })}>
                    <RotateCcw />
                    {T("Retry")}
                  </Button>
                ) : null}
                <ConfirmDialog
                  trigger={
                    <Button variant="ghost" size="sm" aria-label={T("Delete {title}", { title: document.title })}>
                      <Trash2 />
                    </Button>
                  }
                  title={T("Delete this material?")}
                  description={T("{title} and its indexed passages will be removed. Assistants and study guides will stop using it.", { title: document.title })}
                  confirmLabel={T("Delete material")}
                  destructive
                  onConfirm={() => remove(document)}
                />
              </div>
            ) : null
          }
        />
      )}
    </div>
  );
}
