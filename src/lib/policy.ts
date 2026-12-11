/**
 * Deterministic return policy engine. Pure functions only – no AI involvement.
 * Every outcome carries the exact policy checks that produced it so merchants
 * and customers can see the reason behind each decision.
 */

export type PolicyInput = {
  returnWindowDays: number;
  eligibleProductTypes: string[];
  nonReturnableProductTypes: string[];
  nonReturnableTags: string[];
  finalSaleTags: string[];
  requiresUnused: boolean;
  requiresOriginalPackaging: boolean;
  requiresPhotoEvidence: boolean;
  photoRequiredReasons: string[];
};

export type OrderFacts = {
  orderName: string;
  orderCreatedAt: Date;
  deliveredAt: Date | null;
  fulfilledAt: Date | null;
  cancelledAt: Date | null;
  lineItems: Array<{ title: string; productType: string | null; tags: string[]; quantity: number }>;
};

export type ReturnFacts = {
  reasonCategory: string;
  hasPhotoEvidence: boolean;
  customerConfirmedUnused?: boolean;
  customerConfirmedPackaging?: boolean;
  now?: Date;
};

export type PolicyCheck = { rule: string; result: "pass" | "fail" | "review"; message: string };
export type PolicyDecision = "eligible" | "ineligible" | "manual_review";
export type PolicyEvaluation = { decision: PolicyDecision; checks: PolicyCheck[] };

const DAY_MS = 24 * 60 * 60 * 1000;

export function evaluateReturn(policy: PolicyInput, order: OrderFacts, facts: ReturnFacts): PolicyEvaluation {
  const checks: PolicyCheck[] = [];
  const now = facts.now ?? new Date();
  const add = (rule: string, result: PolicyCheck["result"], message: string) => checks.push({ rule, result, message });

  // 1. Order state.
  if (order.cancelledAt) {
    add("order_not_cancelled", "fail", `Order ${order.orderName} was cancelled on Shopify, so it cannot be returned.`);
  } else {
    add("order_not_cancelled", "pass", `Order ${order.orderName} is not cancelled.`);
  }

  // 2. Return window – measured from delivery, falling back to fulfilment, then order date.
  const anchor = order.deliveredAt ?? order.fulfilledAt ?? order.orderCreatedAt;
  const anchorLabel = order.deliveredAt ? "delivery" : order.fulfilledAt ? "fulfilment" : "order date";
  const daysSince = Math.floor((now.getTime() - anchor.getTime()) / DAY_MS);
  if (!order.deliveredAt && !order.fulfilledAt) {
    add("return_window", "review", `Order has no delivery or fulfilment date on Shopify; the ${policy.returnWindowDays}-day window cannot be confirmed.`);
  } else if (daysSince > policy.returnWindowDays) {
    add("return_window", "fail", `Return window of ${policy.returnWindowDays} days from ${anchorLabel} ended ${daysSince - policy.returnWindowDays} day(s) ago (${daysSince} days elapsed).`);
  } else {
    add("return_window", "pass", `Within the ${policy.returnWindowDays}-day return window (${daysSince} day(s) since ${anchorLabel}).`);
  }

  // 3. Product-level rules across every line item in the order.
  for (const item of order.lineItems) {
    const label = item.title;
    const type = (item.productType ?? "").trim();
    const tags = item.tags.map((t) => t.toLowerCase());

    const finalSale = tags.find((t) => policy.finalSaleTags.map((x) => x.toLowerCase()).includes(t));
    if (finalSale) {
      add("final_sale", "fail", `"${label}" is tagged "${finalSale}" and is a final sale item.`);
    }

    const nonReturnTag = tags.find((t) => policy.nonReturnableTags.map((x) => x.toLowerCase()).includes(t));
    if (nonReturnTag) {
      add("non_returnable_tag", "fail", `"${label}" is tagged "${nonReturnTag}", which is non-returnable under the policy.`);
    }

    if (type && policy.nonReturnableProductTypes.some((x) => x.toLowerCase() === type.toLowerCase())) {
      add("non_returnable_category", "fail", `Products in category "${type}" are non-returnable (affects "${label}").`);
    }

    if (policy.eligibleProductTypes.length > 0) {
      const allowed = policy.eligibleProductTypes.some((x) => x.toLowerCase() === type.toLowerCase());
      if (!allowed) {
        add("eligible_category", "fail", `"${label}" (category "${type || "uncategorised"}") is not in the eligible categories: ${policy.eligibleProductTypes.join(", ")}.`);
      }
    }
  }
  const productFailed = checks.some((c) => c.result === "fail" && (c.rule.startsWith("final_sale") || c.rule.startsWith("non_returnable") || c.rule === "eligible_category"));
  if (!productFailed) {
    add("product_rules", "pass", "No product-level restrictions (final sale, non-returnable, category) apply.");
  }

  // 4. Condition requirements – these need customer confirmation or merchant review.
  if (policy.requiresUnused) {
    if (facts.reasonCategory === "no_longer_needed") {
      if (facts.customerConfirmedUnused) {
        add("condition_unused", "pass", "Customer confirmed the item is unused.");
      } else {
        add("condition_unused", "review", "Policy requires unused items. The customer has not confirmed the item is unused.");
      }
    } else {
      add("condition_unused", "pass", "Condition requirement (unused) is not contested for this return reason.");
    }
  }
  if (policy.requiresOriginalPackaging && facts.reasonCategory === "no_longer_needed") {
    add(
      "condition_packaging",
      facts.customerConfirmedPackaging ? "pass" : "review",
      facts.customerConfirmedPackaging
        ? "Customer confirmed original packaging is available."
        : "Policy requires original packaging. Confirmation is needed before approval.",
    );
  }

  // 5. Photo evidence.
  const photoNeeded = policy.requiresPhotoEvidence || policy.photoRequiredReasons.includes(facts.reasonCategory);
  if (photoNeeded) {
    if (facts.hasPhotoEvidence) {
      add("photo_evidence", "pass", "Photo evidence was provided by the customer.");
    } else {
      add("photo_evidence", "review", `Photo evidence is required for "${facts.reasonCategory.replace(/_/g, " ")}" returns and was not provided.`);
    }
  }

  return { decision: decide(checks), checks };
}

/** Any failure makes the return ineligible; any review item routes to a merchant; otherwise eligible. */
export function decide(checks: PolicyCheck[]): PolicyDecision {
  if (checks.some((c) => c.result === "fail")) return "ineligible";
  if (checks.some((c) => c.result === "review")) return "manual_review";
  return "eligible";
}

export const DEFAULT_POLICY: PolicyInput = {
  returnWindowDays: 7,
  eligibleProductTypes: [],
  nonReturnableProductTypes: [],
  nonReturnableTags: [],
  finalSaleTags: ["final-sale", "final sale"],
  requiresUnused: true,
  requiresOriginalPackaging: true,
  requiresPhotoEvidence: false,
  photoRequiredReasons: ["damaged", "wrong_product", "quality_issue", "not_as_described"],
};
