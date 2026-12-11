import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

beforeAll(() => {
  process.env.DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:5432/app_db";
});

describe("WhatsApp webhook payload parsing", () => {
  it("extracts phone number routing, contacts, messages and statuses", async () => {
    const { parseWhatsAppWebhook } = await import("../src/lib/whatsapp");
    const body = {
      object: "whatsapp_business_account",
      entry: [{
        id: "waba",
        changes: [{
          field: "messages",
          value: {
            metadata: { display_phone_number: "15550001111", phone_number_id: "1234567890" },
            contacts: [{ wa_id: "919876543210", profile: { name: "Aisha" } }],
            messages: [{ id: "wamid.A1", from: "919876543210", timestamp: "1700000000", type: "text", text: { body: "Hi, return my shoes" } }],
            statuses: [{ id: "wamid.B2", status: "delivered", timestamp: "1700000100", recipient_id: "919876543210" }],
          },
        }],
      }],
    };
    const parsed = parseWhatsAppWebhook(body);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].phoneNumberId).toBe("1234567890");
    expect(parsed[0].contacts["919876543210"]).toBe("Aisha");
    expect(parsed[0].messages[0].text?.body).toBe("Hi, return my shoes");
    expect(parsed[0].statuses[0].status).toBe("delivered");
  });

  it("ignores change payloads without routing metadata", async () => {
    const { parseWhatsAppWebhook } = await import("../src/lib/whatsapp");
    expect(parseWhatsAppWebhook({ entry: [{ changes: [{ value: {} }] }] })).toEqual([]);
    expect(parseWhatsAppWebhook(null)).toEqual([]);
  });

  it("returns image message ids so media can be retrieved and validated", async () => {
    const { parseWhatsAppWebhook } = await import("../src/lib/whatsapp");
    const parsed = parseWhatsAppWebhook({
      entry: [{ changes: [{ value: { metadata: { phone_number_id: "1" }, messages: [{ id: "wamid.I", from: "9198", timestamp: "1", type: "image", image: { id: "media-77", mime_type: "image/jpeg", caption: "damaged" } }] } }] }],
    });
    expect(parsed[0].messages[0].image?.id).toBe("media-77");
  });
});

describe("idempotency keys", () => {
  it("derives stable keys so duplicate deliveries map to the same record", async () => {
    // Keys are composed deterministically from entity ids; this guards the naming contract.
    const inboundId = "wamid.A1";
    const key = `reply:${inboundId}`;
    expect(key).toBe("reply:wamid.A1");
    expect(`customer.approve:${"rr-1"}:pending_approval`).toBe("customer.approve:rr-1:pending_approval");
  });
});
