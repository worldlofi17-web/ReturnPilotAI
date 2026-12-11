import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { db } from "@/db";
import { activityLogs } from "@/db/schema";
import { hmacSha256, safeEqual } from "@/lib/crypto";
import { appUrl, requireEnv } from "@/lib/env";

// ---------------------------------------------------------------------------
// Audit trail
// ---------------------------------------------------------------------------

export async function logActivity(entry: {
  storeId: string;
  actorType: "merchant" | "system" | "customer" | "ai" | "shopify" | "whatsapp";
  actorId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  metadata?: Record<string, unknown>;
}) {
  await db.insert(activityLogs).values({
    storeId: entry.storeId,
    actorType: entry.actorType,
    actorId: entry.actorId ?? null,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    metadata: entry.metadata ?? {},
  });
}

// ---------------------------------------------------------------------------
// Fixed-window in-memory rate limiter (per process). For multi-instance
// deployments, back this with Redis / Upstash or the database.
// ---------------------------------------------------------------------------

const buckets = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(key: string, limit: number, windowMs: number): { ok: boolean; retryAfterSec: number } {
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, retryAfterSec: 0 };
  }
  if (bucket.count >= limit) {
    return { ok: false, retryAfterSec: Math.ceil((bucket.resetAt - now) / 1000) };
  }
  bucket.count += 1;
  return { ok: true, retryAfterSec: 0 };
}

// ---------------------------------------------------------------------------
// Email (Resend when configured; otherwise logged for local development only).
// ---------------------------------------------------------------------------

export async function sendEmail(to: string, subject: string, html: string, text: string): Promise<{ delivered: boolean }> {
  const { config } = await import("@/lib/env");
  const apiKey = config.email.resendApiKey;
  if (!apiKey) {
    if (process.env.NODE_ENV !== "production") {
      console.info(`[email:dev] to=${to} subject="${subject}"\n${text}`);
    }
    return { delivered: false };
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: config.email.from, to, subject, html, text }),
  });
  if (!res.ok) {
    console.error("[email] send failed", res.status);
    return { delivered: false };
  }
  return { delivered: true };
}

export function authLink(pathname: string, token: string): string {
  return `${appUrl()}${pathname}?token=${encodeURIComponent(token)}`;
}

// ---------------------------------------------------------------------------
// Private evidence download helpers and local fallback for older records.
// ---------------------------------------------------------------------------

const STORAGE_ROOT = process.env.EVIDENCE_STORAGE_DIR ?? path.join(process.cwd(), ".storage", "evidence");
export const ALLOWED_EVIDENCE_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
export const MAX_EVIDENCE_BYTES = 4 * 1024 * 1024;

export async function readEvidenceFile(storagePath: string): Promise<Buffer> {
  const resolved = path.resolve(STORAGE_ROOT, storagePath);
  if (!resolved.startsWith(path.resolve(STORAGE_ROOT) + path.sep)) throw new Error("Invalid storage path");
  return readFile(resolved);
}

const SIGNED_URL_TTL_SEC = 60 * 10;

function evidenceSecret() {
  return requireEnv(process.env.ENCRYPTION_KEY ? "ENCRYPTION_KEY" : "SESSION_SECRET");
}

export function signEvidenceUrl(evidenceId: string): string {
  const exp = Math.floor(Date.now() / 1000) + SIGNED_URL_TTL_SEC;
  const sig = hmacSha256(evidenceSecret(), `${evidenceId}:${exp}`);
  return `/api/evidence/${evidenceId}?exp=${exp}&sig=${sig}`;
}

export function verifyEvidenceSignature(evidenceId: string, exp: string, sig: string): boolean {
  const expNum = Number(exp);
  if (!Number.isFinite(expNum) || expNum < Date.now() / 1000) return false;
  const expected = hmacSha256(evidenceSecret(), `${evidenceId}:${expNum}`);
  return safeEqual(expected, sig);
}
