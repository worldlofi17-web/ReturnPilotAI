import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { conversations, messages, notifications, profiles, stores } from "@/db/schema";
import { getWhatsAppConnection, sendWhatsAppImage, sendWhatsAppReplyButton, sendWhatsAppTemplate, sendWhatsAppText, WhatsAppApiError } from "@/lib/whatsapp";

const WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Notifies the merchant in-app. Idempotent: the same key never creates two rows,
 * so retries and duplicate webhooks cannot spam the dashboard.
 */
export async function notifyMerchant(params: {
  storeId: string;
  type: string;
  title: string;
  body: string;
  link?: string;
  idempotencyKey: string;
  metadata?: Record<string, unknown>;
}) {
  const [store] = await db.select({ ownerId: stores.ownerId }).from(stores).where(eq(stores.id, params.storeId)).limit(1);
  await db
    .insert(notifications)
    .values({
      storeId: params.storeId,
      recipientId: store?.ownerId ?? null,
      type: params.type,
      channel: "in_app",
      title: params.title,
      body: params.body,
      link: params.link ?? null,
      idempotencyKey: `in_app:${params.idempotencyKey}`,
      metadata: params.metadata ?? {},
    })
    .onConflictDoNothing();
}

/** Returns the conversation for a phone number, creating it if needed. */
export async function getOrCreateConversation(storeId: string, phone: string, customerName?: string | null) {
  await db
    .insert(conversations)
    .values({ storeId, customerPhone: phone, customerName: customerName ?? null })
    .onConflictDoNothing();
  const [conv] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.storeId, storeId), eq(conversations.customerPhone, phone)))
    .limit(1);
  return conv;
}

/** WhatsApp allows free-form replies only within 24h of the customer's last inbound message. */
export function isWithinServiceWindow(lastInboundAt: Date | null): boolean {
  return !!lastInboundAt && Date.now() - lastInboundAt.getTime() < WINDOW_MS;
}

/**
 * Sends a customer-facing WhatsApp message with idempotency and full persistence.
 * - Free-form text inside the 24h window.
 * - Outside it, an approved template named by WHATSAPP_UPDATE_TEMPLATE is required;
 *   without one the message is recorded as failed rather than sent non-compliantly.
 */
export async function sendCustomerMessage(params: {
  storeId: string;
  phone: string;
  text: string;
  idempotencyKey: string;
  senderType: "ai" | "merchant" | "system";
  conversationId?: string;
  imageUrl?: string;
  replyButton?: { id: string; title: string };
}): Promise<{ status: "sent" | "failed" | "duplicate" | "skipped" }> {
  const existing = await db.select({ id: messages.id }).from(messages).where(eq(messages.idempotencyKey, params.idempotencyKey)).limit(1);
  if (existing.length) return { status: "duplicate" };

  const conv = params.conversationId
    ? (await db.select().from(conversations).where(eq(conversations.id, params.conversationId)).limit(1))[0]
    : await getOrCreateConversation(params.storeId, params.phone);
  if (!conv) return { status: "skipped" };

  const [pending] = await db
    .insert(messages)
    .values({
      storeId: params.storeId,
      conversationId: conv.id,
      direction: "outbound",
      senderType: params.senderType,
      type: params.imageUrl ? "image" : "text",
      body: params.text,
      idempotencyKey: params.idempotencyKey,
      deliveryStatus: "queued",
    })
    .onConflictDoNothing({ target: messages.idempotencyKey })
    .returning({ id: messages.id });
  if (!pending) return { status: "duplicate" };

  const conn = await getWhatsAppConnection(params.storeId);
  const withinWindow = isWithinServiceWindow(conv.lastInboundAt);
  const templateName = process.env.WHATSAPP_UPDATE_TEMPLATE;

  try {
    if (!conn) throw new Error("WhatsApp is not connected for this store");
    let waId: string;
    if (withinWindow) {
      if (params.replyButton) {
        try {
          waId = await sendWhatsAppReplyButton(conn, conv.customerPhone, params.text, params.replyButton, params.imageUrl);
        } catch (error) {
          if (!(error instanceof WhatsAppApiError) || error.status !== 400) throw error;
          waId = await sendWhatsAppText(conn, conv.customerPhone, params.text);
        }
      } else {
        waId = params.imageUrl
          ? await sendWhatsAppImage(conn, conv.customerPhone, params.imageUrl, params.text)
          : await sendWhatsAppText(conn, conv.customerPhone, params.text);
      }
    } else if (templateName && !params.imageUrl && !params.replyButton) {
      waId = await sendWhatsAppTemplate(conn, conv.customerPhone, { name: templateName, bodyParams: [params.text.slice(0, 1024)] });
    } else {
      throw new Error("Outside the 24-hour window and no approved update template is configured (WHATSAPP_UPDATE_TEMPLATE)");
    }
    await db.update(messages).set({ deliveryStatus: "sent", waMessageId: waId, updatedAt: new Date() }).where(eq(messages.id, pending.id));
    await db.update(conversations).set({ lastMessageAt: new Date(), updatedAt: new Date() }).where(eq(conversations.id, conv.id));
    return { status: "sent" };
  } catch (err) {
    const message = err instanceof WhatsAppApiError ? err.message : (err as Error).message;
    await db.update(messages).set({ deliveryStatus: "failed", errorMessage: message.slice(0, 500), updatedAt: new Date() }).where(eq(messages.id, pending.id));
    return { status: "failed" };
  }
}

export async function latestConversationForPhone(storeId: string, phone: string) {
  const [row] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.storeId, storeId), eq(conversations.customerPhone, phone)))
    .orderBy(desc(conversations.updatedAt))
    .limit(1);
  return row ?? null;
}

export async function ownerEmail(storeId: string): Promise<string | null> {
  const [row] = await db
    .select({ email: profiles.email })
    .from(stores)
    .innerJoin(profiles, eq(profiles.id, stores.ownerId))
    .where(eq(stores.id, storeId))
    .limit(1);
  return row?.email ?? null;
}
