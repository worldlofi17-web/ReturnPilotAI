import "server-only";
import { and, eq, gt, isNull, lte } from "drizzle-orm";
import { db } from "@/db";
import { oauthStates, shopifyConnections, stores } from "@/db/schema";
import { decryptSecret, encryptSecret, hmacSha256, randomToken, safeEqual } from "@/lib/crypto";
import { config } from "@/lib/env";
import { logActivity } from "@/lib/infra";
import { normalizeShopDomain } from "@/lib/phone";
import { shopifyGraphQL, type ShopConnection } from "@/lib/shopify/client";
import { registerWebhooks } from "@/lib/shopify/webhooks";
import { exchangeShopifyToken, storeShopifyToken } from "@/lib/shopify/tokens";

const STATE_TTL_MS = 10 * 60 * 1000;

/** Step 1: create a single-use state bound to store + user + shop, return authorize URL. */
export async function beginInstall(params: { storeId: string; userId: string; shopInput: string; clientId: string; clientSecret: string }): Promise<{ url: string } | { error: string }> {
  const shop = normalizeShopDomain(params.shopInput);
  if (!shop) return { error: "Enter a valid Shopify domain, e.g. your-store.myshopify.com" };

  const useWorkspaceApp = Boolean(params.clientId || params.clientSecret);
  if (useWorkspaceApp && (!params.clientId || !params.clientSecret || params.clientId.length > 255 || params.clientSecret.length > 512)) {
    return { error: "Enter both a valid Shopify client ID and client secret." };
  }
  const clientId = useWorkspaceApp ? params.clientId : config.shopify.clientId;
  if (!clientId || (!useWorkspaceApp && !config.shopify.clientSecret)) {
    return { error: "Enter the client ID and client secret from your Shopify app." };
  }
  const oauthApp = useWorkspaceApp ? { clientId, secretEncrypted: encryptSecret(params.clientSecret) } : null;
  await db.delete(oauthStates).where(and(eq(oauthStates.storeId, params.storeId), lte(oauthStates.expiresAt, new Date())));
  const state = randomToken(24);
  await db.insert(oauthStates).values({
    state,
    storeId: params.storeId,
    userId: params.userId,
    shopDomain: shop,
    oauthApp,
    expiresAt: new Date(Date.now() + STATE_TTL_MS),
  });

  const url = new URL(`https://${shop}/admin/oauth/authorize`);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("scope", config.shopify.scopes);
  url.searchParams.set("redirect_uri", config.shopify.redirectUri);
  url.searchParams.set("state", state);
  return { url: url.toString() };
}

/** Verifies Shopify's HMAC over all query params except `hmac` and `signature`. */
export function verifyShopifyQueryHmac(searchParams: URLSearchParams, secret = config.shopify.clientSecret): boolean {
  const provided = searchParams.get("hmac");
  if (!provided || !secret) return false;
  const message = [...searchParams.entries()]
    .filter(([k]) => k !== "hmac" && k !== "signature")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v.replace(/&/g, "%26").replace(/%/g, "%25")}`)
    .join("&");
  return safeEqual(hmacSha256(secret, message), provided);
}

export type CallbackResult = { ok: true; shop: string; storeId: string } | { ok: false; error: string };

/**
 * Step 2: Shopify redirects back with code + state + hmac + shop.
 * Validates state (existence, expiry, single use, shop match), HMAC, shop domain,
 * exchanges the code, encrypts and stores the token, then fetches shop details
 * and registers webhooks.
 */
export async function completeInstall(searchParams: URLSearchParams, userId: string): Promise<CallbackResult> {
  const state = searchParams.get("state") ?? "";
  const code = searchParams.get("code") ?? "";
  const shopParam = searchParams.get("shop") ?? "";

  const shop = normalizeShopDomain(shopParam);
  if (!shop || !code || !state) return { ok: false, error: "Missing or invalid callback parameters." };
  const pending = and(eq(oauthStates.state, state), eq(oauthStates.userId, userId),
    eq(oauthStates.shopDomain, shop), gt(oauthStates.expiresAt, new Date()), isNull(oauthStates.consumedAt));
  const [attempt] = await db.select().from(oauthStates).where(pending).limit(1);
  if (!attempt) return { ok: false, error: "This Shopify connection request is invalid or expired. Start again from Shopify Settings." };

  const clientId = attempt.oauthApp?.clientId ?? config.shopify.clientId;
  const clientSecret = attempt.oauthApp ? decryptSecret(attempt.oauthApp.secretEncrypted) : config.shopify.clientSecret;
  if (!clientId || !clientSecret || !verifyShopifyQueryHmac(searchParams, clientSecret)) {
    return { ok: false, error: "Invalid Shopify signature." };
  }

  const [existing] = await db.select({ storeId: shopifyConnections.storeId })
    .from(shopifyConnections).where(eq(shopifyConnections.shopDomain, shop)).limit(1);
  if (existing && existing.storeId !== attempt.storeId) {
    return { ok: false, error: "This Shopify store is already linked to a different workspace." };
  }

  // Clear the pending credentials while atomically claiming the verified state.
  const [claimed] = await db.update(oauthStates).set({ consumedAt: new Date(), oauthApp: null })
    .where(and(pending, gt(oauthStates.expiresAt, new Date()))).returning({ state: oauthStates.state });
  if (!claimed) return { ok: false, error: "This connection request expired or was already used. Please try again." };

  const tokenJson = await exchangeShopifyToken(shop, clientId, clientSecret, { code, expiring: "1" });
  const token = storeShopifyToken(tokenJson);
  const stateRow = attempt;
  const conn: ShopConnection = { storeId: stateRow.storeId, shopDomain: shop, accessToken: tokenJson.access_token, expiresAt: token.tokenRefresh?.expiresAt, status: "connected" };

  // Fetch shop details to verify the token actually works.
  const shopData = await shopifyGraphQL<{ shop: { name: string; email: string | null; currencyCode: string } }>(
    conn,
    `query { shop { name email currencyCode } }`,
  );

  await db
    .insert(shopifyConnections)
    .values({
      storeId: stateRow.storeId,
      shopDomain: shop,
      ...token,
      oauthApp: attempt.oauthApp,
      webhooksRegisteredAt: null,
      scopes: tokenJson.scope ?? config.shopify.scopes,
      status: "connected",
      shopName: shopData.shop.name,
      shopEmail: shopData.shop.email,
      currencyCode: shopData.shop.currencyCode,
      connectedAt: new Date(),
      lastError: null,
    })
    .onConflictDoUpdate({
      target: shopifyConnections.storeId,
      set: {
        shopDomain: shop,
        ...token,
        oauthApp: attempt.oauthApp,
        webhooksRegisteredAt: null,
        scopes: tokenJson.scope ?? config.shopify.scopes,
        status: "connected",
        shopName: shopData.shop.name,
        shopEmail: shopData.shop.email,
        currencyCode: shopData.shop.currencyCode,
        connectedAt: new Date(),
        lastError: null,
        updatedAt: new Date(),
      },
    });

  await db.update(stores).set({ currency: shopData.shop.currencyCode, updatedAt: new Date() }).where(eq(stores.id, stateRow.storeId));

  const webhookResult = await registerWebhooks(conn).catch((err: Error) => ({ registered: [] as string[], failed: [err.message] }));
  if (webhookResult.registered.length > 0) {
    await db.update(shopifyConnections).set({ webhooksRegisteredAt: new Date() }).where(eq(shopifyConnections.storeId, stateRow.storeId));
  }

  await logActivity({
    storeId: stateRow.storeId,
    actorType: "merchant",
    actorId: stateRow.userId,
    action: "shopify.connected",
    entityType: "shopify_connection",
    entityId: shop,
    metadata: { shop, webhooksRegistered: webhookResult.registered.length, webhookErrors: webhookResult.failed },
  });

  return { ok: true, shop, storeId: stateRow.storeId };
}
