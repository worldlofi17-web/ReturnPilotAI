import { describe, expect, it } from "vitest";
import { decide, evaluateReturn, DEFAULT_POLICY, type OrderFacts, type PolicyInput } from "../src/lib/policy";

const DAY = 24 * 60 * 60 * 1000;
const now = new Date("2026-03-15T12:00:00Z");

const baseOrder = (overrides: Partial<OrderFacts> = {}): OrderFacts => ({
  orderName: "#1024",
  orderCreatedAt: new Date(now.getTime() - 10 * DAY),
  deliveredAt: new Date(now.getTime() - 3 * DAY),
  fulfilledAt: new Date(now.getTime() - 5 * DAY),
  cancelledAt: null,
  lineItems: [{ title: "Black Sneakers", productType: "Footwear", tags: [], quantity: 1 }],
  ...overrides,
});

const policy = (overrides: Partial<PolicyInput> = {}): PolicyInput => ({ ...DEFAULT_POLICY, ...overrides });

describe("policy engine – return window", () => {
  it("is eligible inside the window measured from delivery", () => {
    const r = evaluateReturn(policy({ returnWindowDays: 7 }), baseOrder(), { reasonCategory: "wrong_size", hasPhotoEvidence: true, now });
    expect(r.checks.find((c) => c.rule === "return_window")?.result).toBe("pass");
    expect(r.decision).toBe("eligible");
  });

  it("is ineligible once the window has elapsed and states the exact days", () => {
    const order = baseOrder({ deliveredAt: new Date(now.getTime() - 12 * DAY) });
    const r = evaluateReturn(policy({ returnWindowDays: 7 }), order, { reasonCategory: "wrong_size", hasPhotoEvidence: true, now });
    const check = r.checks.find((c) => c.rule === "return_window");
    expect(check?.result).toBe("fail");
    expect(check?.message).toContain("ended 5 day(s) ago");
    expect(r.decision).toBe("ineligible");
  });

  it("falls back to fulfilment date when delivery is unknown", () => {
    const order = baseOrder({ deliveredAt: null, fulfilledAt: new Date(now.getTime() - 2 * DAY) });
    const r = evaluateReturn(policy(), order, { reasonCategory: "wrong_size", hasPhotoEvidence: true, now });
    expect(r.checks.find((c) => c.rule === "return_window")?.message).toContain("fulfilment");
  });

  it("requires review when no delivery or fulfilment date exists", () => {
    const order = baseOrder({ deliveredAt: null, fulfilledAt: null });
    const r = evaluateReturn(policy(), order, { reasonCategory: "wrong_size", hasPhotoEvidence: true, now });
    expect(r.decision).toBe("manual_review");
  });
});

describe("policy engine – product rules", () => {
  it("blocks final-sale items", () => {
    const order = baseOrder({ lineItems: [{ title: "Serum", productType: "Beauty", tags: ["final-sale"], quantity: 1 }] });
    const r = evaluateReturn(policy({ finalSaleTags: ["final-sale"] }), order, { reasonCategory: "wrong_size", hasPhotoEvidence: true, now });
    expect(r.checks.some((c) => c.rule === "final_sale" && c.result === "fail")).toBe(true);
    expect(r.decision).toBe("ineligible");
  });

  it("blocks non-returnable categories", () => {
    const r = evaluateReturn(policy({ nonReturnableProductTypes: ["Footwear"] }), baseOrder(), { reasonCategory: "wrong_size", hasPhotoEvidence: true, now });
    expect(r.decision).toBe("ineligible");
    expect(r.checks.find((c) => c.rule === "non_returnable_category")?.message).toContain("Footwear");
  });

  it("only allows listed categories when an eligible list is set", () => {
    const r = evaluateReturn(policy({ eligibleProductTypes: ["Apparel"] }), baseOrder(), { reasonCategory: "wrong_size", hasPhotoEvidence: true, now });
    expect(r.checks.some((c) => c.rule === "eligible_category" && c.result === "fail")).toBe(true);
  });

  it("is case-insensitive for category and tag matching", () => {
    const order = baseOrder({ lineItems: [{ title: "Shirt", productType: "APPAREL", tags: ["FINAL-SALE"], quantity: 1 }] });
    const r = evaluateReturn(policy({ eligibleProductTypes: ["apparel"], finalSaleTags: ["final-sale"] }), order, { reasonCategory: "wrong_size", hasPhotoEvidence: true, now });
    expect(r.checks.some((c) => c.rule === "eligible_category" && c.result === "pass") || !r.checks.some((c) => c.rule === "eligible_category")).toBe(true);
    expect(r.decision).toBe("ineligible");
  });
});

describe("policy engine – evidence and condition checks", () => {
  it("routes damaged returns without photos to manual review", () => {
    const r = evaluateReturn(policy({ photoRequiredReasons: ["damaged"] }), baseOrder(), { reasonCategory: "damaged", hasPhotoEvidence: false, now });
    expect(r.checks.find((c) => c.rule === "photo_evidence")?.result).toBe("review");
    expect(r.decision).toBe("manual_review");
  });

  it("passes photo requirement when evidence exists", () => {
    const r = evaluateReturn(policy({ photoRequiredReasons: ["damaged"] }), baseOrder(), { reasonCategory: "damaged", hasPhotoEvidence: true, now });
    expect(r.checks.find((c) => c.rule === "photo_evidence")?.result).toBe("pass");
    expect(r.decision).toBe("eligible");
  });

  it("requires unused confirmation for no-longer-needed returns", () => {
    const r = evaluateReturn(policy({ requiresUnused: true, requiresOriginalPackaging: false }), baseOrder(), { reasonCategory: "no_longer_needed", hasPhotoEvidence: false, now });
    expect(r.decision).toBe("manual_review");
    const confirmed = evaluateReturn(policy({ requiresUnused: true, requiresOriginalPackaging: false }), baseOrder(), {
      reasonCategory: "no_longer_needed", hasPhotoEvidence: false, customerConfirmedUnused: true, now,
    });
    expect(confirmed.checks.find((c) => c.rule === "condition_unused")?.result).toBe("pass");
  });

  it("treats cancelled orders as ineligible", () => {
    const r = evaluateReturn(policy(), baseOrder({ cancelledAt: now }), { reasonCategory: "wrong_size", hasPhotoEvidence: true, now });
    expect(r.decision).toBe("ineligible");
  });
});

describe("decide()", () => {
  it("fail beats review, review beats pass", () => {
    expect(decide([{ rule: "a", result: "review", message: "" }, { rule: "b", result: "fail", message: "" }])).toBe("ineligible");
    expect(decide([{ rule: "a", result: "review", message: "" }, { rule: "b", result: "pass", message: "" }])).toBe("manual_review");
    expect(decide([{ rule: "a", result: "pass", message: "" }])).toBe("eligible");
  });
});
