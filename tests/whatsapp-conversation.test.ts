import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const session = { id: "conversation", context: {}, status: "open", lastInboundAt: null, customerName: "Customer" };
  const order = {
    id: "shop-order", orderNumber: "1024", name: "#1024", email: "buyer@example.com",
    phone: "919876543210",
    lineItems: [
      { id: "shirt", title: "Shirt", quantity: 1 },
      { id: "shoes", title: "Shoes", quantity: 2, productId: "shoes-product" },
    ],
  };
  return {
    session,
    order,
    recent: vi.fn(),
    inserts: vi.fn(),
    send: vi.fn(),
    notify: vi.fn(),
    submit: vi.fn(),
  };
});

vi.mock("server-only", () => ({}));
vi.mock("@/db", () => ({
  db: {
    insert: () => ({
      values: (values: unknown) => {
        mocks.inserts(values);
        return {
          returning: async () => [{ id: "inbound" }],
          onConflictDoNothing: () => ({ returning: async () => [{ id: "claimed-message" }] }),
        };
      },
    }),
    update: () => ({
      set: (values: { context?: object; lastInboundAt?: Date }) => ({
        where: async () => {
          if (values.context || values.lastInboundAt) Object.assign(mocks.session, values);
        },
      }),
    }),
    select: (fields?: Record<string, unknown>) => ({
      from: () => ({
        where: () => ({
          limit: async () => [mocks.order],
          orderBy: () => ({ limit: mocks.recent }),
          then: (resolve: (rows: unknown[]) => unknown) => resolve(fields?.imageUrl
            ? [{ id: "shoes-product", imageUrl: "https://cdn.shopify.com/shoes.jpg" }]
            : []),
        }),
      }),
    }),
  },
}));
vi.mock("@/lib/messaging", () => ({
  getOrCreateConversation: async () => mocks.session,
  notifyMerchant: mocks.notify,
  sendCustomerMessage: mocks.send,
}));
vi.mock("@/lib/returns", () => ({
  getActivePolicy: async () => ({ input: { requiresPhotoEvidence: false, photoRequiredReasons: [] } }),
  submitReturnRequest: mocks.submit,
}));
vi.mock("@/lib/shopify/client", () => ({}));
vi.mock("@/lib/shopify/sync", () => ({}));
vi.mock("@/lib/whatsapp", () => ({}));
vi.mock("@/lib/infra", () => ({}));

import { handleInboundMessage } from "@/lib/conversation";

let messageNumber = 0;
function inbound(body: string, from = mocks.order.phone, timestamp = String(Math.floor(Date.now() / 1000))) {
  return handleInboundMessage({
    storeId: "store",
    storeName: "Example Store",
    conn: { storeId: "store", phoneNumberId: "phone", businessAccountId: "account", accessToken: "" },
    msg: { id: String(++messageNumber), from, timestamp, type: "text", text: { body } },
    contactName: null,
  });
}

const reply = () => mocks.send.mock.lastCall?.[0].text as string;

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(mocks.session, { context: {}, status: "open", lastInboundAt: null });
  mocks.recent.mockResolvedValue([]);
  mocks.submit.mockResolvedValue({ id: "ret", displayNumber: 18, eligibility: "eligible" });
});

describe("WhatsApp return intake", () => {
  it("ignores expired and out-of-order greetings without sending a reply", async () => {
    const now = Math.floor(Date.now() / 1000);
    expect(await inbound("Hi", mocks.order.phone, String(now - 420))).toBe("ignored");
    await inbound("Hi", mocks.order.phone, String(now));
    await inbound("1", mocks.order.phone, String(now));
    expect(await inbound("Hi", mocks.order.phone, String(now - 10))).toBe("ignored");
    expect(mocks.send).toHaveBeenCalledTimes(2);
  });

  it("shows the welcome menu after a greeting in an older support chat", async () => {
    Object.assign(mocks.session, { context: { step: "handoff" }, status: "escalated" });
    await inbound("Hi");
    expect(reply()).toContain("1. Return an item");
  });

  it("verifies the checkout details, collects one line item and waits for explicit confirmation", async () => {
    await inbound("hii");
    expect(reply()).toContain("1. Return an item");
    await inbound("1");
    await inbound("#1024");
    expect(reply()).toContain("email used at checkout");
    expect(reply()).not.toContain("Shoes");
    await inbound(" BUYER@example.com ");
    expect(mocks.send.mock.calls.some(([message]) => message.text.includes("2. Shoes (qty 2)"))).toBe(true);
    expect(mocks.send.mock.lastCall?.[0]).toMatchObject({
      imageUrl: "https://cdn.shopify.com/shoes.jpg",
      text: "2. Shoes",
    });
    expect(JSON.stringify(mocks.inserts.mock.calls)).not.toMatch(/buyer@example\.com/i);
    await inbound("2");
    await inbound("1");
    expect(reply()).toContain("Reply CONFIRM");
    await inbound("1");
    expect(mocks.submit).not.toHaveBeenCalled();
    await inbound("CONFIRM");
    expect(mocks.submit.mock.lastCall?.[0].order.lineItems).toEqual([mocks.order.lineItems[1]]);
    expect(reply()).toContain("RET-18");
  });

  it("shows a photo and tappable order choice, and still requires checkout verification", async () => {
    mocks.recent.mockResolvedValue([mocks.order]);
    await inbound("Hi");
    await inbound("1");
    expect(mocks.send.mock.lastCall?.[0]).toMatchObject({
      text: "1. Order #1024\nShirt | Qty 1\nShoes | Qty 2",
      imageUrl: "https://cdn.shopify.com/shoes.jpg",
      replyButton: { id: "choose-order:1024", title: "Choose order" },
    });
    const tap = (id: string) => handleInboundMessage({
      storeId: "store",
      storeName: "Example Store",
      conn: { storeId: "store", phoneNumberId: "phone", businessAccountId: "account", accessToken: "" },
      msg: {
        id: String(++messageNumber),
        from: mocks.order.phone,
        timestamp: String(Math.floor(Date.now() / 1000)),
        type: "interactive",
        interactive: { button_reply: { id, title: "Choose order" } },
      },
      contactName: null,
    });
    await tap("choose-order:9000");
    expect(reply()).not.toContain("email used at checkout");
    await tap("choose-order:1024");
    expect(reply()).toContain("email used at checkout");
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it("does not disclose order details or route a cancellation for a different sender", async () => {
    const otherPhone = "449876543210";
    for (const body of ["hi", "2", "#1024", mocks.order.email]) await inbound(body, otherPhone);
    expect(reply()).toContain("couldn't verify");
    expect(reply()).not.toContain("Shoes");
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it("routes a verified cancellation to the merchant", async () => {
    for (const body of ["hi", "2", "#1024", mocks.order.email]) await inbound(body);
    expect(mocks.notify.mock.lastCall?.[0].title).toContain("Cancellation requested for verified order #1024");
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it("keeps the selected order on mismatch and hands off after the second attempt", async () => {
    for (const body of ["hi", "1", "#1024", "other@example.com"]) await inbound(body);
    expect(reply()).toContain("try it once more");
    await inbound("other@example.com");
    expect(mocks.notify.mock.lastCall?.[0].title).toBe("Order verification needs support");
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it("requires a match for the checkout email even when the sender phone matches", async () => {
    for (const body of ["hi", "1", "#1024", "other@example.com"]) await inbound(body);
    expect(reply()).toContain("couldn't verify");
    expect(reply()).not.toContain("Shoes");
    expect(mocks.submit).not.toHaveBeenCalled();
  });
});

