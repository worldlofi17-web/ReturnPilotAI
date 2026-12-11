import Link from "next/link";
import { requestPasswordResetAction, resetPasswordAction } from "@/app/actions/auth";
import { AuthShell } from "@/components/auth-shell";
import { Field, Input } from "@/components/ui";
import { InlineForm } from "@/components/auth-form";

export const metadata = { title: "Reset password" };

/** Handles both "request a reset link" and "set a new password" (when opened from the emailed link). */
export default async function ForgotPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const sp = await searchParams;

  if (sp.token) {
    return (
      <AuthShell title="Choose a new password" subtitle="This link works once and expires after one hour.">
        <InlineForm action={resetPasswordAction} submitLabel="Update password">
          <input type="hidden" name="token" value={sp.token} />
          <Field label="New password" htmlFor="password" hint="At least 8 characters.">
            <Input id="password" name="password" type="password" autoComplete="new-password" required minLength={8} />
          </Field>
        </InlineForm>
        <p className="mt-6 text-center text-sm"><Link href="/login" className="font-medium text-indigo-700 hover:underline">Back to sign in</Link></p>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Forgot your password?" subtitle="Enter your email and we'll send a secure reset link.">
      <InlineForm action={requestPasswordResetAction} submitLabel="Send reset link">
        <Field label="Work email" htmlFor="email"><Input id="email" name="email" type="email" autoComplete="email" required /></Field>
      </InlineForm>
      <p className="mt-6 text-center text-sm"><Link href="/login" className="font-medium text-indigo-700 hover:underline">Back to sign in</Link></p>
    </AuthShell>
  );
}
