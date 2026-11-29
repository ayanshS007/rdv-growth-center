import type { Metadata } from "next";

import { SectionPlaceholder } from "@/components/section-placeholder";

export const metadata: Metadata = { title: "Diagnose" };

export default function DiagnosePage() {
  return <SectionPlaceholder href="/diagnose" />;
}
