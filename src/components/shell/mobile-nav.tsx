"use client";

import { Menu } from "lucide-react";
import { useState } from "react";

import { Brand } from "@/components/shell/brand";
import { NavLinks } from "@/components/shell/nav-links";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

/** The left nav as a slide-over, for screens narrower than `md`. */
export function MobileNav() {
  const [open, setOpen] = useState(false);

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger
        render={<Button variant="ghost" size="icon" className="md:hidden" aria-label="Open navigation" />}
      >
        <Menu />
      </SheetTrigger>
      <SheetContent side="left" className="w-64 gap-0 bg-sidebar p-0">
        <SheetTitle className="flex h-14 items-center border-b px-4">
          <Brand />
        </SheetTitle>
        <NavLinks onNavigate={() => setOpen(false)} />
      </SheetContent>
    </Sheet>
  );
}
