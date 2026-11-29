import type { Metadata } from "next";

import { SectionPlaceholder } from "@/components/section-placeholder";

export const metadata: Metadata = { title: "Measure" };

export default function MeasurePage() {
  return <SectionPlaceholder href="/measure" />;
}
