import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Suspense } from "react";

import { AppSidebar } from "@/components/shell/app-sidebar";
import { CopilotPanel } from "@/components/shell/copilot-panel";
import { EnvBanner } from "@/components/shell/env-banner";
import { TopBar } from "@/components/shell/top-bar";
import { TooltipProvider } from "@/components/ui/tooltip";

import "./globals.css";

const sans = Geist({ variable: "--font-sans", subsets: ["latin"] });
const mono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: { default: "RDV Growth Center", template: "%s · RDV Growth Center" },
  description:
    "Command center for running, monitoring and optimising the Rendezvous (IIT Delhi) attendee campaign.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-IN" className={`${sans.variable} ${mono.variable} h-full antialiased`}>
      <body className="h-full">
        <TooltipProvider>
          <div className="flex h-dvh overflow-hidden">
            <AppSidebar />
            <div className="flex min-w-0 flex-1 flex-col">
              <TopBar />
              <Suspense fallback={null}>
                <EnvBanner />
              </Suspense>
              <div className="flex min-h-0 flex-1">
                <main className="min-w-0 flex-1 overflow-y-auto">{children}</main>
                <CopilotPanel />
              </div>
            </div>
          </div>
        </TooltipProvider>
      </body>
    </html>
  );
}
