import type { Metadata } from "next";
import { ExternalLink, FileCheck2 } from "lucide-react";
import type { HomeworkStatus } from "@prisma/client";

import { WorkspacePage } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/layout/page-header";
import { WorkspaceShell } from "@/components/layout/workspace-shell";
import { EmptyState } from "@/components/shared/empty-state";
import { Badge } from "@/components/ui/badge";
import { ListPanel, ListRow, StatStrip } from "@/components/workspace/workspace-ui";
import { formatShortDate } from "@/lib/format";
import { getLocale } from "@/lib/i18n-server";
import { getStudentSubmissions } from "@/server/student-portal";
import { requireStudent } from "@/server/workspace";

export const metadata: Metadata = { title: "My submissions", robots: { index: false } };
export const dynamic = "force-dynamic";

const VARIANT: Record<HomeworkStatus, "neutral" | "primary" | "warning" | "success"> = {
  NOT_SUBMITTED: "neutral",
  SUBMITTED: "primary",
  NEEDS_WORK: "warning",
  DONE: "success"
};

const copy = {
  en: {
    title: "My submissions",
    lead: "Your homework for each lesson and what your teacher decided. Your teacher records these after checking.",
    empty: "No homework recorded yet",
    emptyBody: "When your teacher records your homework, its status appears here.",
    status: { NOT_SUBMITTED: "Not submitted", SUBMITTED: "Waiting for check", NEEDS_WORK: "Needs work", DONE: "Done correctly" },
    submitted: (date: string) => `Handed in ${date}`,
    checked: (date: string) => `Checked ${date}`,
    work: "Your work",
    waiting: "Waiting for check",
    needsWork: "Needs work",
    done: "Done"
  },
  uz: {
    title: "Topshiriqlarim",
    lead: "Har bir dars bo'yicha uy vazifangiz va o'qituvchingiz qarori. O'qituvchi tekshirgandan so'ng belgilaydi.",
    empty: "Hali uy vazifasi belgilanmagan",
    emptyBody: "O'qituvchingiz uy vazifangizni belgilaganda, holati shu yerda chiqadi.",
    status: { NOT_SUBMITTED: "Topshirilmagan", SUBMITTED: "Tekshirilishi kutilmoqda", NEEDS_WORK: "Qayta ishlash kerak", DONE: "To'g'ri bajarilgan" },
    submitted: (date: string) => `Topshirilgan: ${date}`,
    checked: (date: string) => `Tekshirilgan: ${date}`,
    work: "Ishingiz",
    waiting: "Tekshirilishi kutilmoqda",
    needsWork: "Qayta ishlash kerak",
    done: "Bajarilgan"
  }
};

export default async function StudentSubmissionsPage() {
  const user = await requireStudent("/learn/submissions");
  const [locale, reviews] = await Promise.all([getLocale(), getStudentSubmissions(user.id)]);
  const t = copy[locale];
  const count = (status: HomeworkStatus) => reviews.filter((review) => review.status === status).length;

  const byCourse = new Map<string, typeof reviews>();
  for (const review of reviews) {
    const key = review.enrollment.course.title;
    byCourse.set(key, [...(byCourse.get(key) ?? []), review]);
  }

  return (
    <WorkspaceShell workspace="student">
      <WorkspacePage className="flex flex-col gap-8">
        <PageHeader title={t.title} description={t.lead} />
        {reviews.length === 0 ? (
          <EmptyState icon={<FileCheck2 />} title={t.empty} description={t.emptyBody} />
        ) : (
          <>
            <StatStrip
              metrics={[
                { label: t.waiting, value: count("SUBMITTED") },
                { label: t.needsWork, value: count("NEEDS_WORK") },
                { label: t.done, value: count("DONE") }
              ]}
            />
            {[...byCourse.entries()].map(([course, items]) => (
              <section key={course} className="flex flex-col gap-3">
                <h2 className="section-title">{course}</h2>
                <ListPanel label={course}>
                  {[...items]
                    .sort((a, b) => a.lesson.position - b.lesson.position)
                    .map((review) => (
                      <ListRow key={review.id} className="items-start gap-y-2">
                        <div className="w-full min-w-0 sm:w-auto sm:flex-1">
                          <p className="truncate text-sm font-medium">
                            {review.lesson.position}. {review.lesson.title}
                          </p>
                          {review.lesson.homework ? (
                            <p className="line-clamp-2 text-xs text-muted-foreground">{review.lesson.homework}</p>
                          ) : null}
                          <p className="mt-1 text-xs text-muted-foreground">
                            {[
                              review.submittedAt ? t.submitted(formatShortDate(review.submittedAt, locale)) : null,
                              review.checkedAt ? t.checked(formatShortDate(review.checkedAt, locale)) : null
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                          {review.githubUrl ? (
                            <a
                              href={review.githubUrl}
                              target="_blank"
                              rel="noreferrer noopener"
                              className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                            >
                              {t.work} <ExternalLink className="size-3" aria-hidden="true" />
                            </a>
                          ) : null}
                          <Badge variant={VARIANT[review.status]}>{t.status[review.status]}</Badge>
                        </div>
                      </ListRow>
                    ))}
                </ListPanel>
              </section>
            ))}
          </>
        )}
      </WorkspacePage>
    </WorkspaceShell>
  );
}
