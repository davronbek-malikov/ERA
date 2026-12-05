"use client";

import * as React from "react";
import { ExternalLink, GitBranch, Link2, RefreshCw, Save, Undo2, Unlink, Upload } from "lucide-react";

import { useT } from "@/components/i18n/locale-provider";
import { formatSize, json, KNOWLEDGE_ACCEPT, STATUS, uploadKnowledgeFile, type KnowledgeDocumentRow } from "@/components/knowledge/knowledge-manager";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { formatShortDate } from "@/lib/format";

/*
 * One learning material (Phase 3): review and correct the extracted text, edit title/topic/description, link it to
 * lessons, and add a new version (file) or check GitHub for changes. The server checks every permission again.
 */

export type MaterialDetailData = KnowledgeDocumentRow & {
  githubUrl: string | null;
  githubRef: string | null;
  extractedText: string | null;
  lessonLinks: Array<{ lessonId: string; lesson: { title: string; course: { id: string; title: string } } }>;
};

type LinkableCourse = { id: string; title: string; lessons: Array<{ id: string; title: string }> };

type Props = {
  initial: MaterialDetailData;
  /** False for materials this user can only read (teachers: platform materials). */
  canChange: boolean;
  courses: LinkableCourse[];
};

const MAX_TEXT = 400_000;

export function MaterialDetail({ initial, canChange, courses }: Props) {
  const T = useT();
  const [document, setDocument] = React.useState(initial);
  const [title, setTitle] = React.useState(initial.title);
  const [topic, setTopic] = React.useState(initial.topic ?? "");
  const [description, setDescription] = React.useState(initial.description ?? "");
  const [text, setText] = React.useState(initial.extractedText ?? "");
  const [textDirty, setTextDirty] = React.useState(false);
  const [courseId, setCourseId] = React.useState(courses[0]?.id ?? "");
  const [lessonId, setLessonId] = React.useState("");
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const versionInput = React.useRef<HTMLInputElement>(null);

  const apply = React.useCallback(
    (next: MaterialDetailData, options: { keepText?: boolean } = {}) => {
      setDocument(next);
      if (!options.keepText) {
        setText(next.extractedText ?? "");
        setTextDirty(false);
      }
    },
    []
  );

  const reload = React.useCallback(async () => {
    const payload = await json<{ document: MaterialDetailData }>(await fetch(`/api/knowledge/documents/${initial.id}`, { cache: "no-store" }));
    // Don't overwrite a correction the teacher is typing.
    apply(payload.document, { keepText: textDirty });
  }, [apply, initial.id, textDirty]);

  const processing = document.status === "PENDING" || document.status === "PROCESSING";
  React.useEffect(() => {
    if (!processing) return;
    const timer = window.setInterval(() => void reload().catch(() => undefined), 3000);
    return () => window.clearInterval(timer);
  }, [processing, reload]);

  async function run(label: string, action: () => Promise<void>) {
    setBusy(label);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : T("Something went wrong. Please try again."));
    } finally {
      setBusy(null);
    }
  }

  async function patchDocument(body: Record<string, unknown>) {
    const response = await fetch(`/api/knowledge/documents/${document.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return (await json<{ document: MaterialDetailData }>(response)).document;
  }

  const saveDetails = () =>
    run("details", async () => {
      apply(await patchDocument({ title, topic, description }), { keepText: textDirty });
      toast({ title: T("Saved") });
    });

  const saveText = () =>
    run("text", async () => {
      apply(await patchDocument({ extractedText: text }));
      toast({ title: T("Text saved"), description: T("The material is processed again from your corrected text.") });
    });

  const resetText = () =>
    run("reset", async () => {
      apply(await patchDocument({ resetText: true }));
      toast({ title: T("Corrections removed"), description: T("The text is extracted from the file again.") });
    });

  const link = (method: "POST" | "DELETE", targetLessonId: string) =>
    run(`link-${targetLessonId}`, async () => {
      const response = await fetch(`/api/knowledge/documents/${document.id}/lessons`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lessonId: targetLessonId })
      });
      apply((await json<{ document: MaterialDetailData }>(response)).document, { keepText: true });
      if (method === "POST") setLessonId("");
    });

  const uploadVersion = (file: File) =>
    run("version", async () => {
      const uploaded = await uploadKnowledgeFile(file);
      const response = await fetch(`/api/knowledge/documents/${document.id}/version`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(uploaded)
      });
      apply((await json<{ document: MaterialDetailData }>(response)).document);
      toast({ title: T("New version added"), description: T("It's being processed.") });
      if (versionInput.current) versionInput.current.value = "";
    });

  const refreshGithub = () =>
    run("refresh", async () => {
      const response = await fetch(`/api/knowledge/documents/${document.id}/refresh`, { method: "POST" });
      const result = await json<{ changed: boolean; document: MaterialDetailData }>(response);
      apply(result.document);
      toast({ title: result.changed ? T("New version found") : T("No changes on GitHub") });
    });

  const linkedIds = new Set(document.lessonLinks.map((item) => item.lessonId));
  const lessons = (courses.find((course) => course.id === courseId)?.lessons ?? []).filter((lesson) => !linkedIds.has(lesson.id));

  return (
    <div className="flex flex-col gap-6">
      {error ? <Alert variant="error">{error}</Alert> : null}

      <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4" aria-labelledby="material-about">
        <h2 id="material-about" className="text-base font-semibold">
          {T("About this material")}
        </h2>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge variant={STATUS[document.status].variant}>{T(STATUS[document.status].label)}</Badge>
          <span className="text-muted-foreground">v{document.version}</span>
          {document.status === "COMPLETED" ? (
            <span className="text-muted-foreground">
              {T("{count} passages", { count: document.chunkCount })}
              {!document.embeddingModel ? ` · ${T("text only")}` : ""}
            </span>
          ) : null}
          <span className="text-muted-foreground">
            · {T("Added")} {formatShortDate(document.createdAt)} · {document.uploadedBy.name}
          </span>
        </div>
        {document.sourceType === "GITHUB" && document.githubUrl ? (
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <GitBranch className="size-4 text-muted-foreground" aria-hidden="true" />
            <a href={document.githubUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
              {document.originalFilename}
              <ExternalLink className="size-3.5" aria-hidden="true" />
            </a>
            {document.githubRef ? <span className="text-muted-foreground">{document.githubRef}</span> : null}
            {document.githubCommit ? <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{document.githubCommit.slice(0, 7)}</code> : null}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            {document.originalFilename} · {formatSize(document.fileSize)}
            {document.pageCount ? ` · ${T("{count} pages", { count: document.pageCount })}` : ""}
          </p>
        )}
        {document.status === "FAILED" && document.errorMessage ? <Alert variant="error">{document.errorMessage}</Alert> : null}

        {canChange ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="md-title" label={T("Title")}>
              <Input id="md-title" value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} />
            </Field>
            <Field id="md-topic" label={T("Topic")}>
              <Input id="md-topic" value={topic} maxLength={120} onChange={(event) => setTopic(event.target.value)} />
            </Field>
            <Field id="md-description" label={T("Description")} className="sm:col-span-2">
              <Textarea id="md-description" rows={2} value={description} maxLength={2000} onChange={(event) => setDescription(event.target.value)} />
            </Field>
            <div className="sm:col-span-2">
              <Button onClick={saveDetails} loading={busy === "details"} disabled={!title.trim()}>
                <Save />
                {T("Save details")}
              </Button>
            </div>
          </div>
        ) : (
          <>
            {document.topic ? <p className="text-sm">{T("Topic: {topic}", { topic: document.topic })}</p> : null}
            {document.description ? <p className="text-sm text-muted-foreground">{document.description}</p> : null}
          </>
        )}
      </section>

      <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4" aria-labelledby="material-lessons">
        <h2 id="material-lessons" className="text-base font-semibold">
          {T("Linked lessons")}
        </h2>
        <p className="text-sm text-muted-foreground">
          {document.visibility === "TEACHERS_ONLY"
            ? T("This material is for teachers only, so study guides don't use it.")
            : T("Study guides for these lessons use this material.")}
        </p>
        {document.lessonLinks.length === 0 ? (
          <p className="text-sm text-muted-foreground">{T("Not linked to any lesson yet.")}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {document.lessonLinks.map((item) => (
              <li key={item.lessonId} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="block truncate font-medium">{item.lesson.title}</span>
                  <span className="block truncate text-xs text-muted-foreground">{item.lesson.course.title}</span>
                </span>
                {courses.some((course) => course.id === item.lesson.course.id) ? (
                  <Button variant="ghost" size="sm" onClick={() => link("DELETE", item.lessonId)} loading={busy === `link-${item.lessonId}`} aria-label={T("Unlink {title}", { title: item.lesson.title })}>
                    <Unlink />
                    {T("Unlink")}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {courses.length > 0 ? (
          <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <Field id="md-course" label={T("Course")}>
              <Select id="md-course" value={courseId} onChange={(event) => (setCourseId(event.target.value), setLessonId(""))}>
                {courses.map((course) => (
                  <option key={course.id} value={course.id}>
                    {course.title}
                  </option>
                ))}
              </Select>
            </Field>
            <Field id="md-lesson" label={T("Lesson")}>
              <Select id="md-lesson" value={lessonId} onChange={(event) => setLessonId(event.target.value)}>
                <option value="">{T("Choose a lesson")}</option>
                {lessons.map((lesson) => (
                  <option key={lesson.id} value={lesson.id}>
                    {lesson.title}
                  </option>
                ))}
              </Select>
            </Field>
            <Button onClick={() => link("POST", lessonId)} disabled={!lessonId} loading={busy === `link-${lessonId}`}>
              <Link2 />
              {T("Link")}
            </Button>
          </div>
        ) : null}
      </section>

      <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4" aria-labelledby="material-text">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="material-text" className="text-base font-semibold">
            {T("Extracted text")}
          </h2>
          {document.textEditedAt ? <Badge variant="primary">{T("Corrected {date}", { date: formatShortDate(document.textEditedAt) })}</Badge> : null}
        </div>
        <p className="text-sm text-muted-foreground">
          {T("This is the text ERA uses. Check it and fix extraction mistakes; code stays in ``` blocks. Saving processes the material again.")}
        </p>
        {document.extractedText === null && processing ? (
          <p className="text-sm text-muted-foreground">{T("The text appears here when processing finishes.")}</p>
        ) : (
          <>
            <Textarea
              aria-label={T("Extracted text")}
              className="min-h-[24rem] font-mono text-xs leading-relaxed"
              value={text}
              readOnly={!canChange}
              maxLength={MAX_TEXT}
              spellCheck={false}
              onChange={(event) => (setText(event.target.value), setTextDirty(true))}
            />
            <p className="text-xs text-muted-foreground">{T("{count} characters", { count: text.length.toLocaleString() })}</p>
            {canChange ? (
              <div className="flex flex-wrap gap-2">
                <Button onClick={saveText} disabled={!textDirty || !text.trim() || document.status === "PROCESSING"} loading={busy === "text"}>
                  <Save />
                  {T("Save corrected text")}
                </Button>
                {textDirty ? (
                  <Button variant="ghost" onClick={() => (setText(document.extractedText ?? ""), setTextDirty(false))}>
                    {T("Discard changes")}
                  </Button>
                ) : null}
                {document.textEditedAt && document.sourceType === "FILE" ? (
                  <Button variant="ghost" onClick={resetText} loading={busy === "reset"}>
                    <Undo2 />
                    {T("Use the file's text again")}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </section>

      {canChange ? (
        <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4" aria-labelledby="material-version">
          <h2 id="material-version" className="text-base font-semibold">
            {T("New version")}
          </h2>
          {document.sourceType === "GITHUB" ? (
            <>
              <p className="text-sm text-muted-foreground">{T("ERA keeps the commit it read. Check GitHub for a newer commit; a change becomes a new version.")}</p>
              <div>
                <Button variant="secondary" onClick={refreshGithub} loading={busy === "refresh"} disabled={processing}>
                  <RefreshCw />
                  {T("Check GitHub for changes")}
                </Button>
              </div>
            </>
          ) : (
            <Field id="md-version" label={T("Upload the updated file")} hint={T("The material keeps its links; the new file replaces the old one and is processed again.")}>
              <div className="flex items-center gap-2">
                <Input
                  id="md-version"
                  ref={versionInput}
                  type="file"
                  accept={KNOWLEDGE_ACCEPT}
                  disabled={busy === "version" || processing}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) void uploadVersion(file);
                  }}
                />
                {busy === "version" ? <Upload className="size-4 animate-pulse text-muted-foreground" aria-label={T("Uploading")} /> : null}
              </div>
            </Field>
          )}
        </section>
      ) : null}
    </div>
  );
}
