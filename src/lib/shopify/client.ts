import "server-only";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { shopifyConnections } from "@/db/schema";
import { decryptSecret } from "@/lib/crypto";
import { config } from "@/lib/env";
import { exchangeShopifyToken, ShopifyTokenError, storeShopifyToken } from "@/lib/shopify/tokens";

/** Thrown when Shopify rejects the stored token (revoked / uninstalled / invalid). */
export class ShopifyAuthError extends Error {
  constructor(message = "Shopify access was revoked or the app was uninstalled. Reconnect your store.") {
    super(message);
    this.name = "ShopifyAuthError";
  }
}

export class ShopifyApiError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message);
    this.name = "ShopifyApiError";
  }
}

export type ShopConnection = {
  storeId: string;
  shopDomain: string;
  accessToken: string;
  expiresAt?: number;
  status: string;
};

/** Loads the connection for a store. Throws when the store is not connected – never fakes data. */
export async function getActiveShopifyConnection(storeId: string): Promise<ShopConnection> {
  const [row] = await db
    .select()
    .from(shopifyConnections)
    .where(eq(shopifyConnections.storeId, storeId))
    .limit(1);
  const connection = toActiveConnection(row);
  if (!tokenNeedsRefresh(connection.expiresAt)) return connection;

  // Shopify rotates refresh tokens. Lock the connection during rotation so
  // parallel requests and instances all use the latest refresh token.
  try {
    return await db.transaction(async (tx) => {
      const [current] = await tx.select().from(shopifyConnections)
        .where(eq(shopifyConnections.storeId, storeId)).for("update").limit(1);
      const active = toActiveConnection(current);
      if (!current.tokenRefresh || !tokenNeedsRefresh(active.expiresAt)) return active;
      const clientId = current.oauthApp?.clientId ?? config.shopify.clientId;
      const secret = current.oauthApp ? decryptSecret(current.oauthApp.secretEncrypted) : config.shopify.clientSecret;
      if (!clientId || !secret) throw new ShopifyAuthError("Shopify app credentials changed. Reconnect your store.");

      const issued = await exchangeShopifyToken(current.shopDomain, clientId, secret, {
        grant_type: "refresh_token",
        refresh_token: decryptSecret(current.tokenRefresh.refreshTokenEncrypted),
      });
      const token = storeShopifyToken(issued);
      if (!token.tokenRefresh) throw new ShopifyApiError("Shopify did not return a replacement refresh token.");
      await tx.update(shopifyConnections).set({ ...token, updatedAt: new Date() })
        .where(eq(shopifyConnections.id, current.id));
      return { ...active, accessToken: issued.access_token, expiresAt: token.tokenRefresh.expiresAt };
    });
  } catch (error) {
    if (error instanceof ShopifyTokenError && [400, 401, 403].includes(error.status)) {
      throw new ShopifyAuthError("Shopify could not refresh access. Disconnect and reconnect your store.");
    }
    throw error;
  }
}

function toActiveConnection(row: typeof shopifyConnections.$inferSelect | undefined): ShopConnection {
  if (!row?.accessTokenEncrypted) throw new ShopifyApiError("Shopify is not connected for this store.");
  if (row.status !== "connected") throw new ShopifyAuthError();
  return {
    storeId: row.storeId,
    shopDomain: row.shopDomain,
    accessToken: decryptSecret(row.accessTokenEncrypted),
    expiresAt: row.tokenRefresh?.expiresAt,
    status: row.status,
  };
}

function tokenNeedsRefresh(expiresAt?: number) {
  return expiresAt !== undefined && expiresAt <= Date.now() + 60_000;
}

export async function markConnectionStatus(storeId: string, status: "connected" | "revoked" | "error" | "uninstalled", error?: string) {
  await db
    .update(shopifyConnections)
    .set({ status, lastError: error ?? null, updatedAt: new Date() })
    .where(eq(shopifyConnections.storeId, storeId));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type GraphQLResponse<T> = {
  data?: T;
  errors?: Array<{ message: string; extensions?: { code?: string } }>;
  extensions?: { cost?: { throttleStatus?: { currentlyAvailable: number; restoreRate: number } } };
};

/**
 * Executes an Admin GraphQL request with:
 * - automatic retries on HTTP 429 / throttled responses (honours Retry-After),
 * - cost-based throttling (waits when the bucket is nearly empty),
 * - classification of auth failures so the connection can be marked revoked.
 */
export async function shopifyGraphQL<T>(
  conn: ShopConnection,
  query: string,
  variables: Record<string, unknown> = {},
  attempt = 1,
): Promise<T> {
  if (tokenNeedsRefresh(conn.expiresAt)) {
    const refreshed = await getActiveShopifyConnection(conn.storeId);
    if (refreshed.shopDomain !== conn.shopDomain) throw new ShopifyAuthError();
    Object.assign(conn, refreshed);
  }
  const url = `https://${conn.shopDomain}/admin/api/${config.shopify.apiVersion}/graphql.json`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Access-Token": conn.accessToken,
        Accept: "application/json",
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    if (attempt < 4) {
      await sleep(500 * 2 ** attempt);
      return shopifyGraphQL<T>(conn, query, variables, attempt + 1);
    }
    throw new ShopifyApiError(`Network error contacting Shopify: ${(err as Error).message}`);
  }

  if (res.status === 401 || res.status === 403) {
    await markConnectionStatus(conn.storeId, "revoked", `HTTP ${res.status} from Shopify`);
    throw new ShopifyAuthError();
  }
  if (res.status === 429 || res.status >= 500) {
    if (attempt >= 4) throw new ShopifyApiError(`Shopify unavailable (HTTP ${res.status})`, res.status);
    const retryAfter = Number(res.headers.get("Retry-After") ?? 0);
    await sleep(Math.max(retryAfter * 1000, 1000 * 2 ** attempt));
    return shopifyGraphQL<T>(conn, query, variables, attempt + 1);
  }
  if (!res.ok) throw new ShopifyApiError(`Shopify request failed (HTTP ${res.status})`, res.status);

  const body = (await res.json()) as GraphQLResponse<T>;
  const throttled = body.errors?.some((e) => e.extensions?.code === "THROTTLED");
  if (throttled && attempt < 6) {
    await sleep(1000 * attempt * 2);
    return shopifyGraphQL<T>(conn, query, variables, attempt + 1);
  }
  if (body.errors?.length) {
    const denied = body.errors.some((e) => /access denied|unauthorized/i.test(e.message));
    if (denied) throw new ShopifyApiError(`Missing Shopify permission: ${body.errors[0].message}`);
    throw new ShopifyApiError(body.errors.map((e) => e.message).join("; "));
  }

  // Proactive throttling: when the leaky bucket is almost empty, wait for it to restore.
  const status = body.extensions?.cost?.throttleStatus;
  if (status && status.currentlyAvailable < 200 && status.restoreRate > 0) {
    const waitMs = Math.min(((200 - status.currentlyAvailable) / status.restoreRate) * 1000, 10_000);
    await sleep(waitMs);
  }
  if (!body.data) throw new ShopifyApiError("Empty response from Shopify");
  return body.data;
}

export async function getConnectionIfExists(storeId: string) {
  const [row] = await db
    .select({ id: shopifyConnections.id, shopDomain: shopifyConnections.shopDomain, status: shopifyConnections.status })
    .from(shopifyConnections)
    .where(and(eq(shopifyConnections.storeId, storeId)))
    .limit(1);
  return row ?? null;
}
