import type { Metadata } from "next";

import { MaterialPageContent } from "@/components/knowledge/material-page";
import { WorkspacePage } from "@/components/layout/app-shell";
import { WorkspaceShell } from "@/components/layout/workspace-shell";
import { getT } from "@/lib/i18n-server";
import { requireTeacher } from "@/server/workspace";

export const metadata: Metadata = { title: "Learning material", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function TeacherMaterialPage({ params }: { params: Promise<{ documentId: string }> }) {
  const { documentId } = await params;
  const T = await getT();
  const user = await requireTeacher(`/teacher/materials/${documentId}`);
  return (
    <WorkspaceShell workspace="teacher">
      <WorkspacePage className="flex flex-col gap-6">
        <MaterialPageContent user={user} documentId={documentId} backHref="/teacher/materials" backLabel={T("Learning materials")} />
      </WorkspacePage>
    </WorkspaceShell>
  );
}
