/** Normalize a phone number to digits only (E.164 without "+"). */
export function normalizePhone(input: string | null | undefined): string | null {
  if (!input) return null;
  const digits = input.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15 ? digits : null;
}

/** Canonicalize Indian national-format numbers when Shopify supplies the address country. */
export function normalizeShopifyPhone(input: string | null | undefined, countryCode?: string | null): string | null {
  const phone = normalizePhone(input);
  if (!phone || countryCode !== "IN" || input?.trim().startsWith("+")) return phone;
  if (/^[6-9]\d{9}$/.test(phone)) return "91" + phone;
  if (/^0[6-9]\d{9}$/.test(phone)) return "91" + phone.slice(1);
  return phone;
}

/** Extract the order number digits from "#1024", "ORD1024", "order 1024" etc. */
export function extractOrderNumber(input: string | null | undefined): string | null {
  if (!input) return null;
  const match = input.match(/#?\s*(?:ord[-\s]?)?(\d{3,10})\b/i);
  return match ? match[1] : null;
}

/** Shopify shop domains must look like "my-store.myshopify.com". */
export function normalizeShopDomain(input: string): string | null {
  let value = input.trim().toLowerCase();
  value = value.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!value.includes(".")) value = `${value}.myshopify.com`;
  return /^[a-z0-9][a-z0-9-]{0,98}[a-z0-9]\.myshopify\.com$/.test(value) ? value : null;
}

export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return "—";
  return `+${phone.slice(0, 2)} •••• ${phone.slice(-4)}`;
}
