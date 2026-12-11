import { desc, eq } from "drizzle-orm";
import { Bell, BellOff } from "lucide-react";
import { db } from "@/db";
import { notifications, stores } from "@/db/schema";
import { Badge, Card, CardHeader, EmptyState, PageHeader } from "@/components/ui";
import { ActionForm } from "@/components/client";
import { markNotificationsReadAction, saveNotificationSettingsAction } from "@/app/actions/merchant";
import { requireTenant } from "@/lib/tenancy";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Notification Settings" };

export default async function NotificationsPage() {
  const ctx = await requireTenant();
  const items = await db
    .select()
    .from(notifications)
    .where(eq(notifications.storeId, ctx.store.id))
    .orderBy(desc(notifications.createdAt))
    .limit(50);
  const [store] = await db.select({ settings: stores.settings }).from(stores).where(eq(stores.id, ctx.store.id)).limit(1);
  const s = (store?.settings ?? {}) as Record<string, boolean>;
  const pref = (k: string, fallback = true) => (typeof s[k] === "boolean" ? s[k] : fallback);

  return (
    <>
      <PageHeader title="Notification Settings" description="In-app alerts for merchants and WhatsApp updates for customers. Each event is sent once." />
      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader
            title="Inbox"
            description="Newest first"
            action={<ActionForm action={markNotificationsReadAction} submitLabel="Mark all read" hideSubmit><button type="submit" className="text-xs font-medium text-indigo-700 hover:underline">Mark all as read</button></ActionForm>}
          />
          {items.length === 0 ? (
            <EmptyState icon={<BellOff className="h-5 w-5" />} title="You're all caught up" description="New return requests, approvals needed and escalations will appear here." />
          ) : (
            <ul className="divide-y divide-slate-100">
              {items.map((n) => (
                <li key={n.id} className="flex gap-3 px-5 py-4">
                  <Bell className={`mt-0.5 h-4 w-4 flex-none ${n.readAt ? "text-slate-300" : "text-indigo-600"}`} />
                  <div className="min-w-0 flex-1">
                    <p className={`text-sm ${n.readAt ? "text-slate-600" : "font-medium text-slate-900"}`}>{n.title}</p>
                    <p className="mt-0.5 text-xs text-slate-500">{n.body}</p>
                    <p className="mt-1 flex items-center gap-2 text-[11px] text-slate-400">
                      {formatDateTime(n.createdAt)} {n.channel === "whatsapp" && <Badge>WhatsApp</Badge>}
                      {n.link && <a href={n.link} className="text-indigo-700 hover:underline">Open</a>}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <CardHeader title="Preferences" description="Applied to future events" />
          <div className="p-5">
            <ActionForm action={saveNotificationSettingsAction} submitLabel="Save preferences">
              {[
                ["notifyNewReturn", "New return requests", pref("notifyNewReturn")],
                ["notifyPendingApproval", "Approval needed (policy-eligible)", pref("notifyPendingApproval")],
                ["notifyEscalation", "Conversations escalated to a human", pref("notifyEscalation")],
                ["customerWhatsAppUpdates", "Send decision updates to customers on WhatsApp", pref("customerWhatsAppUpdates")],
              ].map(([name, label, checked]) => (
                <label key={name as string} className="flex items-start gap-3 text-sm text-slate-700">
                  <input type="checkbox" name={name as string} defaultChecked={Boolean(checked)} className="mt-1 h-4 w-4 rounded border-slate-300 text-indigo-700" />
                  {label as string}
                </label>
              ))}
            </ActionForm>
            <p className="mt-5 text-xs text-slate-500">Customer messages outside the 24-hour WhatsApp window require an approved template.</p>
          </div>
        </Card>
      </div>
    </>
  );
}
