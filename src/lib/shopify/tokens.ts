import "server-only";
import { encryptSecret } from "@/lib/crypto";

type ShopifyToken = {
  access_token: string;
  scope?: string;
  expires_in?: number;
  refresh_token?: string;
};

export class ShopifyTokenError extends Error {
  constructor(public readonly status: number) {
    super("Shopify rejected the token request.");
  }
}

export async function exchangeShopifyToken(shop: string, clientId: string, clientSecret: string, grant: Record<string, string>): Promise<ShopifyToken> {
  const url = new URL("/admin/oauth/access_token", "https://" + shop);
  const res = await fetch(url, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...grant }),
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new ShopifyTokenError(res.status);
  const token = (await res.json()) as ShopifyToken;
  if (!token.access_token || (token.expires_in && !token.refresh_token)) throw new Error("Shopify returned an incomplete token.");
  return token;
}

export function storeShopifyToken(token: ShopifyToken) {
  return {
    accessTokenEncrypted: encryptSecret(token.access_token),
    tokenRefresh: token.refresh_token && token.expires_in ? {
      refreshTokenEncrypted: encryptSecret(token.refresh_token),
      expiresAt: Date.now() + token.expires_in * 1000,
    } : null,
  };
}
