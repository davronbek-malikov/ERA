import { UserRole, type HomeworkStatus, type Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { retryOnDatabaseFailure } from "@/lib/server-data";
import { courseScope, enrollmentScope, type ManagementActor } from "@/server/management/actor";
import { getManagementSummary } from "@/server/management/queries";

/*
 * Read models for the teacher portal pages (Dashboard, Assignments & submissions, Learning materials).
 * Every query starts from the actor's scope, so a teacher only sees their own students and courses.
 */

/** Homework waiting for the teacher: handed in (SUBMITTED) or sent back and handed in again (NEEDS_WORK). */
export const OPEN_HOMEWORK: HomeworkStatus[] = ["SUBMITTED", "NEEDS_WORK"];

/** Current students only: active enrollments that are not in reserve (Zahira). */
function openHomeworkWhere(actor: ManagementActor, statuses: HomeworkStatus[]): Prisma.HomeworkReviewWhereInput {
  return {
    status: { in: statuses },
    enrollment: { AND: [enrollmentScope(actor), { status: "ACTIVE", reservedAt: null, user: { role: UserRole.STUDENT } }] }
  };
}

export async function listHomeworkToCheck(actor: ManagementActor, statuses: HomeworkStatus[] = OPEN_HOMEWORK) {
  return retryOnDatabaseFailure(() =>
    prisma.homeworkReview.findMany({
      where: openHomeworkWhere(actor, statuses),
      orderBy: [{ submittedAt: "asc" }, { updatedAt: "asc" }],
      take: 300,
      select: {
        id: true,
        status: true,
        githubUrl: true,
        submittedAt: true,
        updatedAt: true,
        lesson: { select: { title: true, position: true } },
        enrollment: { select: { course: { select: { id: true, title: true } }, user: { select: { id: true, name: true } } } }
      }
    })
  );
}

export async function getTeacherPortalDashboard(actor: ManagementActor) {
  const [summary, toCheck, needsWork, courses, recent] = await Promise.all([
    getManagementSummary(actor),
    retryOnDatabaseFailure(() => prisma.homeworkReview.count({ where: openHomeworkWhere(actor, ["SUBMITTED"]) })),
    retryOnDatabaseFailure(() => prisma.homeworkReview.count({ where: openHomeworkWhere(actor, ["NEEDS_WORK"]) })),
    retryOnDatabaseFailure(() =>
      prisma.course.findMany({
        where: courseScope(actor),
        orderBy: [{ updatedAt: "desc" }],
        take: 6,
        select: { id: true, title: true, _count: { select: { lessons: true, enrollments: { where: { status: "ACTIVE", reservedAt: null } } } } }
      })
    ),
    retryOnDatabaseFailure(() =>
      prisma.lessonCompletion.findMany({
        where: { lesson: { course: courseScope(actor) }, user: { enrollments: { some: enrollmentScope(actor) } } },
        orderBy: { completedAt: "desc" },
        take: 8,
        select: { id: true, completedAt: true, user: { select: { id: true, name: true } }, lesson: { select: { title: true, course: { select: { title: true } } } } }
      })
    )
  ]);
  return { summary, homework: { toCheck, needsWork }, courses, recent };
}

/** Counts for the Learning materials entry page: study guides and knowledge-base files in the actor's courses. */
export async function getTeacherMaterialsSummary(actor: ManagementActor) {
  const lessonInScope = { course: courseScope(actor) };
  const [lessons, published, drafts, studyFiles, knowledgeFiles] = await retryOnDatabaseFailure(() =>
    Promise.all([
      prisma.lesson.count({ where: lessonInScope }),
      prisma.lessonStudyGuide.count({ where: { status: "PUBLISHED", lesson: lessonInScope } }),
      prisma.lessonStudyGuide.count({ where: { status: "DRAFT", lesson: lessonInScope } }),
      prisma.lessonStudyMaterial.count({ where: { lesson: lessonInScope } }),
      prisma.knowledgeDocument.count({ where: { course: courseScope(actor) } })
    ])
  );
  return { lessons, guides: { published, drafts }, studyFiles, knowledgeFiles };
}
