import { NextRequest } from "next/server";

import { createApiSuccessResponse } from "@/lib/app-errors";
import { isValidId, readJsonObject, requireString } from "@/lib/validation";
import { assertSameOrigin, authErrors, requireAuthenticatedUser, toApiErrorResponse } from "@/server/authz";
import { ingestionErrorResponse, newFileVersion } from "@/server/knowledge/materials";

type RouteProps = { params: Promise<{ documentId: string }> };

/**
 * A new version of a file material. The file is uploaded first through /api/admin/storage/upload
 * ("knowledge-documents"); this replaces the material's file, bumps the version and re-processes it.
 */
export async function POST(request: NextRequest, { params }: RouteProps) {
  try {
    assertSameOrigin(request);
    const user = await requireAuthenticatedUser();
    const { documentId } = await params;
    if (!isValidId(documentId)) throw authErrors.notFound("Document not found.");
    const body = await readJsonObject(request, 8 * 1024);
    const document = await newFileVersion(user, documentId, {
      filename: requireString(body.filename, "filename", { max: 180 }),
      mimeType: typeof body.mimeType === "string" ? body.mimeType.trim().toLowerCase() : "",
      fileSize: typeof body.fileSize === "number" ? body.fileSize : Number.NaN,
      storagePath: requireString(body.storagePath, "storagePath", { max: 512 })
    });
    return createApiSuccessResponse({ document }, 202);
  } catch (error) {
    return ingestionErrorResponse(error) ?? toApiErrorResponse(error, { code: "knowledge-version-failed", message: "The new version couldn't be added. Please try again.", log: "knowledge-version" });
  }
}
