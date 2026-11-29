import type { Metadata } from "next";

import { SectionPlaceholder } from "@/components/section-placeholder";

export const metadata: Metadata = { title: "Data" };

export default function DataPage() {
  return <SectionPlaceholder href="/data" />;
}
