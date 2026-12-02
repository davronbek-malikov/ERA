import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { WorkspacePage } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/layout/page-header";
import { WorkspaceShell } from "@/components/layout/workspace-shell";
import { ReserveView } from "@/components/management/reserve-view";
import { getT } from "@/lib/i18n-server";
import { getManagementActor } from "@/server/management/actor";
import { requireTeacher } from "@/server/workspace";

export const metadata: Metadata = { title: "Reserve", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function TeacherReservePage() {
  const T = await getT();
  const user = await requireTeacher("/teacher/my-students/reserve");
  const actor = await getManagementActor(user, "teacher");
  if (!actor) notFound();
  return (
    <WorkspaceShell workspace="teacher">
      <WorkspacePage className="flex flex-col gap-6">
        <PageHeader
          breadcrumbs={[{ label: T("Teacher"), href: "/teacher" }, { label: T("My students"), href: "/teacher/my-students" }, { label: T("Reserve (Zahira)") }]}
          title={T("Reserve (Zahira)")}
          description={T("Students who stopped studying for a while. Their courses, homework and payments are kept.")}
        />
        <ReserveView actor={actor} profilePath="/teacher/my-students" workspace="teacher" />
      </WorkspacePage>
    </WorkspaceShell>
  );
}
