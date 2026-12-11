"use client";

import { useActionState, type ReactNode } from "react";
import type { AuthState } from "@/app/actions/auth";
import { Button } from "@/components/ui";

/** Auth-style form: shows inline error messages (no toasts) and redirects happen server-side. */
export function InlineForm({
  action,
  children,
  submitLabel,
}: {
  action: (previous: AuthState, formData: FormData) => Promise<AuthState>;
  children: ReactNode;
  submitLabel: string;
}) {
  const [state, formAction, pending] = useActionState(action, {} as AuthState);
  return (
    <form action={formAction} className="space-y-4">
      {children}
      {state.error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{state.error}</p>}
      {state.message && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{state.message}</p>}
      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? "Please wait..." : submitLabel}
      </Button>
    </form>
  );
}
