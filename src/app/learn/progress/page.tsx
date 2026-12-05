import type { Metadata } from "next";
import Link from "next/link";
import { CheckCircle2, Circle, TrendingUp } from "lucide-react";

import { WorkspacePage } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/layout/page-header";
import { WorkspaceShell } from "@/components/layout/workspace-shell";
import { EmptyState } from "@/components/shared/empty-state";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/feedback";
import { ListPanel, ListRow, StatStrip } from "@/components/workspace/workspace-ui";
import { formatShortDate } from "@/lib/format";
import { getLocale } from "@/lib/i18n-server";
import { getStudentProgress, type LessonStudyResult } from "@/server/student-portal";
import { requireStudent } from "@/server/workspace";

export const metadata: Metadata = { title: "My progress", robots: { index: false } };
export const dynamic = "force-dynamic";

const copy = {
  en: {
    title: "My progress",
    lead: "Your progress in each course month: lessons completed and your study test results.",
    empty: "No courses yet",
    emptyBody: "When you are enrolled in a course, your progress appears here.",
    browse: "Browse courses",
    courses: "Course months",
    lessonsDone: "Lessons completed",
    testsAnswered: "Test questions answered",
    ofLessons: (total: number) => `of ${total} lessons`,
    lessons: (done: number, total: number) => `${done} of ${total} lessons completed`,
    completed: "Completed",
    notCompleted: "Not completed",
    noTest: "No test answers yet",
    test: (result: LessonStudyResult) =>
      [
        result.choiceAnswered ? `${result.correct}/${result.choiceAnswered} correct` : null,
        result.averageScore !== null ? `written answers ${result.averageScore}%` : null
      ]
        .filter(Boolean)
        .join(" · "),
    openStudy: "Study room",
    status: { ACTIVE: "Active", COMPLETED: "Finished", CANCELLED: "Removed", EXPIRED: "Ended", TRANSFERRED: "Transferred" },
    progressOf: (title: string) => `Progress: ${title}`
  },
  uz: {
    title: "Natijalarim",
    lead: "Har bir kurs oyi bo'yicha natijangiz: tugatilgan darslar va test natijalari.",
    empty: "Hali kurs yo'q",
    emptyBody: "Kursga yozilganingizdan so'ng natijalaringiz shu yerda chiqadi.",
    browse: "Kurslarni ko'rish",
    courses: "Kurs oylari",
    lessonsDone: "Tugatilgan darslar",
    testsAnswered: "Javob berilgan test savollari",
    ofLessons: (total: number) => `${total} ta darsdan`,
    lessons: (done: number, total: number) => `${total} ta darsdan ${done} tasi tugatildi`,
    completed: "Tugatildi",
    notCompleted: "Tugatilmagan",
    noTest: "Hali test javoblari yo'q",
    test: (result: LessonStudyResult) =>
      [
        result.choiceAnswered ? `${result.correct}/${result.choiceAnswered} to'g'ri` : null,
        result.averageScore !== null ? `yozma javoblar ${result.averageScore}%` : null
      ]
        .filter(Boolean)
        .join(" · "),
    openStudy: "O'quv xonasi",
    status: { ACTIVE: "Faol", COMPLETED: "Tugagan", CANCELLED: "Chiqarilgan", EXPIRED: "Muddati tugagan", TRANSFERRED: "O'tkazilgan" },
    progressOf: (title: string) => `Natija: ${title}`
  }
};

export default async function StudentProgressPage() {
  const user = await requireStudent("/learn/progress");
  const [locale, courses] = await Promise.all([getLocale(), getStudentProgress(user.id)]);
  const t = copy[locale];
  const totalLessons = courses.reduce((sum, course) => sum + course.lessons.length, 0);
  const done = courses.reduce((sum, course) => sum + course.completed, 0);
  const answered = courses.reduce((sum, course) => sum + course.lessons.reduce((inner, lesson) => inner + (lesson.study?.answered ?? 0), 0), 0);

  return (
    <WorkspaceShell workspace="student">
      <WorkspacePage className="flex flex-col gap-8">
        <PageHeader title={t.title} description={t.lead} />
        {courses.length === 0 ? (
          <EmptyState icon={<TrendingUp />} title={t.empty} description={t.emptyBody} actionLabel={t.browse} actionHref="/courses" />
        ) : (
          <>
            <StatStrip
              metrics={[
                { label: t.courses, value: courses.length },
                { label: t.lessonsDone, value: done, hint: t.ofLessons(totalLessons) },
                { label: t.testsAnswered, value: answered }
              ]}
            />
            {courses.map((course) => (
              <section key={course.enrollmentId} className="flex flex-col gap-3" aria-labelledby={`course-${course.enrollmentId}`}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <h2 id={`course-${course.enrollmentId}`} className="section-title">
                    <Link href={`/learn/courses/${course.course.slug}`} className="hover:text-primary">
                      {course.course.title}
                    </Link>
                  </h2>
                  <Badge variant={course.status === "ACTIVE" ? "primary" : "neutral"}>{t.status[course.status]}</Badge>
                  {course.startDate ? (
                    <span className="text-xs text-muted-foreground">
                      {formatShortDate(course.startDate, locale)}
                      {course.endDate ? ` – ${formatShortDate(course.endDate, locale)}` : ""}
                    </span>
                  ) : null}
                </div>
                <div className="flex items-center gap-3">
                  <Progress value={course.percent} label={t.progressOf(course.course.title)} className="max-w-md" />
                  <span className="text-xs tabular-nums text-muted-foreground">{t.lessons(course.completed, course.lessons.length)}</span>
                </div>
                {course.lessons.length > 0 ? (
                  <ListPanel label={course.course.title}>
                    {course.lessons.map((lesson) => (
                      <ListRow key={lesson.id} className="flex-nowrap items-start">
                        {lesson.completed ? (
                          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-label={t.completed} />
                        ) : (
                          <Circle className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label={t.notCompleted} />
                        )}
                        <div className="min-w-0 flex-1">
                          <Link
                            href={`/learn/courses/${course.course.slug}/lessons/${lesson.slug}`}
                            className="block truncate text-sm font-medium hover:text-primary"
                          >
                            {lesson.position}. {lesson.title}
                          </Link>
                          <p className="text-xs text-muted-foreground">{lesson.study ? t.test(lesson.study) : t.noTest}</p>
                        </div>
                        {lesson.study ? (
                          <Link
                            href={`/learn/courses/${course.course.slug}/lessons/${lesson.slug}/study`}
                            className="shrink-0 text-xs font-medium text-primary hover:underline"
                          >
                            {t.openStudy}
                          </Link>
                        ) : null}
                      </ListRow>
                    ))}
                  </ListPanel>
                ) : null}
              </section>
            ))}
          </>
        )}
      </WorkspacePage>
    </WorkspaceShell>
  );
}
