import type { Metadata } from "next";

import { SectionPlaceholder } from "@/components/section-placeholder";

export const metadata: Metadata = { title: "Manage" };

export default function ManagePage() {
  return <SectionPlaceholder href="/manage" />;
}
