import type { Metadata } from "next";
import Link from "next/link";
import { BookOpen, CheckCircle2, ClipboardCheck, Users } from "lucide-react";

import { WorkspacePage } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/layout/page-header";
import { WorkspaceShell } from "@/components/layout/workspace-shell";
import { EmptyState } from "@/components/shared/empty-state";
import { buttonVariants } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";
import { ListPanel, ListRow, SectionHeader, StatStrip, type Metric } from "@/components/workspace/workspace-ui";
import { formatRelativeDate } from "@/lib/format";
import { getLocale, getT } from "@/lib/i18n-server";
import { cn } from "@/lib/utils";
import { getManagementActor } from "@/server/management/actor";
import { formatMoney } from "@/server/management/money";
import { getTeacherPortalDashboard } from "@/server/management/portal";
import { requireTeacher } from "@/server/workspace";

export const metadata: Metadata = { title: "Teacher dashboard", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function TeacherDashboardPage() {
  const [T, locale] = await Promise.all([getT(), getLocale()]);
  const user = await requireTeacher("/teacher/overview");
  const actor = await getManagementActor(user, "teacher");
  const firstName = user.name.split(" ")[0];

  if (!actor) {
    return (
      <WorkspaceShell workspace="teacher">
        <WorkspacePage className="flex flex-col gap-6">
          <PageHeader title={T("Welcome back, {name}", { name: firstName })} />
          <Alert variant="warning" title={T("Your account isn't linked to a teacher profile yet")}>
            {T("Ask an administrator to link your account.")}
          </Alert>
        </WorkspacePage>
      </WorkspaceShell>
    );
  }

  const { summary, homework, courses, recent } = await getTeacherPortalDashboard(actor);
  const link = (href: string, value: React.ReactNode) => (
    <Link href={href} className="hover:text-primary hover:underline">
      {value}
    </Link>
  );
  const metrics: Metric[] = [
    { label: T("Active students"), value: link("/teacher/my-students", summary.activeEnrollments), hint: T("Course months in progress") },
    { label: T("Homework to check"), value: link("/teacher/submissions", homework.toCheck), hint: T("{count} sent back", { count: homework.needsWork }) },
    { label: T("Upcoming exams"), value: link("/teacher/schedule", summary.upcomingExams), hint: T("Next 14 days") },
    { label: T("Reserve (Zahira)"), value: link("/teacher/my-students/reserve", summary.reserved) }
  ];
  if (summary.money) {
    metrics.push({
      label: T("Payments waiting"),
      value: link("/teacher/payments", summary.money.pendingCount),
      hint: summary.money.pendingCount ? formatMoney(summary.money.pendingAmount, summary.money.currency) : undefined
    });
  }

  return (
    <WorkspaceShell workspace="teacher">
      <WorkspacePage className="flex flex-col gap-8">
        <PageHeader title={T("Welcome back, {name}", { name: firstName })} description={T("Your students, homework and exams at a glance.")} />

        <nav aria-label={T("Quick actions")} className="flex flex-wrap gap-2">
          <Link href="/teacher/submissions" className={cn(buttonVariants())}>
            <ClipboardCheck />
            {T("Check homework")}
          </Link>
          <Link href="/teacher/my-students" className={cn(buttonVariants({ variant: "outline" }))}>
            <Users />
            {T("My students")}
          </Link>
          <Link href="/teacher/materials" className={cn(buttonVariants({ variant: "outline" }))}>
            <BookOpen />
            {T("Learning materials")}
          </Link>
        </nav>

        <StatStrip metrics={metrics} />

        <div className="grid gap-8 lg:grid-cols-2">
          <section className="flex flex-col gap-3">
            <SectionHeader
              title={T("Your courses")}
              action={
                <Link href="/teacher/my-students/courses" className="text-sm font-medium text-primary hover:underline">
                  {T("Courses & lessons")}
                </Link>
              }
            />
            {courses.length === 0 ? (
              <EmptyState icon={<BookOpen />} title={T("No courses yet")} description={T("Create a course in Courses & lessons.")} />
            ) : (
              <ListPanel label={T("Your courses")}>
                {courses.map((course) => (
                  <ListRow key={course.id}>
                    <span className="min-w-0 flex-1 truncate font-medium">{course.title}</span>
                    <span className="text-xs text-muted-foreground">
                      {T("{lessons} lessons · {students} active students", { lessons: course._count.lessons, students: course._count.enrollments })}
                    </span>
                  </ListRow>
                ))}
              </ListPanel>
            )}
          </section>

          <section className="flex flex-col gap-3">
            <SectionHeader title={T("Recent activity")} description={T("Lessons your students completed.")} />
            {recent.length === 0 ? (
              <EmptyState title={T("No activity yet")} description={T("When your students complete lessons, it appears here.")} />
            ) : (
              <ListPanel label={T("Recent activity")}>
                {recent.map((item) => (
                  <ListRow key={item.id} className="flex-nowrap items-start">
                    <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm">
                        <Link href={`/teacher/my-students/${item.user.id}`} className="font-medium hover:text-primary">
                          {item.user.name}
                        </Link>{" "}
                        · {item.lesson.title}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {item.lesson.course.title} · {formatRelativeDate(item.completedAt, locale)}
                      </p>
                    </div>
                  </ListRow>
                ))}
              </ListPanel>
            )}
          </section>
        </div>
      </WorkspacePage>
    </WorkspaceShell>
  );
}
