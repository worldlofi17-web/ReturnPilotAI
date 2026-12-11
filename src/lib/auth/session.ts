import "server-only";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { and, eq, gt, isNull } from "drizzle-orm";
import { db } from "@/db";
import { authTokens, profiles, sessions, stores } from "@/db/schema";
import { hashPassword, randomToken, sha256, verifyPassword } from "@/lib/crypto";

export const SESSION_COOKIE = "rp_session";
export const STORE_COOKIE = "rp_store";
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days
const TOKEN_TTL_MS: Record<string, number> = {
  verify_email: 1000 * 60 * 60 * 24, // 24h
  reset_password: 1000 * 60 * 60, // 1h
};

export type SessionUser = {
  id: string;
  email: string;
  fullName: string;
  emailVerified: boolean;
  createdAt: Date;
};

const cookieOpts = (expires?: Date) => ({
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
  expires,
});

export async function createSession(userId: string): Promise<void> {
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  const h = await headers();
  await db.insert(sessions).values({
    userId,
    tokenHash: sha256(token),
    expiresAt,
    userAgent: (h.get("user-agent") ?? "").slice(0, 300) || null,
  });
  await db.update(profiles).set({ lastLoginAt: new Date() }).where(eq(profiles.id, userId));
  (await cookies()).set(SESSION_COOKIE, token, cookieOpts(expiresAt));
}

export async function destroySession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) {
    await db.delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
  }
  jar.set(SESSION_COOKIE, "", cookieOpts(new Date(0)));
  jar.set(STORE_COOKIE, "", cookieOpts(new Date(0)));
}

/** Resolve the current user from the session cookie. Returns null when anonymous. */
export async function getSessionUser(): Promise<SessionUser | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const rows = await db
    .select({ user: profiles })
    .from(sessions)
    .innerJoin(profiles, eq(profiles.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, new Date())))
    .limit(1);
  const row = rows[0]?.user;
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    fullName: row.fullName,
    emailVerified: Boolean(row.emailVerifiedAt),
    createdAt: row.createdAt,
  };
}

/** Use in protected server components / layouts. Redirects anonymous visitors. */
export async function requireUser(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) redirect("/login?next=/dashboard");
  return user;
}

export async function registerUser(input: { email: string; password: string; fullName: string; storeName: string }) {
  const email = input.email.trim().toLowerCase();
  const passwordHash = await hashPassword(input.password);
  return db.transaction(async (tx) => {
    const [user] = await tx
      .insert(profiles)
      .values({ email, passwordHash, fullName: input.fullName.trim() })
      .returning();
    await tx.insert(stores).values({ ownerId: user.id, name: input.storeName.trim() });
    return user;
  });
}

export async function authenticate(email: string, password: string) {
  const [user] = await db.select().from(profiles).where(eq(profiles.email, email.trim().toLowerCase())).limit(1);
  if (!user) {
    // Burn comparable time to reduce user-enumeration signal.
    await verifyPassword(password, "scrypt$AAAAAAAAAAAAAAAAAAAAAA$AAAA");
    return null;
  }
  const ok = await verifyPassword(password, user.passwordHash);
  return ok ? user : null;
}

/** Creates a single-use, expiring token for email verification or password reset. Returns the raw token. */
export async function issueAuthToken(userId: string, type: "verify_email" | "reset_password"): Promise<string> {
  const token = randomToken(32);
  await db.insert(authTokens).values({
    userId,
    type,
    tokenHash: sha256(token),
    expiresAt: new Date(Date.now() + TOKEN_TTL_MS[type]),
  });
  return token;
}

export async function consumeAuthToken(rawToken: string, type: "verify_email" | "reset_password") {
  const [row] = await db
    .select()
    .from(authTokens)
    .where(
      and(
        eq(authTokens.tokenHash, sha256(rawToken)),
        eq(authTokens.type, type),
        gt(authTokens.expiresAt, new Date()),
        isNull(authTokens.usedAt),
      ),
    )
    .limit(1);
  if (!row) return null;
  await db.update(authTokens).set({ usedAt: new Date() }).where(eq(authTokens.id, row.id));
  return row;
}
