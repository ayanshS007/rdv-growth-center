import { Brand } from "@/components/shell/brand";
import { NavLinks } from "@/components/shell/nav-links";

export function AppSidebar() {
  return (
    <aside className="hidden w-56 shrink-0 flex-col border-r bg-sidebar text-sidebar-foreground md:flex">
      <div className="flex h-14 shrink-0 items-center border-b px-4">
        <Brand />
      </div>
      <NavLinks />
    </aside>
  );
}
