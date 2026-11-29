import type { Metadata } from "next";

import { SectionPlaceholder } from "@/components/section-placeholder";

export const metadata: Metadata = { title: "Decide" };

export default function DecidePage() {
  return <SectionPlaceholder href="/decide" />;
}
