import type { NextRequest } from "next/server";

import { requireId } from "@/lib/validation";
import { handleManagementMutation } from "@/server/management/http";
import { parseReserveNote, reserveStudent, unreserveStudent } from "@/server/management/reserve";

type RouteProps = { params: Promise<{ studentId: string }> };

/** "Zahiraga olish": put the student's current courses (in the actor's scope) in reserve. Body: { note? }. */
export async function POST(request: NextRequest, { params }: RouteProps) {
  const { studentId } = await params;
  return handleManagementMutation(request, async ({ actor, body }) => reserveStudent(actor, requireId(studentId, "studentId"), parseReserveNote(body.note)));
}

/** "Zahiradan qaytarish": bring the student back to the current lists. */
export async function DELETE(request: NextRequest, { params }: RouteProps) {
  const { studentId } = await params;
  return handleManagementMutation(request, async ({ actor }) => unreserveStudent(actor, requireId(studentId, "studentId")), { bodyless: true });
}
