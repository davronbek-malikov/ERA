import { NextRequest } from "next/server";

import { createApiSuccessResponse } from "@/lib/app-errors";
import { isValidId } from "@/lib/validation";
import { assertSameOrigin, authErrors, requireAuthenticatedUser, toApiErrorResponse } from "@/server/authz";
import { ingestionErrorResponse, refreshGithubMaterial } from "@/server/knowledge/materials";

type RouteProps = { params: Promise<{ documentId: string }> };

/** Fetches a GitHub material again. `changed: true` means a new commit: version +1, re-processed. */
export async function POST(request: NextRequest, { params }: RouteProps) {
  try {
    assertSameOrigin(request);
    const user = await requireAuthenticatedUser();
    const { documentId } = await params;
    if (!isValidId(documentId)) throw authErrors.notFound("Document not found.");
    const result = await refreshGithubMaterial(user, documentId);
    return createApiSuccessResponse(result, result.changed ? 202 : 200);
  } catch (error) {
    return ingestionErrorResponse(error) ?? toApiErrorResponse(error, { code: "knowledge-refresh-failed", message: "The GitHub material couldn't be refreshed. Please try again.", log: "knowledge-refresh" });
  }
}
