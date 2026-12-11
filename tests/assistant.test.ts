import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

beforeAll(() => {
  process.env.DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:5432/app_db";
  delete process.env.GEMINI_API_KEY;
});

const turn = (overrides: Record<string, unknown> = {}) => ({
  language: "en",
  intent: "provide_reason",
  order_number: null,
  reason_category: "wrong_size",
  reason_text: "too small",
  needs_human: false,
  reply: "Thanks, I'll note that.",
  ...overrides,
});

describe("AI structured output validation", () => {
  it("accepts a well-formed model response", async () => {
    const { parseAssistantTurn } = await import("../src/lib/ai");
    const parsed = parseAssistantTurn(JSON.stringify(turn()));
    expect(parsed.reason_category).toBe("wrong_size");
  });

  it("strips markdown code fences before parsing", async () => {
    const { parseAssistantTurn } = await import("../src/lib/ai");
    const parsed = parseAssistantTurn("```json\n" + JSON.stringify(turn({ language: "hi" })) + "\n```");
    expect(parsed.language).toBe("hi");
  });

  it("rejects reason categories outside the allowed set", async () => {
    const { parseAssistantTurn } = await import("../src/lib/ai");
    expect(() => parseAssistantTurn(JSON.stringify(turn({ reason_category: "refund_now" })))).toThrow();
  });

  it("rejects non-JSON output", async () => {
    const { parseAssistantTurn } = await import("../src/lib/ai");
    expect(() => parseAssistantTurn("Sure! Here you go")).toThrow("not valid JSON");
  });

  it("rejects order numbers that are not digits", async () => {
    const { parseAssistantTurn } = await import("../src/lib/ai");
    expect(() => parseAssistantTurn(JSON.stringify(turn({ order_number: "ORD-1024" })))).toThrow();
  });
});

describe("reply guardrails", () => {
  it("blocks replies that mention a different order number", async () => {
    const { isSafeReply } = await import("../src/lib/ai");
    expect(isSafeReply("Your order #9999 is confirmed.", "#1024")).toBe(false);
    expect(isSafeReply("Your order #1024 is confirmed.", "#1024")).toBe(true);
  });

  it("blocks claims that a refund was issued or a return approved", async () => {
    const { isSafeReply } = await import("../src/lib/ai");
    expect(isSafeReply("Your refund has been issued.", null)).toBe(false);
    expect(isSafeReply("Great news, we have approved your return!", null)).toBe(false);
    expect(isSafeReply("Your request is with the store team.", null)).toBe(true);
  });

  it("blocks empty replies", async () => {
    const { isSafeReply } = await import("../src/lib/ai");
    expect(isSafeReply("   ", null)).toBe(false);
  });
});

describe("rule-based fallback (no AI key)", () => {
  const input = (inboundText: string, extra: Record<string, unknown> = {}) => ({
    storeName: "Test",
    expectedStep: "ask_reason" as const,
    stepHistory: [],
    verifiedOrder: null,
    history: [],
    inboundText,
    hasImage: false,
    ...extra,
  });

  it("classifies English size complaints", async () => {
    const { classifyWithRules } = await import("../src/lib/ai");
    const r = classifyWithRules(input("The size is too small"));
    expect(r.language).toBe("en");
    expect(r.reason_category).toBe("wrong_size");
  });

  it("classifies Hinglish damage reports", async () => {
    const { classifyWithRules } = await import("../src/lib/ai");
    const r = classifyWithRules(input("Mera product kharab aaya hai, damaged tha"));
    expect(r.language).toBe("hinglish");
    expect(r.reason_category).toBe("damaged");
  });

  it("detects Devanagari Hindi", async () => {
    const { classifyWithRules } = await import("../src/lib/ai");
    const r = classifyWithRules(input("मुझे साइज़ छोटा है"));
    expect(r.language).toBe("hi");
    expect(r.reason_category).toBe("wrong_size");
  });

  it("extracts an order number from the customer's own text", async () => {
    const { classifyWithRules } = await import("../src/lib/ai");
    const r = classifyWithRules(input("ORD1024 I want to return", { expectedStep: "ask_order" }));
    expect(r.order_number).toBe("1024");
    expect(r.intent).toBe("provide_order");
  });

  it("escalates when the customer asks for a human", async () => {
    const { classifyWithRules } = await import("../src/lib/ai");
    expect(classifyWithRules(input("I want to talk to a real person")).needs_human).toBe(true);
  });
});
