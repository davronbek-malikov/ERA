import { createHash } from "node:crypto";

import { after } from "next/server";
import { Prisma, type KnowledgeScope, type KnowledgeVisibility } from "@prisma/client";

import { createApiErrorResponse } from "@/lib/app-errors";
import { prisma } from "@/lib/prisma";
import { assertRateLimit, getUserRateLimitKeyParts } from "@/lib/rate-limit";
import { retryOnDatabaseFailure } from "@/lib/server-data";
import { getUserStoragePrefix, isSafeStoragePath, storagePathFolder } from "@/lib/storage";
import { invalid, RequestError } from "@/lib/validation";
import { authErrors, getStudioScope, requireTeacherCourseOwnership, studioCourseWhere, type AuthUser } from "@/server/authz";
import { manageableDocumentsWhere, requireManageableDocument, resolveUploadTarget } from "@/server/knowledge/access";
import { IngestionError, validateDeclaredFile, validateFileBytes } from "@/server/knowledge/extract";
import { fetchGithubSnapshot, githubUrl, parseGithubUrl } from "@/server/knowledge/github";
import { downloadKnowledgeObject, knowledgeDocumentSelect, processKnowledgeDocument } from "@/server/knowledge/ingest";
import { bucketForStoragePath, deleteStorageObject } from "@/server/storage";

/*
 * Teacher learning materials (Phase 3). The Knowledge Base is the one library: a material is a KnowledgeDocument.
 * This module adds what teachers need on top of upload/list/delete:
 *  - review the extracted text and correct it (the correction is what gets used from then on);
 *  - title / description / topic;
 *  - link a material to one or more of the teacher's own lessons;
 *  - a new file version, or a GitHub refresh (version +1 when the content changed), re-processed automatically;
 *  - GitHub sources (public repositories, pinned to a commit).
 * Permissions come from src/server/knowledge/access.ts: a teacher sees and changes only their own courses' and their
 * own private materials (platform materials are read-only), and links only to lessons of their own courses.
 */

export const MAX_EDITED_TEXT_CHARS = 400_000;

/** Safe HTTP response for a validation / GitHub error, or null for other errors. */
export function ingestionErrorResponse(error: unknown) {
  if (!(error instanceof IngestionError)) return null;
  if (error.logDetail) console.error(`[knowledge] ${error.code}: ${error.logDetail}`);
  const status =
    error.code === "file-too-large" || error.code === "github-too-large" ? 413 : error.code === "duplicate" ? 409 : error.code === "github-failed" ? 502 : 400;
  return createApiErrorResponse(status, error.code, error.message);
}

export const knowledgeDetailSelect = {
  ...knowledgeDocumentSelect,
  extractedText: true,
  lessonLinks: {
    orderBy: { createdAt: "asc" },
    select: { lessonId: true, createdAt: true, lesson: { select: { title: true, position: true, course: { select: { id: true, title: true } } } } }
  }
} satisfies Prisma.KnowledgeDocumentSelect;

function optionalText(value: unknown, field: string, max: number): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw invalid(`invalid-${field}`, `${field} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw invalid(`invalid-${field}`, `${field} is too long (max ${max} characters).`);
  return trimmed || null;
}

/** Puts a document back to PENDING and processes it after the response. `bytes` skips the storage download. */
export async function queueProcessing(documentId: string, bytes?: Uint8Array) {
  await retryOnDatabaseFailure(() =>
    prisma.knowledgeDocument.update({ where: { id: documentId }, data: { status: "PENDING", errorCode: null, errorMessage: null, attempts: 0 } })
  );
  after(async () => {
    await processKnowledgeDocument(documentId, bytes ? async () => bytes : undefined);
  });
}

/** A material this user may view (managers: own courses, own private, platform). Others' are "not found". */
export async function getViewableMaterial(user: AuthUser, documentId: string) {
  const where = await manageableDocumentsWhere(user);
  const document = await retryOnDatabaseFailure(() =>
    prisma.knowledgeDocument.findFirst({ where: { AND: [where, { id: documentId }] }, select: knowledgeDetailSelect })
  );
  if (!document) throw authErrors.notFound("Document not found.");
  return document;
}

function assertNotProcessing(status: string) {
  if (status === "PROCESSING") throw new RequestError(409, "processing", "This material is being processed. Try again in a moment.");
}

/** Title, description, topic, and the reviewed text. A text correction re-processes the material from that text. */
export async function updateMaterial(user: AuthUser, documentId: string, body: Record<string, unknown>) {
  const document = await requireManageableDocument(user, documentId);
  const title = optionalText(body.title, "title", 200);
  if (title === null) throw invalid("invalid-title", "Title can't be empty.");
  const description = optionalText(body.description, "description", 2000);
  const topic = optionalText(body.topic, "topic", 120);
  const data: Prisma.KnowledgeDocumentUpdateInput = {};
  if (title !== undefined) data.title = title;
  if (description !== undefined) data.description = description;
  if (topic !== undefined) data.topic = topic;

  let reprocess = false;
  if (body.extractedText !== undefined) {
    if (typeof body.extractedText !== "string") throw invalid("invalid-extractedText", "The text must be text.");
    const text = body.extractedText.replace(/\r\n?/g, "\n");
    if (!text.trim()) throw invalid("invalid-extractedText", "The text can't be empty.");
    if (text.length > MAX_EDITED_TEXT_CHARS) throw invalid("invalid-extractedText", "The text is too long.");
    assertNotProcessing(document.status);
    data.extractedText = text;
    data.textEditedAt = new Date();
    data.textEditedById = user.id;
    reprocess = true;
  } else if (body.resetText === true) {
    // Back to the text extracted from the file (GitHub text is reset by a refresh instead).
    const current = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: document.id }, select: { sourceType: true, textEditedAt: true } });
    if (current.sourceType !== "FILE") throw invalid("not-resettable", "Refresh a GitHub material to get its original text.");
    if (current.textEditedAt) {
      assertNotProcessing(document.status);
      data.textEditedAt = null;
      data.textEditedById = null;
      reprocess = true;
    }
  }

  await retryOnDatabaseFailure(() => prisma.knowledgeDocument.update({ where: { id: document.id }, data }));
  if (reprocess) await queueProcessing(document.id);
  return getViewableMaterial(user, document.id);
}

/** Lessons this user may link materials to (their own courses; admins: all). */
export async function linkableLessons(user: AuthUser) {
  const where = studioCourseWhere(await getStudioScope(user));
  if (!where) return [];
  return retryOnDatabaseFailure(() =>
    prisma.course.findMany({
      where,
      orderBy: { title: "asc" },
      take: 100,
      select: { id: true, title: true, lessons: { orderBy: { position: "asc" }, select: { id: true, title: true, position: true } } }
    })
  );
}

async function requireOwnLesson(user: AuthUser, lessonId: string) {
  const lesson = await retryOnDatabaseFailure(() => prisma.lesson.findUnique({ where: { id: lessonId }, select: { id: true, courseId: true } }));
  if (!lesson) throw authErrors.notFound("Lesson not found.");
  await requireTeacherCourseOwnership(user, lesson.courseId);
  return lesson;
}

/** Links a material the user can see to one of their own lessons (idempotent). */
export async function linkLesson(user: AuthUser, documentId: string, lessonId: string) {
  await getViewableMaterial(user, documentId);
  await requireOwnLesson(user, lessonId);
  await retryOnDatabaseFailure(() =>
    prisma.knowledgeDocumentLesson.upsert({
      where: { documentId_lessonId: { documentId, lessonId } },
      create: { documentId, lessonId, linkedById: user.id },
      update: {}
    })
  );
  return getViewableMaterial(user, documentId);
}

export async function unlinkLesson(user: AuthUser, documentId: string, lessonId: string) {
  await getViewableMaterial(user, documentId);
  await requireOwnLesson(user, lessonId);
  await retryOnDatabaseFailure(() => prisma.knowledgeDocumentLesson.deleteMany({ where: { documentId, lessonId } }));
  return getViewableMaterial(user, documentId);
}

async function assertNoDuplicate(user: AuthUser, contentHash: string, target: { scope: KnowledgeScope; courseId: string | null; lessonId: string | null }, exceptId?: string) {
  const duplicate = await retryOnDatabaseFailure(() =>
    prisma.knowledgeDocument.findFirst({
      where: {
        contentHash,
        scope: target.scope,
        courseId: target.courseId,
        lessonId: target.lessonId,
        ...(target.scope === "TEACHER_PRIVATE" ? { uploadedById: user.id } : {}),
        status: { not: "FAILED" },
        ...(exceptId ? { id: { not: exceptId } } : {})
      },
      select: { id: true }
    })
  );
  if (duplicate) throw new IngestionError("duplicate");
}

function githubRateLimit(user: AuthUser) {
  return assertRateLimit({ scope: "knowledge-github", maxAttempts: 20, windowMs: 60 * 60_000, cooldownMs: 10 * 60_000, keyParts: getUserRateLimitKeyParts(user.id) });
}

/** Registers a GitHub repository / folder / file as a material: fetched now, pinned to its commit, then processed. */
export async function registerGithubMaterial(
  user: AuthUser,
  input: { url: string; title?: string; description?: string | null; topic?: string | null; scope: KnowledgeScope; visibility: KnowledgeVisibility; courseId?: string; lessonId?: string }
) {
  const source = parseGithubUrl(input.url);
  const target = await resolveUploadTarget(user, input);
  await githubRateLimit(user);
  const snapshot = await fetchGithubSnapshot(source);
  const contentHash = createHash("sha256").update(snapshot.text).digest("hex");
  await assertNoDuplicate(user, contentHash, target);

  const label = `${source.owner}/${source.repo}${source.path ? `/${source.path}` : ""}`;
  const document = await retryOnDatabaseFailure(() =>
    prisma.knowledgeDocument.create({
      data: {
        title: input.title?.trim().slice(0, 200) || label,
        description: input.description ?? null,
        topic: input.topic ?? null,
        originalFilename: label.slice(0, 180),
        fileType: "github",
        mimeType: "text/markdown",
        fileSize: snapshot.bytes,
        storagePath: null,
        contentHash,
        sourceType: "GITHUB",
        // The link keeps the ref the teacher chose (or none: follow the default branch); the commit is pinned.
        githubUrl: githubUrl(source),
        githubRef: snapshot.ref,
        githubCommit: snapshot.commit,
        extractedText: snapshot.text,
        ...target,
        uploadedById: user.id
      },
      select: { id: true }
    })
  );
  after(async () => {
    await processKnowledgeDocument(document.id);
  });
  return getViewableMaterial(user, document.id);
}

/** Fetches the GitHub source again. A new commit with changed text becomes version +1 and is re-processed. */
export async function refreshGithubMaterial(user: AuthUser, documentId: string) {
  const document = await requireManageableDocument(user, documentId);
  const current = await prisma.knowledgeDocument.findUniqueOrThrow({
    where: { id: document.id },
    select: { sourceType: true, githubUrl: true, githubCommit: true, contentHash: true, status: true }
  });
  if (current.sourceType !== "GITHUB" || !current.githubUrl) throw invalid("not-github", "Only GitHub materials can be refreshed.");
  assertNotProcessing(current.status);
  await githubRateLimit(user);
  const snapshot = await fetchGithubSnapshot(current.githubUrl);
  const contentHash = createHash("sha256").update(snapshot.text).digest("hex");
  if (snapshot.commit === current.githubCommit || contentHash === current.contentHash) {
    if (snapshot.commit !== current.githubCommit) {
      await prisma.knowledgeDocument.update({ where: { id: document.id }, data: { githubCommit: snapshot.commit, githubRef: snapshot.ref } });
    }
    return { changed: false, document: await getViewableMaterial(user, document.id) };
  }
  await retryOnDatabaseFailure(() =>
    prisma.knowledgeDocument.update({
      where: { id: document.id },
      data: {
        githubRef: snapshot.ref,
        githubCommit: snapshot.commit,
        extractedText: snapshot.text,
        contentHash,
        fileSize: snapshot.bytes,
        version: { increment: 1 },
        textEditedAt: null,
        textEditedById: null
      }
    })
  );
  await queueProcessing(document.id);
  return { changed: true, document: await getViewableMaterial(user, document.id) };
}

/** Replaces a file material's file (already uploaded to storage). Same content → 409; otherwise version +1. */
export async function newFileVersion(user: AuthUser, documentId: string, input: { filename: string; mimeType: string; fileSize: number; storagePath: string }) {
  const document = await requireManageableDocument(user, documentId);
  const current = await prisma.knowledgeDocument.findUniqueOrThrow({
    where: { id: document.id },
    select: { sourceType: true, contentHash: true, status: true, storagePath: true, scope: true, courseId: true, lessonId: true }
  });
  if (current.sourceType !== "FILE") throw invalid("not-file", "Refresh a GitHub material instead.");
  assertNotProcessing(current.status);
  const fileType = validateDeclaredFile(input.filename, input.mimeType, input.fileSize);
  if (!isSafeStoragePath(input.storagePath) || storagePathFolder(input.storagePath) !== "knowledge-documents" || !input.storagePath.startsWith(getUserStoragePrefix(user.id))) {
    throw invalid("invalid-storagePath", "Upload the file first.");
  }
  await assertRateLimit({ scope: "knowledge-upload", maxAttempts: 30, windowMs: 60 * 60_000, cooldownMs: 10 * 60_000, keyParts: getUserRateLimitKeyParts(user.id) });
  const bytes = await downloadKnowledgeObject(input.storagePath);
  validateFileBytes(fileType, bytes);
  const contentHash = createHash("sha256").update(bytes).digest("hex");
  if (contentHash === current.contentHash) throw new RequestError(409, "same-version", "This file is the same as the current version.");
  await assertNoDuplicate(user, contentHash, current, document.id);

  await retryOnDatabaseFailure(() =>
    prisma.knowledgeDocument.update({
      where: { id: document.id },
      data: {
        originalFilename: input.filename,
        fileType,
        mimeType: input.mimeType || "text/plain",
        fileSize: bytes.byteLength,
        storagePath: input.storagePath,
        contentHash,
        version: { increment: 1 },
        extractedText: null,
        textEditedAt: null,
        textEditedById: null
      }
    })
  );
  await queueProcessing(document.id, bytes);
  if (current.storagePath && current.storagePath !== input.storagePath) {
    try {
      await deleteStorageObject(bucketForStoragePath(current.storagePath), current.storagePath);
    } catch (error) {
      console.error(`[knowledge] could not delete old version file for ${document.id}: ${error instanceof Error ? error.message : "unknown"}`);
    }
  }
  return getViewableMaterial(user, document.id);
}
