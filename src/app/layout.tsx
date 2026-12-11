import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Toaster } from "sonner";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "ReturnPilot by Zeram | Shopify returns on WhatsApp",
    template: "%s | ReturnPilot by Zeram",
  },
  description:
    "Automate Shopify customer returns through WhatsApp. Verify orders, apply your return policy, approve in one click, and discover why products come back.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="antialiased">
        {children}
        <Toaster position="top-right" richColors closeButton toastOptions={{ className: "!font-sans !text-sm" }} />
      </body>
    </html>
  );
}
