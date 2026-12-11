"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { profiles, sessions } from "@/db/schema";
import { hashPassword } from "@/lib/crypto";
import { authenticate, consumeAuthToken, createSession, destroySession, getSessionUser, issueAuthToken, registerUser } from "@/lib/auth/session";
import { authLink, rateLimit, sendEmail } from "@/lib/infra";
import { appUrl } from "@/lib/env";

export type AuthState = { error?: string; message?: string; ok?: boolean };

const emailSchema = z.string().trim().toLowerCase().email("Enter a valid email address").max(190);
const passwordSchema = z.string().min(8, "Password must be at least 8 characters").max(128);

async function clientIp(): Promise<string> {
  const h = await headers();
  return (h.get("x-forwarded-for") ?? "unknown").split(",")[0].trim();
}

function safeNext(value: FormDataEntryValue | null): string {
  const v = typeof value === "string" ? value : "";
  return v.startsWith("/") && !v.startsWith("//") && !/[\\\u0000-\u0020]/.test(v) ? v : "/dashboard";
}

export async function registerAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const limit = rateLimit(`register:${await clientIp()}`, 10, 60 * 60 * 1000);
  if (!limit.ok) return { error: `Too many attempts. Try again in ${Math.ceil(limit.retryAfterSec / 60)} minutes.` };

  const parsed = z
    .object({
      fullName: z.string().trim().min(2, "Enter your full name").max(80),
      storeName: z.string().trim().min(2, "Enter your store name").max(120),
      email: emailSchema,
      password: passwordSchema,
    })
    .safeParse({
      fullName: formData.get("fullName"),
      storeName: formData.get("storeName"),
      email: formData.get("email"),
      password: formData.get("password"),
    });
  if (!parsed.success) return { error: parsed.error.issues[0].message };

  const existing = await db.select({ id: profiles.id }).from(profiles).where(eq(profiles.email, parsed.data.email)).limit(1);
  if (existing.length) return { error: "An account with this email already exists. Try signing in." };

  const user = await registerUser(parsed.data);
  const token = await issueAuthToken(user.id, "verify_email");
  await sendEmail(
    user.email,
    "Verify your ReturnPilot AI email",
    `<p>Welcome! <a href="${authLink("/verify-email", token)}">Verify your email</a></p>`,
    `Verify your email: ${authLink("/verify-email", token)}`,
  );
  await createSession(user.id);
  redirect("/dashboard?welcome=1");
}

export async function loginAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const parsed = z.object({ email: emailSchema, password: z.string().min(1, "Enter your password") }).safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0].message };

  const limit = rateLimit(`login:${parsed.data.email}`, 10, 15 * 60 * 1000);
  if (!limit.ok) return { error: `Too many sign-in attempts. Try again in ${Math.ceil(limit.retryAfterSec / 60)} minutes.` };

  const user = await authenticate(parsed.data.email, parsed.data.password);
  if (!user) return { error: "Incorrect email or password." };

  await createSession(user.id);
  redirect(safeNext(formData.get("next")));
}

export async function logoutAction() {
  await destroySession();
  redirect("/login");
}

export async function requestPasswordResetAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const parsed = emailSchema.safeParse(formData.get("email"));
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const limit = rateLimit(`reset:${parsed.data}`, 5, 60 * 60 * 1000);
  if (!limit.ok) return { error: "Too many reset requests. Please wait before trying again." };

  const [user] = await db.select().from(profiles).where(eq(profiles.email, parsed.data)).limit(1);
  if (user) {
    const token = await issueAuthToken(user.id, "reset_password");
    await sendEmail(
      user.email,
      "Reset your ReturnPilot AI password",
      `<p><a href="${authLink("/forgot-password", token)}">Reset your password</a> (link expires in 1 hour).</p>`,
      `Reset your password: ${authLink("/forgot-password", token)}`,
    );
  }
  // Same response whether or not the account exists, to prevent enumeration.
  return { ok: true, message: "If an account exists for that email, a reset link is on its way." };
}

export async function resetPasswordAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const token = String(formData.get("token") ?? "");
  const parsed = passwordSchema.safeParse(formData.get("password"));
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  if (!token) return { error: "This reset link is invalid or has expired." };

  const row = await consumeAuthToken(token, "reset_password");
  if (!row) return { error: "This reset link is invalid or has expired. Request a new one." };

  await db.update(profiles).set({ passwordHash: await hashPassword(parsed.data), updatedAt: new Date() }).where(eq(profiles.id, row.userId));
  // Revoke every existing session after a password reset.
  await db.delete(sessions).where(eq(sessions.userId, row.userId));
  redirect("/login?reset=1");
}

export async function resendVerificationAction(): Promise<void> {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (user.emailVerified) redirect("/profile");
  const token = await issueAuthToken(user.id, "verify_email");
  await sendEmail(user.email, "Verify your ReturnPilot AI email", `<a href="${authLink("/verify-email", token)}">Verify</a>`, `Verify: ${authLink("/verify-email", token)}`);
  redirect("/profile?verification=sent");
}
