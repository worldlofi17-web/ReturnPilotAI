import "server-only";
import { z } from "zod";
import { config } from "@/lib/env";

/**
 * AI conversation + classification layer (Google Gemini, structured JSON).
 * The model NEVER decides eligibility, approvals, refunds, or order facts.
 * Its output is validated against a strict schema; invalid output falls back to
 * a deterministic rule engine, so the assistant keeps working without AI.
 */

export const REASON_CATEGORIES = [
  "wrong_size",
  "damaged",
  "wrong_product",
  "quality_issue",
  "not_as_described",
  "no_longer_needed",
  "other",
] as const;
export type ReasonCategory = (typeof REASON_CATEGORIES)[number];

export const AssistantTurnSchema = z.object({
  language: z.enum(["en", "hi", "hinglish"]),
  intent: z.enum(["start_return", "provide_order", "provide_reason", "provide_evidence", "greeting", "other", "human_handoff"]),
  order_number: z.string().regex(/^\d{3,10}$/).nullable(),
  reason_category: z.enum(REASON_CATEGORIES).nullable(),
  reason_text: z.string().max(500).nullable(),
  needs_human: z.boolean(),
  reply: z.string().min(1).max(900),
});
export type AssistantTurn = z.infer<typeof AssistantTurnSchema>;

export type TurnInput = {
  storeName: string;
  expectedStep: "ask_order" | "ask_reason" | "ask_photo" | "chat";
  stepHistory: string[];
  verifiedOrder: { name: string; productNames: string[] } | null;
  history: Array<{ role: "customer" | "assistant"; text: string }>;
  inboundText: string;
  hasImage: boolean;
};

export type ClassifiedTurn = { source: "gemini" | "rules"; turn: AssistantTurn; modelError?: string };

// ---------------------------------------------------------------------------
// Gemini
// ---------------------------------------------------------------------------

const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    language: { type: "STRING", enum: ["en", "hi", "hinglish"] },
    intent: { type: "STRING", enum: ["start_return", "provide_order", "provide_reason", "provide_evidence", "greeting", "other", "human_handoff"] },
    order_number: { type: "STRING", nullable: true },
    reason_category: { type: "STRING", enum: [...REASON_CATEGORIES], nullable: true },
    reason_text: { type: "STRING", nullable: true },
    needs_human: { type: "BOOLEAN" },
    reply: { type: "STRING" },
  },
  required: ["language", "intent", "needs_human", "reply"],
};

const SYSTEM_PROMPT = `You are ReturnPilot, the WhatsApp return assistant for an online store.
Rules you must follow:
- Reply in the customer's language: English, Hindi (Devanagari), or Hinglish (Hindi in Latin script). Match their style.
- Help with returns only. Be brief, polite, and warm (max 3 short sentences).
- Ask for ONLY the single item listed under "expectedStep". Never repeat a question that the customer has already answered.
- Never invent order details, product names, prices, policy conditions, or dates. Only mention an order when "verifiedOrder" is provided, and use only its exact name.
- Never say a refund was issued or a return was approved. Say the store team will review the request.
- Set needs_human=true if the customer is angry, asks for a person, reports a safety issue, or the message is unclear after several attempts.
- reason_category must be one of: wrong_size, damaged, wrong_product, quality_issue, not_as_described, no_longer_needed, other. Use null if not stated.
- Extract order_number digits only (e.g. "ORD1024" -> "1024"), or null.
Return JSON only.`;

export async function classifyWithGemini(input: TurnInput): Promise<AssistantTurn> {
  const apiKey = config.gemini.apiKey;
  if (!apiKey) throw new Error("GEMINI_API_KEY not configured");

  const userPayload = {
    store: input.storeName,
    expectedStep: input.expectedStep,
    verifiedOrder: input.verifiedOrder,
    stepsAlreadyAsked: input.stepHistory,
    hasPhotoAttached: input.hasImage,
    conversation: input.history.slice(-10),
    customerMessage: input.inboundText.slice(0, 1000),
  };

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${config.gemini.model}:generateContent`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ role: "user", parts: [{ text: JSON.stringify(userPayload) }] }],
      generationConfig: { temperature: 0.2, responseMimeType: "application/json", responseSchema: RESPONSE_SCHEMA },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
  const json = (await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
  const text = json.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  return parseAssistantTurn(text);
}

/** Strict validation of model output. Exported for unit tests. */
export function parseAssistantTurn(raw: string): AssistantTurn {
  const cleaned = raw.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error("Model output was not valid JSON");
  }
  return AssistantTurnSchema.parse(parsed);
}

/**
 * Guardrail: the reply must not mention order numbers other than the verified
 * one, must not claim approval or refund, and must not be empty.
 */
export function isSafeReply(reply: string, verifiedOrderName: string | null): boolean {
  const mentioned = [...reply.matchAll(/#\s?(\d{3,10})/g)].map((m) => m[1]);
  const allowed = verifiedOrderName ? verifiedOrderName.replace(/\D/g, "") : null;
  if (mentioned.some((n) => n !== allowed)) return false;
  if (/refund (has been|is) (issued|processed|completed)|return (has been )?approved|we have approved/i.test(reply)) return false;
  return reply.trim().length > 0;
}

// ---------------------------------------------------------------------------
// Deterministic rule-based fallback (English, Hindi, Hinglish)
// ---------------------------------------------------------------------------

export function detectLanguage(text: string): "en" | "hi" | "hinglish" {
  if (/[\u0900-\u097F]/.test(text)) return "hi";
  if (/\b(hai|hain|mujhe|nahi|nahin|kharab|chahiye|wapas|vapas|kya|kaise|mera|meri|bhai|ji|galat|chota|bada|lautana|paise)\b/i.test(text)) return "hinglish";
  return "en";
}

const RULES: Array<{ category: ReasonCategory; pattern: RegExp }> = [
  { category: "wrong_size", pattern: /\b(size|sizing|too small|too big|too large|tight|loose|fit|chota|choti|bada|badi|chhota|bade)\b|साइज़|साइज|नाप/i },
  { category: "damaged", pattern: /\b(damag\w*|broken|torn|kharab|tuta|toota|crack\w*)\b|टूट|खराब|फटा/i },
  { category: "wrong_product", pattern: /\b(wrong (item|product)|different (item|product)|galat (item|product|cheez)|wrong one)\b|गलत/i },
  { category: "quality_issue", pattern: /\b(quality|poor quality|ghatiya|faulty|defect\w*|stitch\w*|fade\w*|peel\w*)\b|क्वालिटी|घटिया/i },
  { category: "not_as_described", pattern: /\b(not as described|different from (the )?(pic|picture|photo|listing)|description)\b|फोटो से अलग/i },
  { category: "no_longer_needed", pattern: /\b(no longer need\w*|don'?t need|change (of )?mind|not needed|nahi chahiye|nahin chahiye|ab zaroorat)\b|नहीं चाहिए/i },
];

const RETURN_INTENT = /\b(return|refund|exchange|wapas|vapas|lautana|wapis|send back)\b|वापस|रिटर्न/i;

export function classifyWithRules(input: TurnInput): AssistantTurn {
  const text = input.inboundText;
  const language = detectLanguage(text);
  const orderNumber = (text.match(/#?\s*(?:ord[-\s]?)?(\d{3,10})\b/i) ?? [])[1] ?? null;
  const match = RULES.find((r) => r.pattern.test(text));
  const isReturn = RETURN_INTENT.test(text);
  const wantsHuman = /\b(human|agent|person|manager|real person|insaan|kisi se baat)\b/i.test(text);

  let intent: AssistantTurn["intent"] = "other";
  if (wantsHuman) intent = "human_handoff";
  else if (orderNumber) intent = "provide_order";
  else if (input.hasImage) intent = "provide_evidence";
  else if (match) intent = "provide_reason";
  else if (isReturn) intent = "start_return";
  else if (/^(hi|hello|hey|namaste|hii+)\b/i.test(text.trim())) intent = "greeting";

  return {
    language,
    intent,
    order_number: orderNumber,
    reason_category: match?.category ?? (input.expectedStep === "ask_reason" && text.trim().length > 3 ? "other" : null),
    reason_text: text.trim().slice(0, 500) || null,
    needs_human: wantsHuman,
    reply: TEMPLATES.fallbackReply[language],
  };
}

// ---------------------------------------------------------------------------
// Customer-facing templates (used for all factual messages, and as fallback)
// ---------------------------------------------------------------------------

type Lang = "en" | "hi" | "hinglish";
type Tpl = Record<Lang, string>;

export const TEMPLATES = {
  greeting: {
    en: "Hi! I can help you with a return. Please share your order number (for example ORD1024).",
    hi: "नमस्ते! मैं आपकी रिटर्न रिक्वेस्ट में मदद कर सकता हूँ। कृपया अपना ऑर्डर नंबर भेजें (जैसे ORD1024)।",
    hinglish: "Namaste! Main aapki return request mein help kar sakta hoon. Please apna order number bhejein (jaise ORD1024).",
  } as Tpl,
  askOrder: {
    en: "Sure! I can help with your return. Please share your order ID (for example ORD1024).",
    hi: "ज़रूर! आपकी रिटर्न रिक्वेस्ट में मैं मदद करूँगा। कृपया अपना ऑर्डर आईडी भेजें (जैसे ORD1024)।",
    hinglish: "Zaroor! Return mein main help karunga. Please apna order ID bhejein (jaise ORD1024).",
  } as Tpl,
  orderNotFound: {
    en: "I couldn't find an order with that number. Please double-check the order ID from your confirmation email or SMS.",
    hi: "इस नंबर से कोई ऑर्डर नहीं मिला। कृपया अपनी कन्फ़र्मेशन ईमेल या SMS से ऑर्डर आईडी दोबारा जाँचें।",
    hinglish: "Is number se koi order nahi mila. Please confirmation email ya SMS se order ID dobara check karein.",
  } as Tpl,
  orderMismatch: {
    en: "I couldn't verify this order with the number you are messaging from. A team member will help you shortly.",
    hi: "इस ऑर्डर को इस WhatsApp नंबर से सत्यापित नहीं कर पाया। हमारी टीम जल्द ही आपकी मदद करेगी।",
    hinglish: "Is order ko is WhatsApp number se verify nahi kar paaya. Hamari team jaldi aapki help karegi.",
  } as Tpl,
  askReason: {
    en: "Thanks, I found your order for {product}. Could you tell me why you want to return it? (Wrong size, damaged, wrong item, quality issue, not as described, no longer needed, or other)",
    hi: "धन्यवाद, मुझे आपका ऑर्डर {product} के लिए मिल गया है। आप इसे क्यों लौटाना चाहते हैं? (गलत साइज़, खराब प्रोडक्ट, गलत आइटम, क्वालिटी समस्या, विवरण से अलग, अब ज़रूरत नहीं, या अन्य)",
    hinglish: "Thanks, mujhe aapka order {product} ke liye mil gaya hai. Aap ise kyun return karna chahte hain? (Wrong size, damaged, galat item, quality issue, description se alag, ab zaroorat nahi, ya other)",
  } as Tpl,
  askReasonAgain: {
    en: "Could you choose one reason so I can continue? For example: wrong size, damaged, or no longer needed.",
    hi: "कृपया एक कारण बताएं ताकि मैं आगे बढ़ सकूँ, जैसे: गलत साइज़, खराब प्रोडक्ट, या अब ज़रूरत नहीं।",
    hinglish: "Please ek reason batayein taaki main aage badh sakun, jaise: wrong size, damaged, ya ab zaroorat nahi.",
  } as Tpl,
  askPhoto: {
    en: "Sorry about that. Please upload a clear photo of the product (and the label/packaging if possible). This helps the store review your request faster.",
    hi: "इसके लिए क्षमा चाहते हैं। कृपया प्रोडक्ट की साफ़ फ़ोटो भेजें (यदि संभव हो तो लेबल/पैकेजिंग के साथ)।",
    hinglish: "Sorry about that. Please product ki clear photo bhejein (ho sake to label/packaging ke saath).",
  } as Tpl,
  photoReceived: {
    en: "Thanks, I've received your photo.",
    hi: "धन्यवाद, मुझे आपकी फ़ोटो मिल गई है।",
    hinglish: "Thanks, aapki photo mil gayi hai.",
  } as Tpl,
  submittedEligible: {
    en: "Your return request {rr} has been submitted and is pending approval from the store team. We'll message you as soon as there's an update.",
    hi: "आपकी रिटर्न रिक्वेस्ट {rr} सबमिट हो गई है और स्टोर टीम की स्वीकृति के लिए लंबित है। अपडेट मिलते ही हम आपको सूचित करेंगे।",
    hinglish: "Aapki return request {rr} submit ho gayi hai aur store team ki approval ke liye pending hai. Update milte hi hum aapko message karenge.",
  } as Tpl,
  submittedReview: {
    en: "Your return request {rr} has been submitted. The store team will review it against the return policy and get back to you.",
    hi: "आपकी रिटर्न रिक्वेस्ट {rr} सबमिट हो गई है। स्टोर टीम रिटर्न पॉलिसी के अनुसार इसकी समीक्षा करेगी और आपसे संपर्क करेगी।",
    hinglish: "Aapki return request {rr} submit ho gayi hai. Store team return policy ke hisaab se review karegi aur aapse contact karegi.",
  } as Tpl,
  handoff: {
    en: "I'm sorry for the trouble. I've passed this to our team, and someone will contact you here on WhatsApp.",
    hi: "परेशानी के लिए क्षमा चाहते हैं। हमने यह बात अपनी टीम तक पहुँचा दी है, कोई इसी WhatsApp पर आपसे संपर्क करेगा।",
    hinglish: "Pareshani ke liye sorry. Humne ye baat team tak pahuncha di hai, koi isi WhatsApp par aapse contact karega.",
  } as Tpl,
  fallbackReply: {
    en: "Thanks for your message. Please share your order ID to continue with the return.",
    hi: "आपके संदेश के लिए धन्यवाद। रिटर्न जारी रखने के लिए कृपया अपना ऑर्डर आईडी भेजें।",
    hinglish: "Aapke message ke liye thanks. Return continue karne ke liye please apna order ID bhejein.",
  } as Tpl,
  statusDecision: {
    approved: {
      en: "Good news! Your return {rr} has been approved by the store team. Next steps will be shared here.",
      hi: "अच्छी खबर! आपकी रिटर्न {rr} स्टोर टीम ने स्वीकृत कर दी है। अगले कदम यहीं बताए जाएंगे।",
      hinglish: "Good news! Aapki return {rr} store team ne approve kar di hai. Next steps yahin share honge.",
    } as Tpl,
    rejected: {
      en: "Your return {rr} could not be approved. Reason: {reason}",
      hi: "आपकी रिटर्न {rr} स्वीकृत नहीं हो सकी। कारण: {reason}",
      hinglish: "Aapki return {rr} approve nahi ho saki. Reason: {reason}",
    } as Tpl,
    more_info: {
      en: "We need a little more information for return {rr}: {reason}",
      hi: "रिटर्न {rr} के लिए हमें कुछ और जानकारी चाहिए: {reason}",
      hinglish: "Return {rr} ke liye humein thodi aur information chahiye: {reason}",
    } as Tpl,
  },
};

export function render(tpl: Tpl, lang: Lang, vars: Record<string, string> = {}): string {
  let out = tpl[lang] ?? tpl.en;
  for (const [k, v] of Object.entries(vars)) out = out.split(`{${k}}`).join(v);
  return out;
}
