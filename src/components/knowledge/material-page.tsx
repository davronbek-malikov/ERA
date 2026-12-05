import { notFound } from "next/navigation";

import { MaterialDetail, type MaterialDetailData } from "@/components/knowledge/material-detail";
import { PageHeader } from "@/components/layout/page-header";
import { getT } from "@/lib/i18n-server";
import { isValidId } from "@/lib/validation";
import type { AuthUser } from "@/server/authz";
import { requireManageableDocument } from "@/server/knowledge/access";
import { getViewableMaterial, linkableLessons } from "@/server/knowledge/materials";

/** Server part of a material's page (teacher and admin): loads what this user may see and change. */
export async function MaterialPageContent({ user, documentId, backHref, backLabel }: { user: AuthUser; documentId: string; backHref: string; backLabel: string }) {
  const T = await getT();
  if (!isValidId(documentId)) notFound();
  let document: Awaited<ReturnType<typeof getViewableMaterial>>;
  try {
    document = await getViewableMaterial(user, documentId);
  } catch {
    notFound();
  }
  const [canChange, courses] = await Promise.all([
    requireManageableDocument(user, documentId).then(
      () => true,
      () => false
    ),
    linkableLessons(user)
  ]);
  // Dates become strings, exactly as the API returns them to the client component.
  const initial = JSON.parse(JSON.stringify(document)) as MaterialDetailData;

  return (
    <>
      <PageHeader breadcrumbs={[{ label: backLabel, href: backHref }, { label: document.title }]} title={document.title} description={canChange ? undefined : T("Platform material: you can read it and link it to your lessons.")} />
      <MaterialDetail initial={initial} canChange={canChange} courses={courses} />
    </>
  );
}
