import { redirect } from "next/navigation";

import { requireTeacher } from "@/server/workspace";

/** The Teacher Workspace opens on the dashboard (Phase 1 portal menu). */
export default async function TeacherHomePage() {
  await requireTeacher("/teacher");
  redirect("/teacher/overview");
}
