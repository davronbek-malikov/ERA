import { NextRequest } from "next/server";

import { createApiSuccessResponse } from "@/lib/app-errors";
import { isValidId, readJsonObject, requireId } from "@/lib/validation";
import { assertSameOrigin, authErrors, requireAuthenticatedUser, toApiErrorResponse } from "@/server/authz";
import { linkLesson, unlinkLesson } from "@/server/knowledge/materials";

type RouteProps = { params: Promise<{ documentId: string }> };

async function handle(request: NextRequest, { params }: RouteProps, action: "link" | "unlink") {
  try {
    assertSameOrigin(request);
    const user = await requireAuthenticatedUser();
    const { documentId } = await params;
    if (!isValidId(documentId)) throw authErrors.notFound("Document not found.");
    const body = await readJsonObject(request, 2 * 1024);
    const lessonId = requireId(body.lessonId, "lessonId");
    const document = action === "link" ? await linkLesson(user, documentId, lessonId) : await unlinkLesson(user, documentId, lessonId);
    return createApiSuccessResponse({ document });
  } catch (error) {
    return toApiErrorResponse(error, { code: "knowledge-link-failed", message: "The lesson link couldn't be changed. Please try again.", log: "knowledge-link" });
  }
}

/** Links the material to one of the teacher's own lessons: `{ lessonId }`. */
export function POST(request: NextRequest, props: RouteProps) {
  return handle(request, props, "link");
}

/** Removes the link: `{ lessonId }`. */
export function DELETE(request: NextRequest, props: RouteProps) {
  return handle(request, props, "unlink");
}
