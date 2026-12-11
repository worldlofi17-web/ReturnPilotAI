import Link from "next/link";
import { redirect } from "next/navigation";
import { registerAction } from "@/app/actions/auth";
import { AuthShell } from "@/components/auth-shell";
import { Field, Input } from "@/components/ui";
import { InlineForm } from "@/components/auth-form";
import { getSessionUser } from "@/lib/auth/session";

export const metadata = { title: "Create account" };

export default async function RegisterPage() {
  if (await getSessionUser()) redirect("/dashboard");
  return (
    <AuthShell title="Create your workspace" subtitle="Start free. Connect Shopify and WhatsApp when you're ready.">
      <InlineForm action={registerAction} submitLabel="Create account">
        <Field label="Full name" htmlFor="fullName"><Input id="fullName" name="fullName" autoComplete="name" required minLength={2} /></Field>
        <Field label="Store name" htmlFor="storeName"><Input id="storeName" name="storeName" required minLength={2} placeholder="e.g. Northwind Footwear" /></Field>
        <Field label="Work email" htmlFor="email"><Input id="email" name="email" type="email" autoComplete="email" required /></Field>
        <Field label="Password" htmlFor="password" hint="At least 8 characters.">
          <Input id="password" name="password" type="password" autoComplete="new-password" required minLength={8} />
        </Field>
        <p className="text-xs text-slate-500">
          By creating an account you agree to our <Link href="/terms" className="underline">Terms</Link> and <Link href="/privacy" className="underline">Privacy Policy</Link>.
        </p>
      </InlineForm>
      <p className="mt-6 text-center text-sm text-slate-600">
        Already have an account? <Link href="/login" className="font-medium text-indigo-700 hover:underline">Sign in</Link>
      </p>
    </AuthShell>
  );
}
