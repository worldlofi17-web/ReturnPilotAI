/**
 * Server-side environment access. Secrets are read lazily so that the build
 * does not fail when optional integrations are not configured.
 */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value || value.trim() === "") {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export function optionalEnv(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim() !== "" ? value.trim() : undefined;
}

export function appUrl(): string {
  const productionHost = optionalEnv("VERCEL_PROJECT_PRODUCTION_URL");
  const base = optionalEnv("APP_URL") ?? (productionHost ? "https://" + productionHost : "http://localhost:3000");
  return base.replace(/\/$/, "");
}

export const config = {
  shopify: {
    get clientId() { return optionalEnv("SHOPIFY_CLIENT_ID"); },
    get clientSecret() { return optionalEnv("SHOPIFY_CLIENT_SECRET"); },
    get scopes() { return optionalEnv("SHOPIFY_SCOPES") ?? "read_products,read_orders,read_customers"; },
    get apiVersion() { return optionalEnv("SHOPIFY_API_VERSION") ?? "2025-10"; },
    get redirectUri() { return optionalEnv("SHOPIFY_REDIRECT_URI") ?? `${appUrl()}/api/shopify/callback`; },
  },
  whatsapp: {
    get verifyToken() { return optionalEnv("WHATSAPP_VERIFY_TOKEN"); },
    get appSecret() { return optionalEnv("WHATSAPP_APP_SECRET"); },
    get apiVersion() { return optionalEnv("WHATSAPP_API_VERSION") ?? "v21.0"; },
    get templateLanguage() { return optionalEnv("WHATSAPP_TEMPLATE_LANGUAGE") ?? "en"; },
  },
  gemini: {
    get apiKey() { return optionalEnv("GEMINI_API_KEY"); },
    get model() { return optionalEnv("GEMINI_MODEL") ?? "gemini-2.5-flash"; },
  },
  email: {
    get resendApiKey() { return optionalEnv("RESEND_API_KEY"); },
    get from() { return optionalEnv("EMAIL_FROM") ?? "ReturnPilot AI <no-reply@example.com>"; },
  },
};
