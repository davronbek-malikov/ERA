"use client";

import { UserRoundMinus, UserRoundPlus } from "lucide-react";

import { FormDialog, formString } from "@/components/management/form-dialog";
import { useManagementMutation } from "@/components/management/use-mutation";
import type { Workspace } from "@/components/management/enrollment-forms";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/components/i18n/locale-provider";

/** "Zahiraga olish": the student stopped for a while; keep everything, take them off the current list. */
export function ReserveStudentButton({ studentId, workspace }: { studentId: string; workspace: Workspace }) {
  const T = useT();
  const { run } = useManagementMutation();
  return (
    <FormDialog
      triggerLabel={T("Put in reserve")}
      triggerIcon={<UserRoundMinus />}
      title={T("Put in reserve")}
      description={T(
        "The student stopped studying for a while? Put them in reserve instead of removing them. Their courses, homework and payments stay; they leave the current list and get no homework reminders. You can bring them back any time."
      )}
      submitLabel={T("Put in reserve")}
      onSubmit={async (form) =>
        Boolean(await run(`/api/management/students/${studentId}/reserve`, "POST", { workspace, note: formString(form, "note") }, "Student moved to reserve."))
      }
    >
      <Field id={`reserve-note-${studentId}`} label={T("Reason (optional)")}>
        <Textarea id={`reserve-note-${studentId}`} name="note" rows={3} maxLength={500} placeholder={T("e.g. Family reasons, will come back in spring")} />
      </Field>
    </FormDialog>
  );
}

/** "Zahiradan qaytarish": back to the current list. */
export function UnreserveStudentButton({ studentId, workspace, size = "sm" }: { studentId: string; workspace: Workspace; size?: "sm" | "md" }) {
  const T = useT();
  const { run, pending } = useManagementMutation();
  return (
    <Button
      size={size}
      variant="outline"
      disabled={pending}
      onClick={() => run(`/api/management/students/${studentId}/reserve?workspace=${workspace}`, "DELETE", null, "Student is back in the current list.")}
    >
      <UserRoundPlus />
      {T("Bring back from reserve")}
    </Button>
  );
}
