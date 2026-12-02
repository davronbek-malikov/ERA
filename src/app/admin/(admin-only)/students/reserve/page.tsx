import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { WorkspacePage } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/layout/page-header";
import { WorkspaceShell } from "@/components/layout/workspace-shell";
import { ReserveView } from "@/components/management/reserve-view";
import { getT } from "@/lib/i18n-server";
import { getManagementActor } from "@/server/management/actor";
import { requireAdmin } from "@/server/workspace";

export const metadata: Metadata = { title: "Reserve", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function AdminReservePage() {
  const T = await getT();
  const user = await requireAdmin("/admin/students/reserve");
  const actor = await getManagementActor(user, "admin");
  if (!actor) notFound();
  return (
    <WorkspaceShell workspace="admin">
      <WorkspacePage className="flex flex-col gap-6">
        <PageHeader
          breadcrumbs={[{ label: "Student management", href: "/admin/students" }, { label: T("Reserve (Zahira)") }]}
          title={T("Reserve (Zahira)")}
          description={T("Students who stopped studying for a while. Their courses, homework and payments are kept.")}
        />
        <ReserveView actor={actor} profilePath="/admin/students" workspace="admin" />
      </WorkspacePage>
    </WorkspaceShell>
  );
}
