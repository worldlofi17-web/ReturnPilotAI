"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { notifications, profiles, returnPolicies, shopifyConnections, stores, whatsappConnections, returnRequests, orders, products, customers, returnItems, activityLogs } from "@/db/schema";
import { decryptSecret, encryptSecret, hashPassword, verifyPassword } from "@/lib/crypto";
import { requireTenant } from "@/lib/tenancy";
import { config } from "@/lib/env";
import { getSessionUser, STORE_COOKIE } from "@/lib/auth/session";
import { logActivity } from "@/lib/infra";
import { normalizeShopDomain, normalizePhone } from "@/lib/phone";
import { beginInstall } from "@/lib/shopify/oauth";
import { syncShopifyData } from "@/lib/shopify/sync";
import { getActiveShopifyConnection } from "@/lib/shopify/client";
import { applyDecision, exportReturnsCsv, refreshAnalytics, type DecisionAction, type ReturnFilters } from "@/lib/returns";
import { sendWhatsAppTemplate, sendWhatsAppText, getWhatsAppConnection, verifyWhatsAppCredentials } from "@/lib/whatsapp";
import { REASON_CATEGORIES } from "@/lib/ai";
import { DEFAULT_POLICY } from "@/lib/policy";

export type ActionResult = { ok: boolean; error?: string; message?: string };

const csv = (v: FormDataEntryValue | null) =>
  String(v ?? "").split(",").map((s) => s.trim()).filter(Boolean);

// ---------------------------------------------------------------------------
// Store context
// ---------------------------------------------------------------------------

export async function switchStoreAction(storeId: string) {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const [owned] = await db.select({ id: stores.id }).from(stores).where(and(eq(stores.id, storeId), eq(stores.ownerId, user.id))).limit(1);
  if (!owned) return { ok: false, error: "Store not found." };
  (await cookies()).set(STORE_COOKIE, storeId, { path: "/", sameSite: "lax", httpOnly: true, maxAge: 60 * 60 * 24 * 365 });
  revalidatePath("/", "layout");
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Shopify
// ---------------------------------------------------------------------------

export async function connectShopifyAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const ctx = await requireTenant();
  if (ctx.isDemo) return { ok: false, error: "Connect Shopify from a live workspace." };
  const result = await beginInstall({
    storeId: ctx.store.id,
    userId: ctx.user.id,
    shopInput: String(formData.get("shop") ?? ""),
    clientId: String(formData.get("clientId") ?? "").trim(),
    clientSecret: String(formData.get("clientSecret") ?? "").trim(),
  }).catch(() => ({ error: "Could not start the Shopify connection. Try again." }));
  if ("error" in result) return { ok: false, error: result.error };
  redirect(result.url);
}

export async function syncShopifyAction(): Promise<ActionResult> {
  const ctx = await requireTenant();
  if (ctx.isDemo) return { ok: false, error: "Demo workspaces use sample data and cannot be synced with Shopify." };
  try {
    const r = await syncShopifyData(ctx.store.id, { maxPages: 10 });
    await logActivity({ storeId: ctx.store.id, actorType: "merchant", actorId: ctx.user.id, action: "shopify.synced", entityType: "shopify_connection", metadata: { ...r } });
    revalidatePath("/", "layout");
    return { ok: true, message: `Synced ${r.products} products and ${r.orders} orders.` };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export async function disconnectShopifyAction(): Promise<ActionResult> {
  const ctx = await requireTenant();
  await db
    .update(shopifyConnections)
    .set({ status: "revoked", accessTokenEncrypted: null, tokenRefresh: null, oauthApp: null, lastError: "Disconnected by merchant", updatedAt: new Date() })
    .where(eq(shopifyConnections.storeId, ctx.store.id));
  await logActivity({ storeId: ctx.store.id, actorType: "merchant", actorId: ctx.user.id, action: "shopify.disconnected", entityType: "shopify_connection" });
  revalidatePath("/", "layout");
  return { ok: true, message: "Shopify disconnected. Stored access token was removed." };
}

// ---------------------------------------------------------------------------
// WhatsApp
// ---------------------------------------------------------------------------

const waSchema = z.object({
  phoneNumberId: z.string().trim().regex(/^\d{6,25}$/, "Phone Number ID must be numeric"),
  businessAccountId: z.string().trim().regex(/^\d{6,25}$/, "WABA ID must be numeric"),
  accessToken: z.union([z.literal(""), z.string().min(20, "Paste your permanent access token").max(4096)]),
  appSecret: z.string().max(512),
  verifyToken: z.string().max(256),
});

export async function saveWhatsAppAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const ctx = await requireTenant();
  if (ctx.isDemo) return { ok: false, error: "Connect WhatsApp from a live workspace." };
  const parsed = waSchema.safeParse({
    phoneNumberId: formData.get("phoneNumberId"),
    businessAccountId: formData.get("businessAccountId"),
    accessToken: String(formData.get("accessToken") ?? "").trim(),
    appSecret: String(formData.get("appSecret") ?? "").trim(),
    verifyToken: String(formData.get("verifyToken") ?? "").trim(),
  });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  const { phoneNumberId, businessAccountId, accessToken, appSecret, verifyToken } = parsed.data;
  const [existing] = await db.select().from(whatsappConnections).where(eq(whatsappConnections.storeId, ctx.store.id)).limit(1);
  const accessTokenEncrypted = accessToken ? encryptSecret(accessToken) : existing?.accessTokenEncrypted;
  if (!accessTokenEncrypted) return { ok: false, error: "Paste your permanent access token." };

  const sharedWebhook = Boolean(config.whatsapp.appSecret && config.whatsapp.verifyToken);
  const sameAccount = existing?.phoneNumberId === phoneNumberId && existing.businessAccountId === businessAccountId;
  let webhookAuth = existing?.webhookAuth ?? null;
  if (appSecret || verifyToken || webhookAuth || !sharedWebhook) {
    const saved = sameAccount ? webhookAuth : null;
    const appSecretEncrypted = appSecret ? encryptSecret(appSecret) : saved?.appSecretEncrypted;
    const verifyTokenEncrypted = verifyToken ? encryptSecret(verifyToken) : saved?.verifyTokenEncrypted;
    if (!appSecretEncrypted || !verifyTokenEncrypted) {
      return { ok: false, error: "Enter your Meta App Secret and choose a webhook Verify Token." };
    }
    webhookAuth = { appSecretEncrypted, verifyTokenEncrypted };
  }

  let verified;
  try {
    verified = await verifyWhatsAppCredentials({ phoneNumberId, businessAccountId, accessToken: accessToken || decryptSecret(accessTokenEncrypted) });
  } catch {
    return { ok: false, error: "Meta could not verify the connection. Check the access token and confirm that the phone number belongs to this WhatsApp Business Account." };
  }
  const values = {
    phoneNumberId, businessAccountId, webhookAuth,
    accessTokenEncrypted,
    displayPhoneNumber: verified.displayPhoneNumber,
    status: "connected",
    lastVerifiedAt: new Date(),
    lastError: null,
  };
  try {
    await db.insert(whatsappConnections).values({ storeId: ctx.store.id, ...values })
      .onConflictDoUpdate({ target: whatsappConnections.storeId, set: { ...values, updatedAt: new Date() } });
  } catch {
    return { ok: false, error: "Could not save the WhatsApp connection. Check whether this phone number is linked to another workspace." };
  }
  await logActivity({ storeId: ctx.store.id, actorType: "merchant", actorId: ctx.user.id, action: "whatsapp.connected", entityType: "whatsapp_connection", entityId: parsed.data.phoneNumberId });
  revalidatePath("/", "layout");
  return { ok: true, message: `Connected${verified.verifiedName ? ` as ${verified.verifiedName}` : ""}.` };
}

export async function sendWhatsAppTestAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const ctx = await requireTenant();
  const phone = normalizePhone(String(formData.get("to") ?? ""));
  if (!phone) return { ok: false, error: "Enter the recipient number in international format, e.g. 919876543210." };
  const conn = await getWhatsAppConnection(ctx.store.id);
  if (!conn) return { ok: false, error: "Connect WhatsApp before sending a test message." };
  try {
    // hello_world is Meta's pre-approved sample template and works without a 24h window.
    const id = await sendWhatsAppTemplate(conn, phone, { name: "hello_world", language: "en_US" });
    return { ok: true, message: `Test template sent (message id ${id.slice(0, 16)}…).` };
  } catch (err) {
    await db.update(whatsappConnections).set({ lastError: (err as Error).message.slice(0, 500), updatedAt: new Date() }).where(eq(whatsappConnections.storeId, ctx.store.id));
    return { ok: false, error: (err as Error).message };
  }
}

export async function sendWhatsAppFreeTextTestAction(to: string, body: string): Promise<ActionResult> {
  const ctx = await requireTenant();
  const conn = await getWhatsAppConnection(ctx.store.id);
  if (!conn) return { ok: false, error: "WhatsApp is not connected." };
  try {
    await sendWhatsAppText(conn, to, body);
    return { ok: true, message: "Sent." };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

// ---------------------------------------------------------------------------
// Return policy
// ---------------------------------------------------------------------------

const policySchema = z.object({
  name: z.string().trim().min(2).max(100),
  returnWindowDays: z.coerce.number().int().min(0).max(365),
  notes: z.string().max(1000).optional(),
});

export async function savePolicyAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const ctx = await requireTenant();
  const parsed = policySchema.safeParse({
    name: formData.get("name"),
    returnWindowDays: formData.get("returnWindowDays"),
    notes: formData.get("notes") ?? undefined,
  });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  const values = {
    storeId: ctx.store.id,
    name: parsed.data.name,
    returnWindowDays: parsed.data.returnWindowDays,
    eligibleProductTypes: csv(formData.get("eligibleProductTypes")),
    nonReturnableProductTypes: csv(formData.get("nonReturnableProductTypes")),
    nonReturnableTags: csv(formData.get("nonReturnableTags")),
    finalSaleTags: csv(formData.get("finalSaleTags")),
    requiresUnused: formData.get("requiresUnused") === "on",
    requiresOriginalPackaging: formData.get("requiresOriginalPackaging") === "on",
    requiresPhotoEvidence: formData.get("requiresPhotoEvidence") === "on",
    photoRequiredReasons: csv(formData.get("photoRequiredReasons")).filter((r) => (REASON_CATEGORIES as readonly string[]).includes(r)),
    notes: parsed.data.notes ?? null,
    isActive: true,
    updatedAt: new Date(),
  };
  const [existing] = await db.select({ id: returnPolicies.id }).from(returnPolicies).where(and(eq(returnPolicies.storeId, ctx.store.id), eq(returnPolicies.isActive, true))).limit(1);
  if (existing) {
    await db.update(returnPolicies).set(values).where(eq(returnPolicies.id, existing.id));
  } else {
    await db.insert(returnPolicies).values(values);
  }
  await logActivity({ storeId: ctx.store.id, actorType: "merchant", actorId: ctx.user.id, action: "policy.saved", entityType: "return_policy", entityId: existing?.id ?? null, metadata: { window: values.returnWindowDays } });
  revalidatePath("/policies");
  return { ok: true, message: "Return policy saved. New requests use these rules immediately." };
}

// ---------------------------------------------------------------------------
// Return decisions
// ---------------------------------------------------------------------------

export async function decideReturnAction(input: {
  requestId: string;
  action: DecisionAction;
  note?: string;
  rejectionReason?: string;
  overrideConfirmed?: boolean;
}): Promise<ActionResult> {
  const ctx = await requireTenant();
  if (ctx.isDemo && input.action !== "request_info") {
    // Demo records are illustrative; decisions there must not be mistaken for real outcomes.
    return { ok: false, error: "Demo workspace: decisions are disabled. Switch to your live store." };
  }
  const result = await applyDecision({ ...input, storeId: ctx.store.id, actorUserId: ctx.user.id });
  if (!result.ok) return { ok: false, error: result.error };
  revalidatePath(`/returns/${input.requestId}`);
  revalidatePath("/returns");
  revalidatePath("/dashboard");
  return { ok: true, message: `Return updated to ${result.status.replace(/_/g, " ")}.` };
}

export async function exportReturnsAction(filters: ReturnFilters): Promise<{ ok: boolean; csv?: string; error?: string }> {
  const ctx = await requireTenant();
  const text = await exportReturnsCsv(ctx.store.id, filters);
  await logActivity({ storeId: ctx.store.id, actorType: "merchant", actorId: ctx.user.id, action: "returns.exported", entityType: "return_request" });
  return { ok: true, csv: text };
}

export async function markNotificationsReadAction(): Promise<ActionResult> {
  const ctx = await requireTenant();
  await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.storeId, ctx.store.id), isNull(notifications.readAt)));
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function saveNotificationSettingsAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const ctx = await requireTenant();
  const settings = {
    notifyNewReturn: formData.get("notifyNewReturn") === "on",
    notifyPendingApproval: formData.get("notifyPendingApproval") === "on",
    notifyEscalation: formData.get("notifyEscalation") === "on",
    customerWhatsAppUpdates: formData.get("customerWhatsAppUpdates") === "on",
  };
  await db.update(stores).set({ settings, updatedAt: new Date() }).where(eq(stores.id, ctx.store.id));
  return { ok: true, message: "Notification preferences saved." };
}

export async function updateProfileAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const ctx = await requireTenant();
  const fullName = String(formData.get("fullName") ?? "").trim();
  const storeName = String(formData.get("storeName") ?? "").trim();
  const currency = String(formData.get("currency") ?? "USD").trim().toUpperCase();
  if (fullName.length < 2 || storeName.length < 2) return { ok: false, error: "Name and store name are required." };
  if (!/^[A-Z]{3}$/.test(currency)) return { ok: false, error: "Currency must be a 3-letter ISO code." };
  await db.update(profiles).set({ fullName, updatedAt: new Date() }).where(eq(profiles.id, ctx.user.id));
  await db.update(stores).set({ name: storeName, currency, updatedAt: new Date() }).where(eq(stores.id, ctx.store.id));
  revalidatePath("/", "layout");
  return { ok: true, message: "Profile updated." };
}

export async function changePasswordAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const ctx = await requireTenant();
  const current = String(formData.get("currentPassword") ?? "");
  const next = String(formData.get("newPassword") ?? "");
  if (next.length < 8) return { ok: false, error: "New password must be at least 8 characters." };
  const [user] = await db.select().from(profiles).where(eq(profiles.id, ctx.user.id)).limit(1);
  if (!user || !(await verifyPassword(current, user.passwordHash))) return { ok: false, error: "Current password is incorrect." };
  await db.update(profiles).set({ passwordHash: await hashPassword(next), updatedAt: new Date() }).where(eq(profiles.id, ctx.user.id));
  return { ok: true, message: "Password updated." };
}

// ---------------------------------------------------------------------------
// Demo workspace (clearly labelled, separate store, never mixed with live data)
// ---------------------------------------------------------------------------

export async function openDemoWorkspaceAction(): Promise<void> {
  const user = await getSessionUser();
  if (!user) redirect("/login");

  let [demo] = await db.select().from(stores).where(and(eq(stores.ownerId, user.id), eq(stores.isDemo, true))).limit(1);
  if (!demo) {
    [demo] = await db
      .insert(stores)
      .values({ ownerId: user.id, name: "Sample Apparel Co. (DEMO)", isDemo: true, currency: "USD" })
      .returning();
    await seedDemoData(demo.id);
  }
  (await cookies()).set(STORE_COOKIE, demo.id, { path: "/", sameSite: "lax", httpOnly: true, maxAge: 60 * 60 * 24 * 365 });
  revalidatePath("/", "layout");
  redirect("/dashboard");
}

async function seedDemoData(storeId: string) {
  const day = 86400000;
  const now = Date.now();
  const prod = [
    { id: "p1", title: "Black Sneakers", type: "Footwear", tags: ["bestseller"], price: "89.00" },
    { id: "p2", title: "Linen Summer Shirt", type: "Apparel", tags: [], price: "39.00" },
    { id: "p3", title: "Vitamin C Serum", type: "Beauty", tags: ["final-sale"], price: "24.00" },
    { id: "p4", title: "Denim Jacket", type: "Apparel", tags: [], price: "120.00" },
  ];
  const insertedProducts = await db
    .insert(products)
    .values(prod.map((p) => ({
      storeId,
      shopifyProductId: `demo-${p.id}`,
      title: p.title,
      handle: p.title.toLowerCase().replace(/\s+/g, "-"),
      productType: p.type,
      tags: p.tags,
      status: "ACTIVE",
      variants: [{ id: `demo-${p.id}-v1`, title: "Default", sku: `SKU-${p.id.toUpperCase()}`, price: p.price }],
    })))
    .returning();
  void insertedProducts;

  const names = ["Aisha Khan", "Rahul Mehta", "Emma Clark", "Priya Nair", "Liam Brown", "Sara Ali", "Dev Patel", "Olivia Stone"];
  const reasons = ["wrong_size", "wrong_size", "damaged", "quality_issue", "no_longer_needed", "not_as_described", "wrong_size", "other"];
  for (let i = 0; i < 24; i++) {
    const p = prod[i % prod.length];
    const reason = reasons[i % reasons.length];
    const created = new Date(now - (i * 2.7) * day);
    const delivered = new Date(created.getTime() + 3 * day);
    const name = names[i % names.length];
    const phone = `9199${String(10000000 + i * 137).slice(0, 8)}`;
    const [cust] = await db.insert(customers).values({ storeId, shopifyCustomerId: `demo-c${i}`, firstName: name.split(" ")[0], lastName: name.split(" ")[1], email: `demo${i}@example.com`, phone, ordersCount: 1 }).returning();
    const lineItem = { id: `demo-li-${i}`, productId: `demo-${p.id}`, title: p.title, variantTitle: "Default", sku: `SKU-${p.id.toUpperCase()}`, quantity: 1, price: p.price, productType: p.type, tags: p.tags };
    const [order] = await db.insert(orders).values({
      storeId,
      shopifyOrderId: `demo-order-${1024 + i}`,
      name: `#${1024 + i}`,
      orderNumber: String(1024 + i),
      customerId: cust.id,
      customerName: name,
      email: `demo${i}@example.com`,
      phone,
      financialStatus: "PAID",
      fulfillmentStatus: "FULFILLED",
      fulfilledAt: new Date(created.getTime() + day),
      deliveredAt: delivered,
      orderCreatedAt: created,
      totalAmount: p.price,
      currency: "USD",
      lineItems: [lineItem],
      shopifyUpdatedAt: created,
    }).returning();

    if (i < 18) {
      const status = i % 4 === 0 ? "approved" : i % 4 === 1 ? "pending_approval" : i % 4 === 2 ? "rejected" : "under_review";
      const eligibility = i % 5 === 0 ? "ineligible" : i % 3 === 0 ? "manual_review" : "eligible";
      const [rr] = await db.insert(returnRequests).values({
        storeId,
        orderId: order.id,
        orderName: order.name,
        customerId: cust.id,
        customerName: name,
        customerPhone: phone,
        status,
        eligibility,
        reasonCategory: reason,
        reasonText: "Sample reason text for demo purposes.",
        aiSummary: `[DEMO] ${order.name}: ${p.title}. Reason: ${reason.replace(/_/g, " ")}.`,
        policyEvaluation: { decision: eligibility, checks: [{ rule: "return_window", result: eligibility === "ineligible" ? "fail" : "pass", message: eligibility === "ineligible" ? "Return window ended 2 day(s) ago (9 days elapsed)." : "Within the 7-day return window." }] },
        requestedAt: new Date(now - i * 2.7 * day),
        decisionNote: status === "rejected" ? "Demo rejection" : null,
        rejectionReason: status === "rejected" ? "Outside policy conditions (demo)" : null,
        decidedAt: status === "approved" || status === "rejected" ? new Date(now - i * day) : null,
      }).returning();
      await db.insert(returnItems).values({ storeId, returnRequestId: rr.id, lineItemId: lineItem.id, productTitle: p.title, variantTitle: "Default", sku: lineItem.sku, quantity: 1, reasonCategory: reason, reasonText: null });
      await db.insert(activityLogs).values({ storeId, actorType: "system", action: "demo.seeded", entityType: "return_request", entityId: rr.id, metadata: { demo: true } });
    }
  }
  await db.insert(returnPolicies).values({ storeId, ...DEFAULT_POLICY, name: "Standard 7-day policy (DEMO)", requiresPhotoEvidence: false, isActive: true, notes: "Sample policy" });
  await refreshAnalytics(storeId, new Date());
  await refreshAnalytics(storeId, new Date(now - 7 * day));
  await db.insert(notifications).values({ storeId, type: "demo", channel: "in_app", title: "Demo workspace ready", body: "This workspace contains sample data only.", idempotencyKey: `demo:${storeId}` });
}
