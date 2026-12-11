import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { conversations, messages, orders, products, returnEvidence, shopifyConnections, stores, webhookEvents, whatsappConnections } from "@/db/schema";
import { classifyWithRules, render, TEMPLATES } from "@/lib/ai";
import { ALLOWED_EVIDENCE_TYPES, MAX_EVIDENCE_BYTES } from "@/lib/infra";
import { getOrCreateConversation, notifyMerchant, sendCustomerMessage } from "@/lib/messaging";
import { extractOrderNumber, normalizePhone } from "@/lib/phone";
import { getActivePolicy, submitReturnRequest } from "@/lib/returns";
import { ShopifyApiError, ShopifyAuthError, getActiveShopifyConnection } from "@/lib/shopify/client";
import { fetchOrderByName, upsertOrder } from "@/lib/shopify/sync";
import {
  downloadWhatsAppMedia,
  getWhatsAppConnection,
  parseWhatsAppWebhook,
  type InboundWhatsAppMessage,
  type WhatsAppConnection,
  type WhatsAppStatusUpdate,
} from "@/lib/whatsapp";

type Lang = "en" | "hi" | "hinglish";
type Step = "menu" | "order" | "email" | "item" | "reason" | "photo" | "confirm" | "submitted" | "handoff";
type ReturnItem = { id: string; label: string; quantity: number };
type Ctx = {
  step?: Step;
  language?: Lang;
  action?: "return" | "cancel";
  orderNumber?: string;
  recentOrderNumbers?: string[];
  orderId?: string;
  orderName?: string;
  items?: ReturnItem[];
  itemId?: string;
  reasonCategory?: string;
  reasonText?: string;
  evidenceIds?: string[];
  returnNumber?: number;
  returnRequestId?: string;
  verificationAttempts?: number;
};

const reasons = [
  ["wrong_size", "Wrong size"],
  ["damaged", "Damaged item"],
  ["wrong_product", "Wrong item"],
  ["quality_issue", "Quality issue"],
  ["not_as_described", "Not as described"],
  ["no_longer_needed", "No longer needed"],
  ["other", "Other"],
] as const;

const emailPattern = /[^\s<>(),;:"@]+@[^\s<>(),;:"@]+\.[^\s<>(),;:"@]+/g;
const menu = (store: string) =>
  `Hi! Welcome to ${store} support. How can we help you today?\n\n1. Return an item\n2. Request an order cancellation\n3. Talk to our team\n\nReply with 1, 2, or 3.`;
const askOrder = "Please send the order number from your order confirmation (for example, #1024).";
const askEmail = "Please send the email used at checkout to verify this order. Reply SUPPORT if you checked out without an email or used a different number.";
const orderOptions = (numbers: string[]) =>
  `Here are recent orders linked to this WhatsApp number. Which one can we help with?\n\n${numbers.map((number, index) => `${index + 1}. Order #${number}`).join("\n")}\n\nReply with the option number, or send another order number with # (for example, #1024).`;
const askReason = (item: string) =>
  `Why would you like to return ${item}? Reply with a number or describe the issue.\n\n${reasons.map(([, label], i) => `${i + 1}. ${label}`).join("\n")}`;

const MAX_INBOUND_AGE_MS = 5 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 60 * 1000;

const eventTime = (message: InboundWhatsAppMessage) => /^\d+$/.test(message.timestamp) ? Number(message.timestamp) * 1000 : NaN;

type Params = { storeId: string; storeName: string; conn: WhatsAppConnection; msg: InboundWhatsAppMessage; contactName: string | null };

function extractText(msg: InboundWhatsAppMessage): string {
  switch (msg.type) {
    case "text": return msg.text?.body ?? "";
    case "image": return msg.image?.caption ?? "";
    case "button": return msg.button?.text ?? "";
    case "interactive": return msg.interactive?.button_reply?.title ?? msg.interactive?.list_reply?.title ?? "";
    default: return "";
  }
}

/** Order ownership is scoped to the store and checked against the order snapshot. */
async function findOrder(storeId: string, orderNumber: string) {
  const findLocal = () =>
    db.select().from(orders)
      .where(and(eq(orders.storeId, storeId), eq(orders.orderNumber, orderNumber)))
      .limit(1)
      .then(([order]) => order);

  const local = await findLocal();
  if (local?.email && local.phone) return local;
  try {
    const conn = await getActiveShopifyConnection(storeId);
    const live = await fetchOrderByName(conn, orderNumber);
    if (live) {
      await upsertOrder(storeId, live);
      return findLocal();
    }
  } catch (err) {
    if (!(err instanceof ShopifyApiError || err instanceof ShopifyAuthError)) throw err;
  }
  return local;
}

async function getProductPhotos(storeId: string, items: { productId: string | null }[]) {
  const ids = [...new Set(items.flatMap(({ productId }) => productId ? [productId] : []))];
  if (!ids.length) return new Map<string, string>();
  const catalog = await db.select({ id: products.shopifyProductId, imageUrl: products.imageUrl }).from(products)
    .where(and(eq(products.storeId, storeId), inArray(products.shopifyProductId, ids)));
  const photos = new Map<string, string>();
  for (const { id, imageUrl } of catalog) {
    if (imageUrl?.startsWith("https://")) photos.set(id, imageUrl);
  }
  return photos;
}

async function saveInboundImage(storeId: string, conversationId: string, conn: WhatsAppConnection, mediaId: string) {
  try {
    const { data, mimeType } = await downloadWhatsAppMedia(conn, mediaId);
    const extension = ALLOWED_EVIDENCE_TYPES[mimeType];
    if (!extension || !data.length) return { error: "unsupported" as const };
    if (data.length > MAX_EVIDENCE_BYTES) return { error: "too_large" as const };
    const id = randomUUID();
    await db.insert(returnEvidence).values({
      id,
      storeId,
      conversationId,
      kind: "photo",
      storagePath: `${storeId}/${id}.${extension}`,
      content: data,
      mimeType,
      sizeBytes: data.length,
      sha256: createHash("sha256").update(data).digest("hex"),
      source: "whatsapp",
      whatsappMediaId: mediaId,
    });
    return { evidenceId: id };
  } catch (err) {
    console.error("[whatsapp] evidence download failed:", (err as Error).message);
    return { error: "failed" as const };
  }
}

/**
 * Handles one inbound message. The unique constraint on webhook_events(source, external_id)
 * makes redelivered webhooks no-ops, so no reply or return is ever created twice.
 */
export async function handleInboundMessage(params: Params): Promise<"processed" | "duplicate" | "ignored"> {
  const phone = normalizePhone(params.msg.from);
  const sentAt = eventTime(params.msg);
  const now = Date.now();
  const hasContent = params.msg.type === "image" ? Boolean(params.msg.image?.id) : Boolean(extractText(params.msg).trim());
  if (!phone || !params.msg.id || !hasContent || !Number.isFinite(sentAt) ||
      sentAt < now - MAX_INBOUND_AGE_MS || sentAt > now + MAX_CLOCK_SKEW_MS) return "ignored";

  const claimed = await db
    .insert(webhookEvents)
    .values({ source: "whatsapp", externalId: params.msg.id, topic: "message", storeId: params.storeId })
    .onConflictDoNothing()
    .returning({ id: webhookEvents.id });
  if (claimed.length === 0) return "duplicate";

  try {
    const outcome = await processMessage(params, phone, new Date(sentAt));
    await db.update(webhookEvents).set({ status: outcome ?? "processed", processedAt: new Date() }).where(eq(webhookEvents.id, claimed[0].id));
    return outcome ?? "processed";
  } catch (err) {
    // Release the claim so WhatsApp's retry can process the message again.
    await db.delete(webhookEvents).where(eq(webhookEvents.id, claimed[0].id));
    throw err;
  }
}

async function processMessage(params: Params, phone: string, sentAt: Date): Promise<"ignored" | void> {
  const { storeId, conn, msg } = params;
  const input = extractText(msg).trim();
  const text = input.replace(emailPattern, "[email hidden]");
  const choice = msg.type === "image" ? "" : text.toLowerCase();
  const conv = await getOrCreateConversation(storeId, phone, params.contactName);
  // Older events can arrive after a newer turn when Meta retries delivery.
  if (conv.lastInboundAt && sentAt < conv.lastInboundAt) return "ignored";
  const previous = (conv.context ?? {}) as Ctx;
  let ctx: Ctx = previous.step ? { ...previous } : previous.returnRequestId
    ? { step: "submitted", returnNumber: previous.returnNumber, returnRequestId: previous.returnRequestId, language: previous.language }
    : { step: conv.status === "escalated" ? "handoff" : "menu" };
  const step = ctx.step;
  const now = new Date();

  const [inbound] = await db.insert(messages).values({
    storeId,
    conversationId: conv.id,
    direction: "inbound",
    senderType: "customer",
    type: msg.type === "image" ? "image" : "text",
    body: text || null,
    waMessageId: msg.id,
    deliveryStatus: "received",
    raw: { type: msg.type, timestamp: msg.timestamp },
  }).onConflictDoNothing({ target: messages.waMessageId }).returning({ id: messages.id });
  if (!inbound) return "ignored";

  await db.update(conversations)
    .set({ lastInboundAt: sentAt, lastMessageAt: now, customerName: params.contactName ?? conv.customerName, updatedAt: now })
    .where(eq(conversations.id, conv.id));

  const send = async (next: Step, reply: string, handoffDetail?: string) => {
    ctx.step = next;
    const handoff = next === "handoff";
    const state = next === "order" || next === "email" ? "awaiting_order"
      : next === "reason" ? "awaiting_reason"
      : next === "photo" ? "awaiting_evidence"
      : handoff ? "escalated" : next;
    await db.update(conversations).set({
      state,
      status: handoff ? "escalated" : "open",
      needsAttention: handoff,
      language: ctx.language ?? "en",
      context: ctx,
      updatedAt: new Date(),
    }).where(eq(conversations.id, conv.id));
    if (handoffDetail) {
      await notifyMerchant({
        storeId,
        type: "conversation.escalated",
        title: handoffDetail,
        body: `${params.contactName ?? phone} requested help on WhatsApp. Open the conversation to review.`,
        link: `/returns?conversation=${conv.id}`,
        idempotencyKey: `conversation.escalated:${inbound.id}`,
      });
    }
    await sendReply(storeId, conv.id, phone, inbound.id, reply);
  };
  const handoff = (detail: string) => send(
    "handoff",
    "I've shared your request with our support team. They'll follow up here on WhatsApp.",
    detail,
  );
  const showMenu = () => {
    ctx = { verificationAttempts: ctx.verificationAttempts };
    return send("menu", menu(params.storeName));
  };

  if (choice === "menu" || /^(hi+|hello|hey|namaste)[!. ]*$/.test(choice)) return showMenu();
  if (step === "handoff") {
    await db.update(conversations).set({ needsAttention: true }).where(eq(conversations.id, conv.id));
    return;
  }
  if (/^(support|human|agent|talk to (our team|support))$/.test(choice) || (step === "menu" && choice === "3")) {
    return handoff("WhatsApp support requested");
  }

  if (step === "submitted") {
    return send("submitted", `Your return request RET-${ctx.returnNumber} has been submitted. Reply MENU if you need help with another order.`);
  }
  if (step === "menu") {
    const cancel = choice === "2" || /\bcancel\b/.test(choice);
    const startReturn = choice === "1" || /\b(return|refund|exchange|wapas|wapis|vapas)\b/.test(choice);
    if (!cancel && !startReturn) return showMenu();

    ctx.action = cancel ? "cancel" : "return";
    const recent = await db.select({ orderNumber: orders.orderNumber, lineItems: orders.lineItems }).from(orders)
      .where(and(eq(orders.storeId, storeId), eq(orders.phone, phone)))
      .orderBy(desc(orders.orderCreatedAt), desc(orders.id)).limit(5);
    ctx.recentOrderNumbers = recent.map(({ orderNumber }) => orderNumber);
    if (!recent.length) return send("order", askOrder);
    if (cancel) return send("order", orderOptions(ctx.recentOrderNumbers));

    await send("order", "Choose an order below to start your return. You can also reply with its option number or enter an order number like #1024.");
    const photos = await getProductPhotos(storeId, recent.flatMap((order) => order.lineItems.slice(0, 3)));
    for (const [index, order] of recent.entries()) {
      const preview = order.lineItems.slice(0, 3);
      const lines = preview.map((item) =>
        `${[item.title, item.variantTitle].filter(Boolean).join(" / ").slice(0, 110)} | Qty ${item.quantity}`);
      if (order.lineItems.length > preview.length) lines.push(`+${order.lineItems.length - preview.length} more`);
      const imageUrl = preview.map(({ productId }) => productId ? photos.get(productId) : undefined).find(Boolean);
      await sendCustomerMessage({
        storeId,
        conversationId: conv.id,
        phone,
        text: [`${index + 1}. Order #${order.orderNumber}`, ...lines].join("\n"),
        replyButton: { id: `choose-order:${order.orderNumber}`, title: "Choose order" },
        imageUrl,
        idempotencyKey: `reply:${inbound.id}:order:${index}`,
        senderType: "ai",
      });
    }
    return;
  }

  if (step === "order") {
    const buttonId = msg.type === "interactive" ? msg.interactive?.button_reply?.id : undefined;
    const selectedOrder = buttonId
      ? ctx.recentOrderNumbers?.find((number) => buttonId === `choose-order:${number}`)
      : /^\d+$/.test(choice) ? ctx.recentOrderNumbers?.[Number(choice) - 1] : undefined;
    const orderNumber = selectedOrder ?? (msg.type === "text" ? extractOrderNumber(text) : null);
    if (!orderNumber) {
      return send("order", ctx.recentOrderNumbers?.length ? orderOptions(ctx.recentOrderNumbers) : askOrder);
    }
    ctx.orderNumber = orderNumber;
    return send("email", askEmail);
  }
  if (step === "email") {
    const email = msg.type === "text" ? input.match(emailPattern)?.[0]?.toLowerCase() : null;
    if (!email) return send("email", askEmail);
    const order = await findOrder(storeId, ctx.orderNumber!);
    if (!order || normalizePhone(order.phone) !== phone || order.email?.trim().toLowerCase() !== email) {
      ctx.verificationAttempts = (ctx.verificationAttempts ?? 0) + 1;
      if (ctx.verificationAttempts >= 2) return handoff("Order verification needs support");
      return send("email", "We couldn't verify those details. Please check the checkout email and try it once more. Reply MENU to choose a different order or SUPPORT for help.");
    }
    delete ctx.verificationAttempts;
    ctx.orderId = order.id;
    ctx.orderName = order.name;
    if (ctx.action === "cancel") return handoff(`Cancellation requested for verified order ${order.name}`);
    ctx.items = order.lineItems.map((item) => ({
      id: item.id,
      quantity: item.quantity,
      label: [item.title, item.variantTitle].filter(Boolean).join(" / ").slice(0, 60),
    }));
    if (!ctx.items.length) return handoff("Verified order needs item review");
    const options = ctx.items.map((item, index) => `${index + 1}. ${item.label} (qty ${item.quantity})`).join("\n");
    await send("item", `Order ${order.name} is verified. Which item would you like to return? Reply with its number.\n\n${options}`);
    const previewItems = order.lineItems.slice(0, 5);
    const photos = await getProductPhotos(storeId, previewItems);
    for (const [index, item] of previewItems.entries()) {
      const imageUrl = item.productId ? photos.get(item.productId) : null;
      if (!imageUrl) continue;
      await sendCustomerMessage({
        storeId,
        conversationId: conv.id,
        phone,
        text: `${index + 1}. ${ctx.items[index].label}`,
        imageUrl,
        idempotencyKey: `reply:${inbound.id}:photo:${item.id}`,
        senderType: "ai",
      });
    }
    return;
  }

  if (/\bcancel\b/.test(choice)) {
    return send(step!, "To request an order cancellation, reply MENU and choose option 2.");
  }
  if (step === "item") {
    const item = /^\d+$/.test(choice) ? ctx.items?.[Number(choice) - 1] : undefined;
    if (!item) {
      const options = ctx.items?.map(({ label, quantity }, index) => `${index + 1}. ${label} (qty ${quantity})`).join("\n");
      return send("item", `Please reply with the number of the item you want to return.\n\n${options ?? ""}`);
    }
    ctx.itemId = item.id;
    return send("reason", askReason(item.label));
  }

  const selected = ctx.items?.find(({ id }) => id === ctx.itemId);
  if (!selected) return showMenu();
  const confirm = () => {
    const reason = reasons.find(([key]) => key === ctx.reasonCategory)?.[1] ?? "Other";
    return send("confirm", `Please review your return request.\n\nOrder: ${ctx.orderName}\nItem: ${selected.label} (qty ${selected.quantity})\nReason: ${reason}\n\nReply CONFIRM to submit for review or MENU to start over.`);
  };
  const photoPrompt = "Please send a clear photo of the item and its label or packaging if available. If you can't share a photo, reply SKIP to continue for review.";
  if (step === "reason") {
    if (msg.type !== "text" || !text) return send("reason", askReason(selected.label));
    const numbered = /^\d+$/.test(choice);
    const option = numbered ? reasons[Number(choice) - 1] : undefined;
    if (numbered && !option) return send("reason", askReason(selected.label));
    const turn = classifyWithRules({
      storeName: params.storeName,
      expectedStep: "ask_reason",
      stepHistory: [],
      verifiedOrder: null,
      history: [],
      inboundText: text,
      hasImage: false,
    });
    if (turn.needs_human) return handoff("WhatsApp support requested");
    const category = option?.[0] ?? turn.reason_category;
    if (!category) return send("reason", askReason(selected.label));
    ctx.reasonCategory = category;
    ctx.reasonText = option?.[1] ?? turn.reason_text ?? undefined;
    ctx.language = turn.language;
    const policy = await getActivePolicy(storeId);
    if (policy.input.requiresPhotoEvidence || policy.input.photoRequiredReasons.includes(category)) {
      return send("photo", photoPrompt);
    }
    return confirm();
  }
  if (step === "photo") {
    if (choice === "skip") return confirm();
    if (msg.type !== "image" || !msg.image?.id) return send("photo", photoPrompt);
    const saved = await saveInboundImage(storeId, conv.id, conn, msg.image.id);
    if (!saved.evidenceId) return send("photo", `We couldn't use that image. ${photoPrompt}`);
    await db.update(messages).set({ evidenceId: saved.evidenceId }).where(eq(messages.id, inbound.id));
    ctx.evidenceIds = [saved.evidenceId];
    return confirm();
  }
  if (step !== "confirm") return showMenu();
  if (choice !== "confirm" || msg.type !== "text") return confirm();

  const [order] = await db.select().from(orders)
    .where(and(eq(orders.storeId, storeId), eq(orders.id, ctx.orderId!))).limit(1);
  if (!order || normalizePhone(order.phone) !== phone) return handoff("Order verification needs support");
  const lineItems = order.lineItems.filter(({ id }) => id === selected.id);
  if (lineItems[0]?.quantity !== selected.quantity) return handoff("Verified order needs item review");

  const rr = await submitReturnRequest({
    storeId,
    order: { ...order, lineItems },
    conversationId: conv.id,
    customerPhone: phone,
    customerName: params.contactName ?? conv.customerName,
    reasonCategory: ctx.reasonCategory!,
    reasonText: ctx.reasonText ?? null,
    evidenceIds: ctx.evidenceIds ?? [],
    aiSummary: `${order.name}: ${selected.label}. Reason: ${ctx.reasonText ?? ctx.reasonCategory}.`,
    aiClassification: { source: "rules", reason_category: ctx.reasonCategory },
    idempotencyKey: `conv:${conv.id}:order:${order.id}:item:${selected.id}`,
  });
  ctx.returnRequestId = rr.id;
  ctx.returnNumber = rr.displayNumber;
  const template = rr.eligibility === "eligible" ? TEMPLATES.submittedEligible : TEMPLATES.submittedReview;
  return send("submitted", render(template, ctx.language ?? "en", { rr: `RET-${rr.displayNumber}` }));
}

async function sendReply(storeId: string, conversationId: string, phone: string, inboundId: string, text: string) {
  await sendCustomerMessage({
    storeId,
    phone,
    text,
    idempotencyKey: `reply:${inboundId}`,
    senderType: "ai",
    conversationId,
  });
}

/** Applies WhatsApp delivery receipts (sent / delivered / read / failed) to outbound messages. */
export async function handleStatusUpdates(storeId: string, statuses: WhatsAppStatusUpdate[]) {
  const rank: Record<string, number> = { queued: 0, sent: 1, delivered: 2, read: 3, failed: 4 };
  for (const s of statuses) {
    const [row] = await db
      .select({ id: messages.id, deliveryStatus: messages.deliveryStatus })
      .from(messages)
      .where(and(eq(messages.storeId, storeId), eq(messages.waMessageId, s.id)))
      .limit(1);
    if (!row) continue;
    // Receipts can arrive out of order; never move a message backwards.
    if (s.status !== "failed" && (rank[s.status] ?? 0) <= (rank[row.deliveryStatus] ?? 0)) continue;
    await db
      .update(messages)
      .set({
        deliveryStatus: s.status,
        errorMessage: s.status === "failed" ? (s.errors?.[0]?.title ?? "Delivery failed").slice(0, 500) : null,
        updatedAt: new Date(),
      })
      .where(eq(messages.id, row.id));
  }
}

/**
 * Entry point for POST /api/webhooks/whatsapp (signature verified by the route).
 * Routes each change to the store owning the receiving phone number.
 */
export async function processWhatsAppWebhook(body: unknown, connectionId: string | null) {
  const results: Array<{ phoneNumberId: string; processed: number; duplicates: number }> = [];
  for (const entry of parseWhatsAppWebhook(body)) {
    if (connectionId !== null && !entry.businessAccountId) continue;
    const [connection] = await db
      .select({ storeId: whatsappConnections.storeId })
      .from(whatsappConnections)
      .where(and(
        eq(whatsappConnections.phoneNumberId, entry.phoneNumberId),
        connectionId === null ? isNull(whatsappConnections.webhookAuth) : eq(whatsappConnections.id, connectionId),
        entry.businessAccountId ? eq(whatsappConnections.businessAccountId, entry.businessAccountId) : undefined,
      ))
      .limit(1);
    if (!connection) continue;
    const storeId = connection.storeId;
    const conn = await getWhatsAppConnection(storeId);
    const [store] = await db.select({ name: stores.name, shopName: shopifyConnections.shopName }).from(stores)
      .leftJoin(shopifyConnections, eq(shopifyConnections.storeId, stores.id))
      .where(eq(stores.id, storeId)).limit(1);
    let processed = 0;
    let duplicates = 0;
    if (conn && store) {
      const businessPhone = normalizePhone(entry.displayPhoneNumber);
      for (const msg of [...entry.messages].sort((a, b) => eventTime(a) - eventTime(b))) {
        if (businessPhone && normalizePhone(msg.from) === businessPhone) continue;
        const outcome = await handleInboundMessage({ storeId, storeName: store.shopName?.trim() || store.name, conn, msg, contactName: entry.contacts[msg.from] ?? null });
        if (outcome === "processed") processed++;
        if (outcome === "duplicate") duplicates++;
      }
    }
    await handleStatusUpdates(storeId, entry.statuses);
    results.push({ phoneNumberId: entry.phoneNumberId, processed, duplicates });
  }
  return results;
}
