import type { Metadata } from "next";

import { MaterialPageContent } from "@/components/knowledge/material-page";
import { WorkspacePage } from "@/components/layout/app-shell";
import { WorkspaceShell } from "@/components/layout/workspace-shell";
import { requireAdmin } from "@/server/workspace";

export const metadata: Metadata = { title: "Knowledge base document", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function AdminMaterialPage({ params }: { params: Promise<{ documentId: string }> }) {
  const { documentId } = await params;
  const user = await requireAdmin(`/admin/knowledge/${documentId}`);
  return (
    <WorkspaceShell workspace="admin">
      <WorkspacePage className="flex flex-col gap-6">
        <MaterialPageContent user={user} documentId={documentId} backHref="/admin/knowledge" backLabel="Knowledge base" />
      </WorkspacePage>
    </WorkspaceShell>
  );
}
