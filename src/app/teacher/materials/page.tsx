import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, BookOpenText, Library } from "lucide-react";

import { WorkspacePage } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/layout/page-header";
import { WorkspaceShell } from "@/components/layout/workspace-shell";
import { Alert } from "@/components/ui/feedback";
import { getT } from "@/lib/i18n-server";
import { getManagementActor } from "@/server/management/actor";
import { getTeacherMaterialsSummary } from "@/server/management/portal";
import { requireTeacher } from "@/server/workspace";

export const metadata: Metadata = { title: "Learning materials", robots: { index: false } };
export const dynamic = "force-dynamic";

/** Entry page for the two existing material tools: the study room (lesson guides) and the knowledge base (ERA Tutor sources). */
export default async function TeacherMaterialsPage() {
  const T = await getT();
  const user = await requireTeacher("/teacher/materials");
  const actor = await getManagementActor(user, "teacher");
  const summary = actor ? await getTeacherMaterialsSummary(actor) : null;

  const cards = summary
    ? [
        {
          href: "/teacher/study",
          icon: <BookOpenText />,
          title: T("Study room"),
          body: T("Upload lesson files. ERA writes a study guide with tests; you review and publish it for your students."),
          facts: [
            T("{count} published guides", { count: summary.guides.published }),
            T("{count} drafts", { count: summary.guides.drafts }),
            T("{count} uploaded files", { count: summary.studyFiles })
          ]
        },
        {
          href: "/teacher/knowledge",
          icon: <Library />,
          title: T("Knowledge base"),
          body: T("Files ERA Tutor uses to answer your students, with sources. Mark answer keys as teachers only."),
          facts: [T("{count} files", { count: summary.knowledgeFiles })]
        }
      ]
    : [];

  return (
    <WorkspaceShell workspace="teacher">
      <WorkspacePage className="flex flex-col gap-6">
        <PageHeader
          title={T("Learning materials")}
          description={summary ? T("Materials for your {count} lessons.", { count: summary.lessons }) : undefined}
        />
        {!actor ? (
          <Alert variant="warning" title={T("Your account isn't linked to a teacher profile yet")}>
            {T("Ask an administrator to link your account.")}
          </Alert>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {cards.map((card) => (
              <Link
                key={card.href}
                href={card.href}
                className="group flex flex-col gap-3 rounded-xl border border-border bg-card p-5 transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex size-10 items-center justify-center rounded-lg bg-primary/10 text-primary [&_svg]:size-5">{card.icon}</span>
                <span className="flex items-center gap-2 text-base font-semibold">
                  {card.title}
                  <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
                </span>
                <span className="text-sm text-muted-foreground">{card.body}</span>
                <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  {card.facts.map((fact) => (
                    <span key={fact}>{fact}</span>
                  ))}
                </span>
              </Link>
            ))}
          </div>
        )}
      </WorkspacePage>
    </WorkspaceShell>
  );
}
