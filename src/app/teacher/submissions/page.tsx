import type { Metadata } from "next";
import Link from "next/link";
import { ClipboardCheck, ExternalLink } from "lucide-react";

import { WorkspacePage } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/layout/page-header";
import { WorkspaceShell } from "@/components/layout/workspace-shell";
import { EmptyState } from "@/components/shared/empty-state";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/feedback";
import { ListPanel, ListRow } from "@/components/workspace/workspace-ui";
import { formatRelativeDate } from "@/lib/format";
import { getLocale, getT } from "@/lib/i18n-server";
import { cn } from "@/lib/utils";
import { getManagementActor } from "@/server/management/actor";
import { listHomeworkToCheck } from "@/server/management/portal";
import { requireTeacher } from "@/server/workspace";

export const metadata: Metadata = { title: "Assignments & submissions", robots: { index: false } };
export const dynamic = "force-dynamic";

type PageProps = { searchParams: Promise<{ show?: string }> };

const TABS = [
  { key: "check", label: "To check", statuses: ["SUBMITTED"] as const },
  { key: "back", label: "Sent back", statuses: ["NEEDS_WORK"] as const }
];

export default async function TeacherSubmissionsPage({ searchParams }: PageProps) {
  const [T, locale] = await Promise.all([getT(), getLocale()]);
  const user = await requireTeacher("/teacher/submissions");
  const actor = await getManagementActor(user, "teacher");
  const { show } = await searchParams;
  const tab = TABS.find((entry) => entry.key === show) ?? TABS[0];

  return (
    <WorkspaceShell workspace="teacher">
      <WorkspacePage className="flex flex-col gap-6">
        <PageHeader
          title={T("Assignments & submissions")}
          description={T("Homework your students handed in. Open the student to check it and record the result.")}
        />
        {!actor ? (
          <Alert variant="warning" title={T("Your account isn't linked to a teacher profile yet")}>
            {T("Ask an administrator to link your account.")}
          </Alert>
        ) : (
          <SubmissionList actor={actor} tab={tab} T={T} locale={locale} />
        )}
      </WorkspacePage>
    </WorkspaceShell>
  );
}

async function SubmissionList({
  actor,
  tab,
  T,
  locale
}: {
  actor: NonNullable<Awaited<ReturnType<typeof getManagementActor>>>;
  tab: (typeof TABS)[number];
  T: Awaited<ReturnType<typeof getT>>;
  locale: Awaited<ReturnType<typeof getLocale>>;
}) {
  const rows = await listHomeworkToCheck(actor, [...tab.statuses]);
  return (
    <>
      <nav aria-label={T("Filter")} className="flex gap-1 border-b border-border">
        {TABS.map((entry) => (
          <Link
            key={entry.key}
            href={entry.key === "check" ? "/teacher/submissions" : `/teacher/submissions?show=${entry.key}`}
            aria-current={entry.key === tab.key ? "page" : undefined}
            className={cn(
              "-mb-px border-b-2 px-3 py-2 text-sm font-medium",
              entry.key === tab.key ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"
            )}
          >
            {T(entry.label)}
          </Link>
        ))}
      </nav>
      {rows.length === 0 ? (
        <EmptyState
          icon={<ClipboardCheck />}
          title={tab.key === "check" ? T("Nothing to check") : T("No homework sent back")}
          description={
            tab.key === "check"
              ? T("When you mark a student's homework as submitted, it waits here until you check it.")
              : T("Homework you marked as needs work appears here.")
          }
        />
      ) : (
        <ListPanel label={T(tab.label)}>
          {rows.map((row) => (
            <ListRow key={row.id} className="items-start gap-y-2">
              <div className="w-full min-w-0 sm:w-auto sm:flex-1">
                <Link href={`/teacher/my-students/${row.enrollment.user.id}`} className="block truncate text-sm font-medium hover:text-primary">
                  {row.enrollment.user.name}
                </Link>
                <p className="truncate text-xs text-muted-foreground">
                  {row.enrollment.course.title} · {row.lesson.position}. {row.lesson.title}
                </p>
                <p className="text-xs text-muted-foreground">
                  {row.submittedAt ? T("Handed in: {when}", { when: formatRelativeDate(row.submittedAt, locale) }) : null}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {row.githubUrl ? (
                  <a
                    href={row.githubUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                  >
                    {T("Work")} <ExternalLink className="size-3" aria-hidden="true" />
                  </a>
                ) : null}
                <Badge variant={row.status === "SUBMITTED" ? "primary" : "warning"}>
                  {row.status === "SUBMITTED" ? T("Submitted — to check") : T("Needs work")}
                </Badge>
                <Link href={`/teacher/my-students/${row.enrollment.user.id}`} className="text-xs font-medium text-primary hover:underline">
                  {T("Check")}
                </Link>
              </div>
            </ListRow>
          ))}
        </ListPanel>
      )}
    </>
  );
}
