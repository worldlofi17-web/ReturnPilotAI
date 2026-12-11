import { NextResponse, type NextRequest } from "next/server";
import { processWhatsAppWebhook } from "@/lib/conversation";
import { verifyWhatsAppChallenge, verifyWhatsAppSignature } from "@/lib/whatsapp";
import { rateLimit } from "@/lib/infra";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { whatsappConnections } from "@/db/schema";
import { decryptSecret } from "@/lib/crypto";
import { config } from "@/lib/env";

export const dynamic = "force-dynamic";

async function getWebhookAuth(connectionId: string) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(connectionId)) return null;
  const [connection] = await db.select({ webhookAuth: whatsappConnections.webhookAuth })
    .from(whatsappConnections).where(eq(whatsappConnections.id, connectionId)).limit(1);
  return connection?.webhookAuth ?? null;
}

/** Meta webhook verification handshake (hub.mode / hub.verify_token / hub.challenge). */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const connectionId = params.get("connection");
  const auth = connectionId === null ? null : await getWebhookAuth(connectionId);
  const expected = connectionId === null ? config.whatsapp.verifyToken : auth && decryptSecret(auth.verifyTokenEncrypted);
  const challenge = expected ? verifyWhatsAppChallenge(params, expected) : null;
  if (challenge === null) return new Response("Forbidden", { status: 403 });
  return new Response(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
}

/**
 * Incoming WhatsApp events. The X-Hub-Signature-256 HMAC is verified over the raw
 * body first. Returning 5xx lets Meta retry; duplicate wamids are ignored safely.
 */
export async function POST(req: NextRequest) {
  const limit = rateLimit(`whatsapp-webhook:${req.headers.get("x-forwarded-for") ?? "meta"}`, 1000, 60_000);
  if (!limit.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });

  const rawBody = await req.text();
  const params = new URL(req.url).searchParams;
  const connectionId = params.get("connection");
  const auth = connectionId === null ? null : await getWebhookAuth(connectionId);
  const secret = connectionId === null ? config.whatsapp.appSecret : auth && decryptSecret(auth.appSecretEncrypted);
  if (!secret || !verifyWhatsAppSignature(rawBody, req.headers.get("x-hub-signature-256"), secret)) {
    return NextResponse.json({ error: "invalid_signature" }, { status: 401 });
  }
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  try {
    const results = await processWhatsAppWebhook(body, connectionId);
    return NextResponse.json({ ok: true, results });
  } catch (err) {
    console.error("[whatsapp:webhook]", (err as Error).message);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
