import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { returnPolicies } from "@/db/schema";
import { Card, CardHeader, Field, Input, PageHeader, Textarea } from "@/components/ui";
import { ActionForm } from "@/components/client";
import { savePolicyAction } from "@/app/actions/merchant";
import { requireTenant } from "@/lib/tenancy";
import { REASON_LABELS } from "@/lib/utils";
import { DEFAULT_POLICY } from "@/lib/policy";
import { REASON_CATEGORIES } from "@/lib/ai";

export const metadata = { title: "Return Policies" };

export default async function PoliciesPage() {
  const ctx = await requireTenant();
  const [row] = await db
    .select()
    .from(returnPolicies)
    .where(and(eq(returnPolicies.storeId, ctx.store.id), eq(returnPolicies.isActive, true)))
    .orderBy(desc(returnPolicies.updatedAt))
    .limit(1);
  const p = row ?? { ...DEFAULT_POLICY, name: "Standard return policy", notes: "", eligibleProductTypes: [], nonReturnableProductTypes: [], nonReturnableTags: [], finalSaleTags: DEFAULT_POLICY.finalSaleTags, photoRequiredReasons: DEFAULT_POLICY.photoRequiredReasons };

  return (
    <>
      <PageHeader title="Return Policies" description="These rules are applied deterministically to every return request. The AI never changes the outcome." />
      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title={row ? "Active policy" : "Default policy (not saved yet)"} description="Save to activate. New requests use the saved rules immediately." />
          <div className="p-5">
            <ActionForm action={savePolicyAction} submitLabel="Save policy">
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="Policy name" htmlFor="name"><Input id="name" name="name" required defaultValue={p.name} /></Field>
                <Field label="Return window (days)" htmlFor="returnWindowDays" hint="Counted from delivery, then fulfilment, then order date."><Input id="returnWindowDays" name="returnWindowDays" type="number" min={0} max={365} required defaultValue={p.returnWindowDays} /></Field>
                <Field label="Eligible categories" htmlFor="eligibleProductTypes" hint="Comma-separated Shopify product types. Leave blank to allow all."><Input id="eligibleProductTypes" name="eligibleProductTypes" defaultValue={p.eligibleProductTypes.join(", ")} /></Field>
                <Field label="Non-returnable categories" htmlFor="nonReturnableProductTypes"><Input id="nonReturnableProductTypes" name="nonReturnableProductTypes" defaultValue={p.nonReturnableProductTypes.join(", ")} /></Field>
                <Field label="Non-returnable tags" htmlFor="nonReturnableTags"><Input id="nonReturnableTags" name="nonReturnableTags" defaultValue={p.nonReturnableTags.join(", ")} /></Field>
                <Field label="Final-sale tags" htmlFor="finalSaleTags"><Input id="finalSaleTags" name="finalSaleTags" defaultValue={p.finalSaleTags.join(", ")} /></Field>
              </div>

              <fieldset className="space-y-3">
                <legend className="mb-2 text-xs font-medium text-slate-700">Conditions</legend>
                {[
                  ["requiresUnused", "Item must be unused (customer confirmation required for no-longer-needed returns)", p.requiresUnused],
                  ["requiresOriginalPackaging", "Original packaging required", p.requiresOriginalPackaging],
                  ["requiresPhotoEvidence", "Photo evidence required for every return", p.requiresPhotoEvidence],
                ].map(([name, label, checked]) => (
                  <label key={name as string} className="flex items-start gap-3 text-sm text-slate-700">
                    <input type="checkbox" name={name as string} defaultChecked={Boolean(checked)} className="mt-1 h-4 w-4 rounded border-slate-300 text-indigo-700" />
                    {label as string}
                  </label>
                ))}
              </fieldset>

              <fieldset>
                <legend className="mb-2 text-xs font-medium text-slate-700">Photo required for these reasons</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  <input type="hidden" name="photoRequiredReasons" value={p.photoRequiredReasons.join(",")} id="photoRequiredReasonsHidden" />
                  {REASON_CATEGORIES.map((r) => (
                    <label key={r} className="flex items-center gap-2 text-sm text-slate-700">
                      <input type="checkbox" defaultChecked={p.photoRequiredReasons.includes(r)} className="h-4 w-4 rounded border-slate-300 text-indigo-700" data-reason={r} />
                      {REASON_LABELS[r]}
                    </label>
                  ))}
                </div>
                <ReasonSync />
              </fieldset>

              <Field label="Policy notes (shown to merchants only)" htmlFor="notes"><Textarea id="notes" name="notes" rows={3} defaultValue={p.notes ?? ""} /></Field>
            </ActionForm>
          </div>
        </Card>

        <Card className="h-fit p-5 text-sm text-slate-600">
          <h2 className="text-sm font-semibold text-slate-900">How decisions are made</h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-xs leading-relaxed">
            <li><strong>Eligible</strong>: every rule passes.</li>
            <li><strong>Ineligible</strong>: at least one rule fails (for example, the window ended or the item is final sale). The exact rule is shown on the request.</li>
            <li><strong>Manual review</strong>: a rule needs evidence or confirmation, such as a missing photo.</li>
          </ul>
          <p className="mt-4 text-xs text-slate-500">You can always override with a written note. The override is recorded in the activity log.</p>
        </Card>
      </div>
    </>
  );
}

// Keeps the hidden comma-separated field in sync with the reason checkboxes before submit.
function ReasonSync() {
  return (
    <script
      dangerouslySetInnerHTML={{
        __html: `(function(){var f=document.getElementById('photoRequiredReasonsHidden');if(!f)return;var form=f.form;if(!form)return;form.addEventListener('submit',function(){var v=[];form.querySelectorAll('input[data-reason]').forEach(function(c){if(c.checked)v.push(c.getAttribute('data-reason'))});f.value=v.join(',')});})();`,
      }}
    />
  );
}
