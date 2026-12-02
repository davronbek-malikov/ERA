import { prisma } from "@/lib/prisma";
import { RequestError } from "@/lib/validation";
import { enrollmentScope, requireStudentInScope, type ManagementActor } from "@/server/management/actor";
import { writeAudit } from "@/server/management/audit";

/*
 * "Zahira" (reserve). A student who stopped studying for a while (personal reasons) is put in reserve instead of
 * being removed: their ACTIVE enrollments keep status, payments, homework and course access, but they leave the
 * current student lists, the summary cards and the Telegram homework reminders, and appear on the Zahira page.
 * Bringing them back clears the mark. Only enrollments in the actor's scope are touched (a teacher reserves the
 * student for their own courses only). Every teacher may do this for their own students, like notes.
 */

const MAX_NOTE = 500;

export function parseReserveNote(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const note = value.trim().slice(0, MAX_NOTE);
  return note || null;
}

export async function reserveStudent(actor: ManagementActor, studentId: string, note: string | null) {
  const student = await requireStudentInScope(actor, studentId);
  return prisma.$transaction(async (tx) => {
    const enrollments = await tx.enrollment.findMany({
      where: { userId: student.id, status: "ACTIVE", reservedAt: null, ...enrollmentScope(actor) },
      select: { id: true }
    });
    if (!enrollments.length) {
      throw new RequestError(409, "nothing-to-reserve", "This student has no current course to put in reserve.");
    }
    const reservedAt = new Date();
    await tx.enrollment.updateMany({
      where: { id: { in: enrollments.map((enrollment) => enrollment.id) } },
      data: { reservedAt, reserveNote: note, reservedById: actor.user.id }
    });
    for (const enrollment of enrollments) {
      await writeAudit(tx, {
        actorId: actor.user.id,
        action: "enrollment.reserve",
        entityType: "enrollment",
        entityId: enrollment.id,
        before: { reservedAt: null },
        after: { reservedAt, reserveNote: note },
        source: "MANUAL"
      });
    }
    return { reserved: enrollments.length };
  });
}

export async function unreserveStudent(actor: ManagementActor, studentId: string) {
  const student = await requireStudentInScope(actor, studentId);
  return prisma.$transaction(async (tx) => {
    const enrollments = await tx.enrollment.findMany({
      where: { userId: student.id, reservedAt: { not: null }, ...enrollmentScope(actor) },
      select: { id: true, reservedAt: true, reserveNote: true }
    });
    if (!enrollments.length) throw new RequestError(409, "not-reserved", "This student is not in reserve.");
    await tx.enrollment.updateMany({
      where: { id: { in: enrollments.map((enrollment) => enrollment.id) } },
      data: { reservedAt: null, reserveNote: null, reservedById: null }
    });
    for (const enrollment of enrollments) {
      await writeAudit(tx, {
        actorId: actor.user.id,
        action: "enrollment.unreserve",
        entityType: "enrollment",
        entityId: enrollment.id,
        before: { reservedAt: enrollment.reservedAt, reserveNote: enrollment.reserveNote },
        after: { reservedAt: null },
        source: "MANUAL"
      });
    }
    return { returned: enrollments.length };
  });
}

/** Reserved students in scope, one row per student (their reserved courses grouped). */
export async function listReservedStudents(actor: ManagementActor) {
  const enrollments = await prisma.enrollment.findMany({
    where: { ...enrollmentScope(actor), reservedAt: { not: null } },
    orderBy: { reservedAt: "desc" },
    select: {
      reservedAt: true,
      reserveNote: true,
      user: { select: { id: true, name: true, telegram: true, phone: true } },
      course: { select: { title: true } },
      instructor: { select: { name: true } }
    }
  });
  const students = new Map<
    string,
    { id: string; name: string; telegram: string | null; phone: string | null; reservedAt: string; note: string | null; courses: string[]; teachers: string[] }
  >();
  for (const enrollment of enrollments) {
    const existing = students.get(enrollment.user.id);
    if (existing) {
      existing.courses.push(enrollment.course.title);
      if (enrollment.instructor && !existing.teachers.includes(enrollment.instructor.name)) existing.teachers.push(enrollment.instructor.name);
      existing.note ??= enrollment.reserveNote;
      continue;
    }
    students.set(enrollment.user.id, {
      ...enrollment.user,
      reservedAt: enrollment.reservedAt!.toISOString(),
      note: enrollment.reserveNote,
      courses: [enrollment.course.title],
      teachers: enrollment.instructor ? [enrollment.instructor.name] : []
    });
  }
  return [...students.values()];
}
