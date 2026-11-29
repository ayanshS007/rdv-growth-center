"use client";

import { PanelRightClose, SendHorizontal, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useStoredBoolean } from "@/hooks/use-stored-boolean";

/**
 * The Copilot panel on the right of every page. Until the viewer toggles it,
 * it is open on large screens and collapsed on small ones. On small screens
 * it opens as an overlay.
 */
export function CopilotPanel() {
  const [open, setOpen] = useStoredBoolean("rdv.copilot.open");

  // `null` means "not chosen yet": decide with CSS breakpoints so the server
  // render and the first client render match.
  const panelVisibility = open === null ? "hidden lg:flex" : open ? "flex" : "hidden";
  const launcherVisibility = open === null ? "flex lg:hidden" : open ? "hidden" : "flex";

  return (
    <>
      <aside
        aria-label="Copilot"
        className={cn(
          panelVisibility,
          "fixed inset-0 z-40 flex-col bg-background sm:inset-y-0 sm:left-auto sm:w-96 sm:border-l sm:shadow-xl",
          "lg:static lg:z-auto lg:w-80 lg:shrink-0 lg:shadow-none xl:w-96",
        )}
      >
        <div className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
          <Sparkles className="size-4" aria-hidden />
          <h2 className="text-sm font-semibold">Copilot</h2>
          <Button
            variant="ghost"
            size="icon"
            className="ml-auto"
            aria-label="Collapse Copilot"
            onClick={() => setOpen(false)}
          >
            <PanelRightClose />
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 text-sm text-muted-foreground">
          <p>
            The Copilot will answer from the live data in this app, diagnose campaigns, recommend
            actions and create tasks after you confirm. It says plainly when the data cannot
            answer.
          </p>
          <p className="mt-3">Not connected yet: it is built in a later stage.</p>
        </div>

        <form className="flex shrink-0 items-end gap-2 border-t p-3" onSubmit={(e) => e.preventDefault()}>
          <Textarea
            aria-label="Message the Copilot"
            placeholder="Ask about campaigns, funnel or budget…"
            className="min-h-10 resize-none"
            rows={1}
            disabled
          />
          <Button type="submit" size="icon" aria-label="Send" disabled>
            <SendHorizontal />
          </Button>
        </form>
      </aside>

      <div
        className={cn(
          launcherVisibility,
          "fixed right-4 bottom-4 z-30",
          "lg:static lg:z-auto lg:w-12 lg:shrink-0 lg:flex-col lg:items-center lg:border-l lg:py-3",
        )}
      >
        <Button
          variant="outline"
          size="icon-lg"
          className="rounded-full shadow-md lg:rounded-md lg:shadow-none"
          aria-label="Open Copilot"
          onClick={() => setOpen(true)}
        >
          <Sparkles />
        </Button>
      </div>
    </>
  );
}
