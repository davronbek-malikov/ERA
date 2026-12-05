import { PublicationStatus } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { retryOnDatabaseFailure } from "@/lib/server-data";

/*
 * Read models for the student portal pages (My progress, My highlights, My submissions).
 * Every query is filtered by the signed-in student's own id, so a student never sees anyone else's data.
 * Teacher notes on homework (HomeworkReview.note) are private to teachers and are never selected here.
 */

const published = PublicationStatus.PUBLISHED;
const MAX_HIGHLIGHTS = 300;

export type LessonStudyResult = { answered: number; correct: number; choiceAnswered: number; averageScore: number | null };

/** Latest answer per question → one summary per lesson. Open answers are scored 0–100. */
export function summarizeAttempts(attempts: { lessonId: string; questionId: string; correct: boolean | null; score: number | null }[]) {
  const latest = new Map<string, Map<string, { correct: boolean | null; score: number | null }>>();
  for (const attempt of attempts) {
    const lesson = latest.get(attempt.lessonId) ?? new Map();
    lesson.set(attempt.questionId, { correct: attempt.correct, score: attempt.score });
    latest.set(attempt.lessonId, lesson);
  }
  const result = new Map<string, LessonStudyResult>();
  for (const [lessonId, answers] of latest) {
    const values = [...answers.values()];
    const choice = values.filter((answer) => answer.correct !== null);
    const open = values.filter((answer) => answer.score !== null);
    result.set(lessonId, {
      answered: values.length,
      choiceAnswered: choice.length,
      correct: choice.filter((answer) => answer.correct).length,
      averageScore: open.length ? Math.round(open.reduce((sum, answer) => sum + (answer.score ?? 0), 0) / open.length) : null
    });
  }
  return result;
}

/** Progress per course-month: lessons completed and study-test results, for the student's own enrollments. */
export async function getStudentProgress(userId: string) {
  return retryOnDatabaseFailure(async () => {
    const enrollments = await prisma.enrollment.findMany({
      where: { userId, course: { status: published } },
      orderBy: [{ startDate: "desc" }, { createdAt: "desc" }],
      select: {
        id: true,
        status: true,
        startDate: true,
        endDate: true,
        course: {
          select: {
            id: true,
            title: true,
            slug: true,
            lessons: { where: { status: published }, orderBy: { position: "asc" }, select: { id: true, title: true, slug: true, position: true } }
          }
        }
      }
    });
    const lessonIds = enrollments.flatMap((enrollment) => enrollment.course.lessons.map((lesson) => lesson.id));
    const [completions, attempts] = lessonIds.length
      ? await Promise.all([
          prisma.lessonCompletion.findMany({ where: { userId, lessonId: { in: lessonIds } }, select: { lessonId: true } }),
          prisma.studyAttempt.findMany({
            where: { userId, lessonId: { in: lessonIds } },
            orderBy: { createdAt: "asc" },
            select: { lessonId: true, questionId: true, correct: true, score: true }
          })
        ])
      : [[], []];
    const done = new Set(completions.map((completion) => completion.lessonId));
    const results = summarizeAttempts(attempts);

    return enrollments.map((enrollment) => {
      const lessons = enrollment.course.lessons.map((lesson) => ({
        ...lesson,
        completed: done.has(lesson.id),
        study: results.get(lesson.id) ?? null
      }));
      const completed = lessons.filter((lesson) => lesson.completed).length;
      return {
        enrollmentId: enrollment.id,
        status: enrollment.status,
        startDate: enrollment.startDate,
        endDate: enrollment.endDate,
        course: { id: enrollment.course.id, title: enrollment.course.title, slug: enrollment.course.slug },
        lessons,
        completed,
        percent: lessons.length ? Math.round((completed / lessons.length) * 100) : 0
      };
    });
  });
}

/** The student's own highlights and notes across all lessons, newest first. */
export async function getStudentHighlights(userId: string) {
  return retryOnDatabaseFailure(() =>
    prisma.studyAnnotation.findMany({
      where: { userId, lesson: { status: published, course: { status: published } } },
      orderBy: { updatedAt: "desc" },
      take: MAX_HIGHLIGHTS,
      select: {
        id: true,
        quote: true,
        note: true,
        color: true,
        language: true,
        updatedAt: true,
        lesson: { select: { title: true, slug: true, position: true, course: { select: { title: true, slug: true } } } }
      }
    })
  );
}

/** Homework status per lesson, read-only. The teacher's private note is deliberately not selected. */
export async function getStudentSubmissions(userId: string) {
  return retryOnDatabaseFailure(() =>
    prisma.homeworkReview.findMany({
      where: { enrollment: { userId } },
      orderBy: [{ updatedAt: "desc" }],
      take: 500,
      select: {
        id: true,
        status: true,
        githubUrl: true,
        submittedAt: true,
        checkedAt: true,
        lesson: { select: { title: true, position: true, homework: true } },
        enrollment: { select: { course: { select: { title: true } } } }
      }
    })
  );
}
