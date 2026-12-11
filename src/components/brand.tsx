import Link from "next/link";
import Image from "next/image";

export function Brand({ href, dark = false }: { href: string; dark?: boolean }) {
  return (
    <Link href={href} className={`inline-flex items-center gap-2.5 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#5eead4] ${dark ? "text-white" : "text-[#122721]"}`}>
      <Image src="/brand/zeram-logo.png" alt="" width={40} height={40} className="rounded-lg" />
      <span className="leading-tight">
        <span className="block text-base font-semibold tracking-tight">ReturnPilot</span>
        <span className={`block text-[11px] font-medium ${dark ? "text-[#a8c4b8]" : "text-[#426458]"}`}>by Zeram</span>
      </span>
    </Link>
  );
}

