import Link from "next/link";
import { UserRoundMinus } from "lucide-react";

import type { Workspace } from "@/components/management/enrollment-forms";
import { UnreserveStudentButton } from "@/components/management/reserve-forms";
import { EmptyState } from "@/components/shared/empty-state";
import { buttonVariants } from "@/components/ui/button";
import { getT } from "@/lib/i18n-server";
import { telegramUrl } from "@/lib/student-contact";
import { cn } from "@/lib/utils";
import type { ManagementActor } from "@/server/management/actor";
import { listReservedStudents } from "@/server/management/reserve";
import { formatCalendarDate } from "@/server/management/time";

/** Zahira: students who stopped for a while, with when, why and a way back. */
export async function ReserveView({ actor, profilePath, workspace }: { actor: ManagementActor; profilePath: string; workspace: Workspace }) {
  const T = await getT();
  const students = await listReservedStudents(actor);
  if (!students.length) {
    return (
      <EmptyState
        icon={<UserRoundMinus />}
        title={T("No students in reserve")}
        description={T('To put a student in reserve, open their profile and press "Put in reserve".')}
      />
    );
  }
  return (
    <ul className="flex flex-col gap-3" aria-label={T("Reserve (Zahira)")}>
      {students.map((student) => (
        <li key={student.id} className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 flex-col gap-1">
            <Link href={`${profilePath}/${student.id}`} className="font-semibold text-foreground hover:text-primary hover:underline">
              {student.name}
            </Link>
            <p className="text-sm text-muted-foreground">
              {student.courses.join(", ")}
              {actor.kind === "admin" && student.teachers.length ? ` · ${student.teachers.join(", ")}` : ""}
            </p>
            <p className="text-xs text-muted-foreground">
              {T("In reserve since {date}", { date: formatCalendarDate(student.reservedAt.slice(0, 10)) })}
              {student.telegram ? (
                <>
                  {" · "}
                  {telegramUrl(student.telegram) ? (
                    <a href={telegramUrl(student.telegram)!} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                      {student.telegram}
                    </a>
                  ) : (
                    student.telegram
                  )}
                </>
              ) : null}
              {student.phone ? ` · ${student.phone}` : ""}
            </p>
            {student.note ? (
              <p className="text-sm">
                <span className="text-muted-foreground">{T("Reason")}:</span> {student.note}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href={`${profilePath}/${student.id}`} className={cn(buttonVariants({ variant: "ghost", size: "sm" }))}>
              {T("Open profile")}
            </Link>
            <UnreserveStudentButton studentId={student.id} workspace={workspace} />
          </div>
        </li>
      ))}
    </ul>
  );
}
