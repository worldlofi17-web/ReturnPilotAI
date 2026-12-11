import "server-only";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { whatsappConnections } from "@/db/schema";
import { decryptSecret, hmacSha256, safeEqual } from "@/lib/crypto";
import { config } from "@/lib/env";

/**
 * Official Meta WhatsApp Business Cloud API client (Graph API).
 * No unofficial libraries. Free-form text is only allowed inside the 24-hour
 * customer-service window; outside it, callers must use an approved template.
 */

export class WhatsAppApiError extends Error {
  constructor(message: string, public readonly status?: number, public readonly code?: number) {
    super(message);
    this.name = "WhatsAppApiError";
  }
}

export type WhatsAppConnection = {
  storeId: string;
  phoneNumberId: string;
  businessAccountId: string;
  accessToken: string;
};

const graph = () => `https://graph.facebook.com/${config.whatsapp.apiVersion}`;

export async function getWhatsAppConnection(storeId: string): Promise<WhatsAppConnection | null> {
  const [row] = await db.select().from(whatsappConnections).where(eq(whatsappConnections.storeId, storeId)).limit(1);
  if (!row || row.status !== "connected") return null;
  return {
    storeId,
    phoneNumberId: row.phoneNumberId,
    businessAccountId: row.businessAccountId,
    accessToken: decryptSecret(row.accessTokenEncrypted),
  };
}

async function graphRequest<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${graph()}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => ({}))) as { error?: { message: string; code: number }; [k: string]: unknown };
  if (!res.ok || json.error) {
    throw new WhatsAppApiError(json.error?.message ?? `WhatsApp API error (HTTP ${res.status})`, res.status, json.error?.code);
  }
  return json as T;
}

/** Sends a free-form text message. Returns the WhatsApp message id (wamid). */
export async function sendWhatsAppText(conn: WhatsAppConnection, to: string, body: string): Promise<string> {
  const json = await graphRequest<{ messages: Array<{ id: string }> }>(conn.accessToken, `/${conn.phoneNumberId}/messages`, {
    method: "POST",
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "text",
      text: { preview_url: false, body: body.slice(0, 4096) },
    }),
  });
  return json.messages[0].id;
}

/** Sends a product photo from a public image URL inside the service window. */
export async function sendWhatsAppImage(conn: WhatsAppConnection, to: string, link: string, caption: string): Promise<string> {
  const json = await graphRequest<{ messages: Array<{ id: string }> }>(conn.accessToken, `/${conn.phoneNumberId}/messages`, {
    method: "POST",
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "image",
      image: { link, caption: caption.slice(0, 1024) },
    }),
  });
  return json.messages[0].id;
}

/** Sends a single tappable reply option with an optional product photo. */
export async function sendWhatsAppReplyButton(
  conn: WhatsAppConnection,
  to: string,
  text: string,
  button: { id: string; title: string },
  imageUrl?: string,
): Promise<string> {
  const json = await graphRequest<{ messages: Array<{ id: string }> }>(conn.accessToken, `/${conn.phoneNumberId}/messages`, {
    method: "POST",
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "interactive",
      interactive: {
        type: "button",
        ...(imageUrl ? { header: { type: "image", image: { link: imageUrl } } } : {}),
        body: { text: text.slice(0, 1024) },
        action: { buttons: [{ type: "reply", reply: button }] },
      },
    }),
  });
  return json.messages[0].id;
}

/** Sends an approved template message (required outside the 24h service window). */
export async function sendWhatsAppTemplate(
  conn: WhatsAppConnection,
  to: string,
  template: { name: string; language?: string; bodyParams?: string[] },
): Promise<string> {
  const json = await graphRequest<{ messages: Array<{ id: string }> }>(conn.accessToken, `/${conn.phoneNumberId}/messages`, {
    method: "POST",
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to,
      type: "template",
      template: {
        name: template.name,
        language: { code: template.language ?? config.whatsapp.templateLanguage },
        ...(template.bodyParams?.length
          ? { components: [{ type: "body", parameters: template.bodyParams.map((text) => ({ type: "text", text })) }] }
          : {}),
      },
    }),
  });
  return json.messages[0].id;
}

/** Downloads customer-uploaded media. Media URLs are short-lived and require the same bearer token. */
export async function downloadWhatsAppMedia(conn: WhatsAppConnection, mediaId: string): Promise<{ data: Buffer; mimeType: string }> {
  const meta = await graphRequest<{ url: string; mime_type: string; file_size?: number }>(conn.accessToken, `/${mediaId}`);
  const res = await fetch(meta.url, {
    headers: { Authorization: `Bearer ${conn.accessToken}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new WhatsAppApiError(`Media download failed (HTTP ${res.status})`, res.status);
  const data = Buffer.from(await res.arrayBuffer());
  return { data, mimeType: meta.mime_type };
}

/**
 * Verifies a connection by reading the phone number and WABA from Meta. Used
 * when merchants save credentials, so the UI never reports a fake "connected" state.
 */
export async function verifyWhatsAppCredentials(input: { accessToken: string; phoneNumberId: string; businessAccountId: string }) {
  type PhonePage = {
    data: Array<{ id: string; display_phone_number?: string; verified_name?: string }>;
    paging?: { next?: string; cursors?: { after?: string } };
  };
  const query = new URLSearchParams({ fields: "id,display_phone_number,verified_name" });
  const seen = new Set<string>();
  while (true) {
    const page = await graphRequest<PhonePage>(input.accessToken, "/" + input.businessAccountId + "/phone_numbers?" + query);
    const phone = page.data.find((item) => item.id === input.phoneNumberId);
    if (phone) return { displayPhoneNumber: phone.display_phone_number ?? null, verifiedName: phone.verified_name ?? null };
    const after = page.paging?.next && page.paging.cursors?.after;
    if (!after || seen.has(after)) throw new WhatsAppApiError("Phone Number ID does not belong to this WhatsApp Business Account.");
    seen.add(after);
    query.set("after", after);
  }
}

/** Meta signs webhook bodies with the app secret: X-Hub-Signature-256 = sha256=HMAC(raw body). */
export function verifyWhatsAppSignature(rawBody: string, header: string | null, secret = config.whatsapp.appSecret): boolean {
  return Boolean(secret && header?.startsWith("sha256=") && safeEqual("sha256=" + hmacSha256(secret, rawBody), header));
}

export function verifyWhatsAppChallenge(params: URLSearchParams, expected = config.whatsapp.verifyToken): string | null {
  if (!expected) return null;
  if (params.get("hub.mode") === "subscribe" && safeEqual(params.get("hub.verify_token") ?? "", expected)) {
    return params.get("hub.challenge");
  }
  return null;
}

// ---------------------------------------------------------------------------
// Webhook payload types (subset) and parsing
// ---------------------------------------------------------------------------

export type InboundWhatsAppMessage = {
  id: string;
  from: string;
  timestamp: string;
  type: string;
  text?: { body: string };
  image?: { id: string; mime_type?: string; caption?: string; sha256?: string };
  button?: { text: string };
  interactive?: { button_reply?: { id?: string; title: string }; list_reply?: { title: string } };
};

export type WhatsAppStatusUpdate = {
  id: string;
  status: "sent" | "delivered" | "read" | "failed";
  errors?: Array<{ code: number; title: string }>;
};

export type ParsedWebhook = {
  businessAccountId?: string;
  phoneNumberId: string;
  displayPhoneNumber: string | null;
  contacts: Record<string, string>;
  messages: InboundWhatsAppMessage[];
  statuses: WhatsAppStatusUpdate[];
};

export function parseWhatsAppWebhook(body: unknown): ParsedWebhook[] {
  const out: ParsedWebhook[] = [];
  const entries = (body as { entry?: Array<{ id?: string; changes?: Array<{ value?: Record<string, unknown> }> }> })?.entry ?? [];
  for (const entry of entries) {
    for (const change of entry.changes ?? []) {
      const value = change.value as {
        metadata?: { phone_number_id?: string; display_phone_number?: string };
        contacts?: Array<{ wa_id: string; profile?: { name?: string } }>;
        messages?: InboundWhatsAppMessage[];
        statuses?: WhatsAppStatusUpdate[];
      } | undefined;
      if (!value?.metadata?.phone_number_id) continue;
      const contacts: Record<string, string> = {};
      for (const c of value.contacts ?? []) if (c.profile?.name) contacts[c.wa_id] = c.profile.name;
      out.push({
        businessAccountId: entry.id,
        phoneNumberId: value.metadata.phone_number_id,
        displayPhoneNumber: value.metadata.display_phone_number ?? null,
        contacts,
        messages: value.messages ?? [],
        statuses: value.statuses ?? [],
      });
    }
  }
  return out;
}
