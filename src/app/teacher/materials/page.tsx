import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, BookOpenText } from "lucide-react";

import { KnowledgeManager } from "@/components/knowledge/knowledge-manager";
import { WorkspacePage } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/layout/page-header";
import { WorkspaceShell } from "@/components/layout/workspace-shell";
import { Alert } from "@/components/ui/feedback";
import { getT } from "@/lib/i18n-server";
import { prisma } from "@/lib/prisma";
import { retryOnDatabaseFailure } from "@/lib/server-data";
import { isKnowledgeSearchConfigured } from "@/server/knowledge/embeddings";
import { getManagementActor } from "@/server/management/actor";
import { getTeacherMaterialsSummary } from "@/server/management/portal";
import { getTeacherInstructorId, requireTeacher } from "@/server/workspace";

export const metadata: Metadata = { title: "Learning materials", robots: { index: false } };
export const dynamic = "force-dynamic";

/**
 * The teacher's learning materials library (Phase 3): files, notebooks, code and GitHub links in one place (the
 * Knowledge Base). Each material can be reviewed, corrected and linked to lessons on its own page.
 */
export default async function TeacherMaterialsPage() {
  const T = await getT();
  const user = await requireTeacher("/teacher/materials");
  const [actor, instructorId] = await Promise.all([getManagementActor(user, "teacher"), getTeacherInstructorId(user)]);
  const summary = actor ? await getTeacherMaterialsSummary(actor) : null;
  // Only the teacher's own courses can receive materials (the API re-checks ownership).
  const courses = instructorId
    ? await retryOnDatabaseFailure(() =>
        prisma.course.findMany({
          where: { instructorId },
          orderBy: { title: "asc" },
          select: { id: true, title: true, lessons: { orderBy: { position: "asc" }, select: { id: true, title: true } } }
        })
      )
    : [];

  return (
    <WorkspaceShell workspace="teacher">
      <WorkspacePage className="flex flex-col gap-6">
        <PageHeader
          title={T("Learning materials")}
          description={T("Upload files, notebooks and code, or link GitHub. Review the text, then link materials to your lessons.")}
        />
        {!actor ? (
          <Alert variant="warning" title={T("Your account isn't linked to a teacher profile yet")}>
            {T("Ask an administrator to link your account.")}
          </Alert>
        ) : (
          <>
            {summary ? (
              <Link
                href="/teacher/study"
                className="group flex items-center gap-3 rounded-xl border border-border bg-card p-4 transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary [&_svg]:size-5">
                  <BookOpenText />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex items-center gap-2 font-semibold">
                    {T("Study room")}
                    <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
                  </span>
                  <span className="text-sm text-muted-foreground">
                    {T("Study guides use the materials linked to each lesson.")} {T("{count} published guides", { count: summary.guides.published })} ·{" "}
                    {T("{count} drafts", { count: summary.guides.drafts })}
                  </span>
                </span>
              </Link>
            ) : null}
            <KnowledgeManager role="teacher" courses={courses} embeddingConfigured={isKnowledgeSearchConfigured()} detailBase="/teacher/materials" />
          </>
        )}
      </WorkspacePage>
    </WorkspaceShell>
  );
}
