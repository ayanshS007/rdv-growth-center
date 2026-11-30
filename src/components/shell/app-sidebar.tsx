import { Brand } from "@/components/shell/brand";
import { NavLinks } from "@/components/shell/nav-links";

export function AppSidebar() {
  return (
    <aside className="hidden w-60 shrink-0 flex-col bg-sidebar text-sidebar-foreground md:flex">
      <div className="flex h-16 shrink-0 items-center border-b border-sidebar-border px-4">
        <Brand />
      </div>
      <NavLinks />
    </aside>
  );
}
