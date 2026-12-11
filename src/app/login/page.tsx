import Link from "next/link";
import { redirect } from "next/navigation";
import { loginAction } from "@/app/actions/auth";
import { AuthShell } from "@/components/auth-shell";
import { Field, Input } from "@/components/ui";
import { InlineForm } from "@/components/auth-form";
import { getSessionUser } from "@/lib/auth/session";

export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; reset?: string }> }) {
  if (await getSessionUser()) redirect("/dashboard");
  const sp = await searchParams;
  return (
    <AuthShell title="Sign in" subtitle="Manage your returns in ReturnPilot.">
      {sp.reset && <p className="mb-4 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">Password updated. Please sign in.</p>}
      <InlineForm action={loginAction} submitLabel="Sign in">
        <input type="hidden" name="next" value={sp.next ?? "/dashboard"} />
        <Field label="Work email" htmlFor="email">
          <Input id="email" name="email" type="email" autoComplete="email" required />
        </Field>
        <Field label="Password" htmlFor="password">
          <Input id="password" name="password" type="password" autoComplete="current-password" required />
        </Field>
        <div className="text-right text-xs">
          <Link href="/forgot-password" className="font-medium text-indigo-700 hover:underline">Forgot password?</Link>
        </div>
      </InlineForm>
      <p className="mt-6 text-center text-sm text-slate-600">
        New to ReturnPilot? <Link href="/register" className="font-medium text-indigo-700 hover:underline">Create an account</Link>
      </p>
    </AuthShell>
  );
}
