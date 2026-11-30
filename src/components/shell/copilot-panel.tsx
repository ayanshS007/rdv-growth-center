"use client";

import { PanelRightClose, SendHorizontal, Sparkles } from "lucide-react";
import { useState } from "react";

import { ModelNotice } from "@/components/copilot/model-notice";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useStoredBoolean } from "@/hooks/use-stored-boolean";
import { cn } from "@/lib/utils";

interface Source { tool: string; metric?: string; dataset_id: string; from?: string; to?: string; campaign_id?: string | null }
interface Proposal { title: string; description?: string; campaign_id?: string; owner_id?: string; priority?: string; due_date?: string; source_insight: string }
const SUGGESTIONS = [
  "Are we on track for the attendee target?",
  "Which campaign should we stop, and why?",
  "Where is the funnel bottleneck?",
  "What drove registrations this week?",
];

interface ChatMessage { role: "user" | "assistant"; text: string; sources?: Source[]; proposals?: Proposal[]; notice?: string | null; error?: boolean }

function ProposalCard({ p }: { p: Proposal }) {
  const [state, setState] = useState<{ status: "idle" | "saving" | "done" | "error"; detail?: string }>({ status: "idle" });
  const create = async () => {
    setState({ status: "saving" });
    const res = await fetch("/api/tasks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(p) });
    const body = (await res.json().catch(() => ({}))) as { id?: number; error?: string };
    setState(res.ok && body.id ? { status: "done", detail: `Created task #${body.id}` } : { status: "error", detail: body.error ?? "Could not create the task" });
  };
  return (
    <div className="mt-2 rounded-md border bg-background p-2 text-xs text-foreground">
      <div className="font-medium">Proposed task: {p.title}</div>
      {p.description && <div className="text-muted-foreground">{p.description}</div>}
      <div className="text-muted-foreground">
        {[p.campaign_id, p.owner_id, p.priority, p.due_date && `due ${p.due_date}`].filter(Boolean).join(" · ")}
      </div>
      <div className="text-muted-foreground">Why: {p.source_insight}</div>
      {state.status === "done" ? (
        <div className="mt-1 text-emerald-700 dark:text-emerald-300">{state.detail} (see Manage)</div>
      ) : (
        <Button size="sm" className="mt-1" onClick={create} disabled={state.status === "saving"}>
          {state.status === "saving" ? "Creating…" : "Create"}
        </Button>
      )}
      {state.status === "error" && <div className="text-destructive">{state.detail}</div>}
    </div>
  );
}

/**
 * The Copilot panel on the right of every page. Until the viewer toggles it,
 * it is open on large screens and collapsed on small ones. On small screens
 * it opens as an overlay.
 */
export function CopilotPanel() {
  const [open, setOpen] = useStoredBoolean("rdv.copilot.open");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);

  const send = async (preset?: string) => {
    const text = (preset ?? draft).trim();
    if (!text || busy) return;
    const history = messages.filter((m) => !m.error).map((m) => ({ role: m.role, text: m.text }));
    setMessages((ms) => [...ms, { role: "user", text }]);
    setDraft("");
    setBusy(true);
    try {
      const res = await fetch("/api/copilot", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ history, message: text }) });
      const body = (await res.json().catch(() => ({}))) as { text?: string; error?: string; sources?: Source[]; proposals?: Proposal[]; notice?: string | null };
      setMessages((ms) => [
        ...ms,
        res.ok && body.text !== undefined
          ? { role: "assistant", text: body.text || "(no answer)", sources: body.sources, proposals: body.proposals, notice: body.notice }
          : { role: "assistant", text: body.error ?? "The Copilot could not answer.", error: true },
      ]);
    } catch {
      setMessages((ms) => [...ms, { role: "assistant", text: "The Copilot could not be reached.", error: true }]);
    } finally {
      setBusy(false);
    }
  };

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
        <div className="flex h-16 shrink-0 items-center gap-2 border-b bg-navy px-4 text-white">
          <Sparkles className="size-4 text-lime" aria-hidden />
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

        <div className="flex shrink-0 flex-wrap gap-1.5 border-b p-3">
          {SUGGESTIONS.map((q) => (
            <button
              key={q}
              type="button"
              disabled={busy}
              onClick={() => void send(q)}
              className="rounded-full border border-primary/30 bg-secondary px-2.5 py-1 text-left text-[11px] font-medium text-secondary-foreground hover:bg-lime disabled:opacity-50"
            >
              {q}
            </button>
          ))}
        </div>
        <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4 text-sm">
          {messages.length === 0 && (
            <p className="text-muted-foreground">
              Ask about the selected dataset: the funnel, a campaign, targets, the projection, what changed this week, the
              bottleneck or what to scale. Answers come only from the app&apos;s metrics, with their sources. Try: &quot;Which
              campaign should we stop, and why?&quot;
            </p>
          )}
          {messages.map((m, i) => (
            <div key={i} className={cn("rounded-lg px-3 py-2", m.role === "user" ? "ml-6 bg-primary text-primary-foreground" : "mr-2 bg-muted", m.error && "text-destructive")}>
              <div className="whitespace-pre-wrap">{m.text}</div>
              {m.proposals?.map((p, j) => <ProposalCard key={j} p={p} />)}
              {m.sources && m.sources.length > 0 && (
                <details className="mt-2 text-xs text-muted-foreground">
                  <summary>Sources ({m.sources.length})</summary>
                  <ul className="mt-1 list-disc pl-4">
                    {m.sources.map((s2, j) => (
                      <li key={j}>
                        {s2.tool}
                        {s2.metric ? ` → metrics_${s2.metric}` : ""} · {s2.dataset_id}
                        {s2.from ? ` · ${s2.from} to ${s2.to}` : ""}
                        {s2.campaign_id ? ` · ${s2.campaign_id}` : ""}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {m.role === "assistant" && !m.error && (!m.sources || m.sources.length === 0) && (
                <div className="mt-1 text-xs text-muted-foreground">No tool was used for this answer.</div>
              )}
              <ModelNotice notice={m.notice} />
            </div>
          ))}
          {busy && <p className="text-xs text-muted-foreground">Checking the data…</p>}
        </div>

        <form
          className="flex shrink-0 items-end gap-2 border-t p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <Textarea
            aria-label="Message the Copilot"
            placeholder="Ask about campaigns, funnel or budget…"
            className="min-h-10 resize-none"
            rows={1}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <Button type="submit" size="icon" aria-label="Send" disabled={busy || !draft.trim()}>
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
