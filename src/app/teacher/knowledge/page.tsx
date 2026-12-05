import { redirect } from "next/navigation";

/** The knowledge base is now the teacher's learning materials library (Phase 3). */
export default function TeacherKnowledgePage() {
  redirect("/teacher/materials");
}
