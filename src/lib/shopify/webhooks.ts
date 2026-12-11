import "server-only";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { products, shopifyConnections, webhookEvents } from "@/db/schema";
import { decryptSecret, hmacSha256, safeEqual } from "@/lib/crypto";
import { appUrl, config } from "@/lib/env";
import { logActivity } from "@/lib/infra";
import { getActiveShopifyConnection, shopifyGraphQL, type ShopConnection } from "@/lib/shopify/client";
import { fetchOrderById, fetchProductById, upsertOrder, upsertProduct } from "@/lib/shopify/sync";

/** Topics ReturnPilot subscribes to. APP_UNINSTALLED is usually declared in app config; failures are reported, not fatal. */
export const WEBHOOK_TOPICS = [
  "ORDERS_CREATE",
  "ORDERS_UPDATED",
  "ORDERS_FULFILLED",
  "ORDERS_CANCELLED",
  "PRODUCTS_CREATE",
  "PRODUCTS_UPDATE",
  "PRODUCTS_DELETE",
  "APP_UNINSTALLED",
] as const;

/** Verifies X-Shopify-Hmac-Sha256 (base64 HMAC of the raw body) in constant time. */
export function verifyShopifyWebhookSignature(rawBody: string, hmacHeader: string | null, secret = config.shopify.clientSecret): boolean {
  return Boolean(hmacHeader && secret && safeEqual(hmacSha256(secret, rawBody, "base64"), hmacHeader));
}

export async function registerWebhooks(conn: ShopConnection): Promise<{ registered: string[]; failed: string[] }> {
  const callbackUrl = `${appUrl()}/api/webhooks/shopify`;
  const mutation = `
    mutation Sub($topic: WebhookSubscriptionTopic!, $sub: WebhookSubscriptionInput!) {
      webhookSubscriptionCreate(topic: $topic, webhookSubscription: $sub) {
        webhookSubscription { id }
        userErrors { field message }
      }
    }`;
  const registered: string[] = [];
  const failed: string[] = [];
  for (const topic of WEBHOOK_TOPICS) {
    try {
      const data = await shopifyGraphQL<{
        webhookSubscriptionCreate: { webhookSubscription: { id: string } | null; userErrors: Array<{ message: string }> };
      }>(conn, mutation, { topic, sub: { uri: callbackUrl, format: "JSON" } });
      const errors = data.webhookSubscriptionCreate.userErrors;
      if (errors.length && !errors.some((e) => /already|taken|exists/i.test(e.message))) {
        failed.push(`${topic}: ${errors[0].message}`);
      } else {
        registered.push(topic);
      }
    } catch (err) {
      failed.push(`${topic}: ${(err as Error).message}`);
    }
  }
  return { registered, failed };
}

export type WebhookOutcome = "processed" | "duplicate" | "ignored" | "unknown_shop" | "invalid_signature" | "invalid_json" | "failed";

/**
 * Processes a verified Shopify webhook idempotently.
 * The unique (source, external_id) constraint on webhook_events guarantees a
 * redelivered webhook is never processed twice, even under concurrency.
 */
export async function handleShopifyWebhook(params: {
  webhookId: string;
  topic: string;
  shopDomain: string;
  rawBody: string;
  signature: string | null;
}): Promise<WebhookOutcome> {
  const [connection] = await db
    .select()
    .from(shopifyConnections)
    .where(eq(shopifyConnections.shopDomain, params.shopDomain.toLowerCase()))
    .limit(1);
  if (!connection) return "unknown_shop";
  const secret = connection.oauthApp ? decryptSecret(connection.oauthApp.secretEncrypted) : config.shopify.clientSecret;
  if (!verifyShopifyWebhookSignature(params.rawBody, params.signature, secret)) return "invalid_signature";

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(params.rawBody);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return "invalid_json";
  } catch {
    return "invalid_json";
  }

  const inserted = await db
    .insert(webhookEvents)
    .values({ source: "shopify", externalId: params.webhookId, topic: params.topic, storeId: connection.storeId })
    .onConflictDoNothing()
    .returning({ id: webhookEvents.id });
  if (inserted.length === 0) return "duplicate";
  const eventId = inserted[0].id;

  try {
    const storeId = connection.storeId;
    const topic = params.topic.toLowerCase();

    if (topic === "app/uninstalled") {
      await db
        .update(shopifyConnections)
        .set({ status: "uninstalled", accessTokenEncrypted: null, tokenRefresh: null, lastError: "App uninstalled from Shopify", updatedAt: new Date() })
        .where(eq(shopifyConnections.storeId, storeId));
      await logActivity({ storeId, actorType: "shopify", action: "shopify.uninstalled", entityType: "shopify_connection", entityId: connection.shopDomain });
      await markProcessed(eventId, "processed");
      return "processed";
    }

    if (connection.status !== "connected") {
      await markProcessed(eventId, "ignored", "Connection not active");
      return "ignored";
    }

    // Webhook processing re-fetches the canonical object through the Admin API
    // so that payload versions and field availability are always consistent.
    if (!connection.accessTokenEncrypted) {
      await markProcessed(eventId, "ignored", "No access token");
      return "ignored";
    }
    const conn = await getActiveShopifyConnection(storeId);
    if (conn.shopDomain !== connection.shopDomain) {
      await markProcessed(eventId, "ignored", "Shopify connection changed");
      return "ignored";
    }

    const gid = typeof payload.admin_graphql_api_id === "string" ? payload.admin_graphql_api_id : null;

    if (topic.startsWith("orders/")) {
      if (gid) {
        const order = await fetchOrderById(conn, gid);
        if (order) await upsertOrder(storeId, order);
      }
    } else if (topic === "products/delete") {
      const id = gid ?? (payload.id ? `gid://shopify/Product/${payload.id}` : null);
      if (id) {
        await db.delete(products).where(and(eq(products.storeId, storeId), eq(products.shopifyProductId, id)));
      }
    } else if (topic.startsWith("products/")) {
      if (gid) {
        const product = await fetchProductById(conn, gid);
        if (product) await upsertProduct(storeId, product);
      }
    } else {
      await markProcessed(eventId, "ignored", `Unhandled topic ${params.topic}`);
      return "ignored";
    }

    await markProcessed(eventId, "processed");
    return "processed";
  } catch (err) {
    // Remove the dedupe marker so Shopify's automatic redelivery can be retried.
    await db.delete(webhookEvents).where(eq(webhookEvents.id, eventId));
    console.error("[shopify:webhook] processing failed", params.topic, (err as Error).message);
    return "failed";
  }
}

async function markProcessed(id: string, status: "processed" | "failed" | "ignored", error?: string) {
  await db
    .update(webhookEvents)
    .set({ status: status === "ignored" ? "processed" : status, error: error ?? null, processedAt: new Date() })
    .where(eq(webhookEvents.id, id));
}
