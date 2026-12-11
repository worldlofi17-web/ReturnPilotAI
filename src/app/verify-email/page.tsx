import Link from "next/link";
import { CheckCircle2, XCircle } from "lucide-react";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { profiles } from "@/db/schema";
import { consumeAuthToken } from "@/lib/auth/session";
import { AuthShell } from "@/components/auth-shell";
import { buttonClass } from "@/components/ui";

export const metadata = { title: "Verify email" };

export default async function VerifyEmailPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  let verified = false;
  if (token) {
    const row = await consumeAuthToken(token, "verify_email");
    if (row) {
      await db.update(profiles).set({ emailVerifiedAt: new Date(), updatedAt: new Date() }).where(eq(profiles.id, row.userId));
      verified = true;
    }
  }
  return (
    <AuthShell title={verified ? "Email verified" : "Verification failed"} subtitle={verified ? "Your account is ready." : "This link is invalid or has expired."}>
      <div className="flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-5">
        {verified ? <CheckCircle2 className="h-5 w-5 text-emerald-600" /> : <XCircle className="h-5 w-5 text-rose-600" />}
        <p className="text-sm text-slate-600">
          {verified ? "Thanks for confirming your email address." : "Sign in and request a new verification email from the banner in your dashboard."}
        </p>
      </div>
      <Link href={verified ? "/dashboard" : "/login"} className={buttonClass("primary", "md", "mt-6 w-full")}>
        {verified ? "Go to dashboard" : "Sign in"}
      </Link>
    </AuthShell>
  );
}
