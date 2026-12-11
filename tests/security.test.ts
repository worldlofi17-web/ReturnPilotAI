import { beforeAll, describe, expect, it, vi } from "vitest";

// Server-only modules throw outside the React Server runtime; tests run in plain Node.
vi.mock("server-only", () => ({}));

beforeAll(() => {
  process.env.SESSION_SECRET = "test-session-secret-that-is-long-enough-123456";
  process.env.ENCRYPTION_KEY = "test-encryption-key-0123456789abcdef";
  process.env.DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:5432/app_db";
  process.env.SHOPIFY_CLIENT_SECRET = "shpss_test_secret";
  process.env.WHATSAPP_APP_SECRET = "wa_app_secret_test";
  process.env.WHATSAPP_VERIFY_TOKEN = "verify-me";
});

describe("authentication primitives", () => {
  it("hashes passwords with scrypt and verifies them", async () => {
    const { hashPassword, verifyPassword } = await import("../src/lib/crypto");
    const hash = await hashPassword("correct horse battery");
    expect(hash.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword("correct horse battery", hash)).toBe(true);
    expect(await verifyPassword("wrong password", hash)).toBe(false);
  });

  it("never produces the same hash twice for the same password (random salt)", async () => {
    const { hashPassword } = await import("../src/lib/crypto");
    expect(await hashPassword("same")).not.toBe(await hashPassword("same"));
  });

  it("rejects malformed stored hashes without throwing", async () => {
    const { verifyPassword } = await import("../src/lib/crypto");
    expect(await verifyPassword("x", "plaintext")).toBe(false);
  });
});

describe("secret handling", () => {
  it("round-trips encrypted access tokens with AES-256-GCM", async () => {
    const { encryptSecret, decryptSecret } = await import("../src/lib/crypto");
    const token = "shpat_super_secret_token_value";
    const enc = encryptSecret(token);
    expect(enc).not.toContain(token);
    expect(enc.startsWith("v1:")).toBe(true);
    expect(decryptSecret(enc)).toBe(token);
  });

  it("detects tampered ciphertext", async () => {
    const { encryptSecret, decryptSecret } = await import("../src/lib/crypto");
    const enc = encryptSecret("token");
    const parts = enc.split(":");
    parts[3] = Buffer.from("tampered").toString("base64");
    expect(() => decryptSecret(parts.join(":"))).toThrow();
  });
});

describe("Shopify OAuth and webhook verification", () => {
  it("verifies the callback HMAC over sorted query params", async () => {
    const { verifyShopifyQueryHmac } = await import("../src/lib/shopify/oauth");
    const { hmacSha256 } = await import("../src/lib/crypto");
    const params = new URLSearchParams({ code: "abc", shop: "demo-store.myshopify.com", state: "xyz", timestamp: "1700000000" });
    const message = "code=abc&shop=demo-store.myshopify.com&state=xyz&timestamp=1700000000";
    params.set("hmac", hmacSha256("shpss_test_secret", message));
    expect(verifyShopifyQueryHmac(params)).toBe(true);
    params.set("shop", "evil-store.myshopify.com");
    expect(verifyShopifyQueryHmac(params)).toBe(false);
  });

  it("rejects callbacks without an hmac parameter", async () => {
    const { verifyShopifyQueryHmac } = await import("../src/lib/shopify/oauth");
    expect(verifyShopifyQueryHmac(new URLSearchParams({ code: "a", shop: "x.myshopify.com" }))).toBe(false);
  });

  it("verifies X-Shopify-Hmac-Sha256 (base64) against the raw body", async () => {
    const { verifyShopifyWebhookSignature } = await import("../src/lib/shopify/webhooks");
    const { hmacSha256 } = await import("../src/lib/crypto");
    const body = JSON.stringify({ id: 1, admin_graphql_api_id: "gid://shopify/Order/1" });
    const header = hmacSha256("shpss_test_secret", body, "base64");
    expect(verifyShopifyWebhookSignature(body, header)).toBe(true);
    expect(verifyShopifyWebhookSignature(body + " ", header)).toBe(false);
    expect(verifyShopifyWebhookSignature(body, null)).toBe(false);
  });
});

describe("WhatsApp webhook verification", () => {
  it("validates the Meta X-Hub-Signature-256 header", async () => {
    const { verifyWhatsAppSignature } = await import("../src/lib/whatsapp");
    const { hmacSha256 } = await import("../src/lib/crypto");
    const body = '{"entry":[]}';
    expect(verifyWhatsAppSignature(body, `sha256=${hmacSha256("wa_app_secret_test", body)}`)).toBe(true);
    expect(verifyWhatsAppSignature(body, `sha256=${hmacSha256("wrong", body)}`)).toBe(false);
    expect(verifyWhatsAppSignature(body, "md5=abc")).toBe(false);
  });

  it("answers the subscribe challenge only with the correct verify token", async () => {
    const { verifyWhatsAppChallenge } = await import("../src/lib/whatsapp");
    const ok = new URLSearchParams({ "hub.mode": "subscribe", "hub.verify_token": "verify-me", "hub.challenge": "12345" });
    expect(verifyWhatsAppChallenge(ok)).toBe("12345");
    const bad = new URLSearchParams({ "hub.mode": "subscribe", "hub.verify_token": "nope", "hub.challenge": "12345" });
    expect(verifyWhatsAppChallenge(bad)).toBeNull();
  });
});

describe("signed evidence URLs", () => {
  it("accepts a fresh signature and rejects expired or forged ones", async () => {
    const { signEvidenceUrl, verifyEvidenceSignature } = await import("../src/lib/infra");
    const id = "9b2f5c0e-1a2b-4c3d-8e9f-0a1b2c3d4e5f";
    const url = new URL(`http://x${signEvidenceUrl(id)}`);
    const exp = url.searchParams.get("exp")!;
    const sig = url.searchParams.get("sig")!;
    expect(verifyEvidenceSignature(id, exp, sig)).toBe(true);
    expect(verifyEvidenceSignature(id, String(Math.floor(Date.now() / 1000) - 5), sig)).toBe(false);
    expect(verifyEvidenceSignature("00000000-0000-4000-8000-000000000000", exp, sig)).toBe(false);
  });

  it("enforces per-key rate limits", async () => {
    const { rateLimit } = await import("../src/lib/infra");
    const key = `test-${Math.random()}`;
    for (let i = 0; i < 3; i++) expect(rateLimit(key, 3, 60_000).ok).toBe(true);
    expect(rateLimit(key, 3, 60_000).ok).toBe(false);
  });
});

describe("input normalisation", () => {
  it("canonicalizes Indian checkout numbers using Shopify's address country", async () => {
    const { normalizeShopifyPhone } = await import("../src/lib/phone");
    expect(normalizeShopifyPhone("89578 76382", "IN")).toBe("918957876382");
    expect(normalizeShopifyPhone("08957876382", "IN")).toBe("918957876382");
    expect(normalizeShopifyPhone("+91 89578 76382", "IN")).toBe("918957876382");
    expect(normalizeShopifyPhone("89578 76382", "US")).toBe("8957876382");
    expect(normalizeShopifyPhone("+1 895 787 6382", "IN")).toBe("18957876382");
  });

  it("normalises phone numbers to digits and rejects invalid lengths", async () => {
    const { normalizePhone } = await import("../src/lib/phone");
    expect(normalizePhone("+91 98765-43210")).toBe("919876543210");
    expect(normalizePhone("12")).toBeNull();
    expect(normalizePhone(null)).toBeNull();
  });

  it("accepts only real myshopify domains", async () => {
    const { normalizeShopDomain } = await import("../src/lib/phone");
    expect(normalizeShopDomain("My-Store")).toBe("my-store.myshopify.com");
    expect(normalizeShopDomain("https://my-store.myshopify.com/admin")).toBe("my-store.myshopify.com");
    expect(normalizeShopDomain("evil.example.com")).toBeNull();
    expect(normalizeShopDomain("a b.myshopify.com")).toBeNull();
  });

  it("extracts order numbers from common formats", async () => {
    const { extractOrderNumber } = await import("../src/lib/phone");
    expect(extractOrderNumber("ORD1024")).toBe("1024");
    expect(extractOrderNumber("#1024")).toBe("1024");
    expect(extractOrderNumber("order 1024 please")).toBe("1024");
    expect(extractOrderNumber("hello")).toBeNull();
  });
});
