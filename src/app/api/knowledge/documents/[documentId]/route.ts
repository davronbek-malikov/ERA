import { NextRequest } from "next/server";

import { createApiSuccessResponse } from "@/lib/app-errors";
import { prisma } from "@/lib/prisma";
import { retryOnDatabaseFailure } from "@/lib/server-data";
import { isValidId, readJsonObject } from "@/lib/validation";
import { assertSameOrigin, authErrors, requireAuthenticatedUser, toApiErrorResponse } from "@/server/authz";
import { requireManageableDocument } from "@/server/knowledge/access";
import { getViewableMaterial, ingestionErrorResponse, updateMaterial } from "@/server/knowledge/materials";
import { bucketForStoragePath, deleteStorageObject } from "@/server/storage";

type RouteProps = { params: Promise<{ documentId: string }> };

/** One material: metadata, status, reviewable text and lesson links (managers who may see it only). */
export async function GET(_request: NextRequest, { params }: RouteProps) {
  try {
    const user = await requireAuthenticatedUser();
    const { documentId } = await params;
    if (!isValidId(documentId)) throw authErrors.notFound("Document not found.");
    const document = await getViewableMaterial(user, documentId);
    return createApiSuccessResponse({ document });
  } catch (error) {
    return toApiErrorResponse(error, { code: "knowledge-unavailable", message: "The Knowledge Base is temporarily unavailable.", log: "knowledge-get" });
  }
}

/** Title, description, topic, or a corrected text (re-processed from that text). `resetText: true` undoes a correction. */
export async function PATCH(request: NextRequest, { params }: RouteProps) {
  try {
    assertSameOrigin(request);
    const user = await requireAuthenticatedUser();
    const { documentId } = await params;
    if (!isValidId(documentId)) throw authErrors.notFound("Document not found.");
    const body = await readJsonObject(request, 1024 * 1024);
    const document = await updateMaterial(user, documentId, body);
    return createApiSuccessResponse({ document });
  } catch (error) {
    return ingestionErrorResponse(error) ?? toApiErrorResponse(error, { code: "knowledge-update-failed", message: "The material couldn't be saved. Please try again.", log: "knowledge-update" });
  }
}

/** Deletes a document, its chunks and vectors (cascade) and then its stored file. */
export async function DELETE(request: NextRequest, { params }: RouteProps) {
  try {
    assertSameOrigin(request);
    const user = await requireAuthenticatedUser();
    const { documentId } = await params;
    if (!isValidId(documentId)) throw authErrors.notFound("Document not found.");
    const document = await requireManageableDocument(user, documentId);

    await retryOnDatabaseFailure(() => prisma.knowledgeDocument.delete({ where: { id: document.id } }));
    try {
      // GitHub sources have no stored file.
      if (document.storagePath) await deleteStorageObject(bucketForStoragePath(document.storagePath), document.storagePath);
    } catch (error) {
      // The record and its vectors are gone; an orphaned file is logged for cleanup, not shown to the user.
      console.error(`[knowledge] could not delete stored file for ${document.id}: ${error instanceof Error ? error.message : "unknown"}`);
    }
    return createApiSuccessResponse({ deleted: true });
  } catch (error) {
    return toApiErrorResponse(error, { code: "knowledge-delete-failed", message: "The document couldn't be deleted. Please try again.", log: "knowledge-delete" });
  }
}
