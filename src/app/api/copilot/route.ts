import { connection } from "next/server";

import { getActiveDatasetId } from "@/lib/active-dataset";
import { type CopilotSource, COPILOT_TOOLS, type TaskProposal, runCopilotTool } from "@/lib/copilot/tools";
import { getDataset } from "@/lib/datasets";
import { type LlmMessage, LlmError, getLlmProvider } from "@/lib/llm";

const MAX_ROUNDS = 6;

function systemPrompt(datasetLabel: string, datasetId: string, simulated: boolean) {
  return [
    `You are the Copilot of RDV Growth Center, a festival growth team's command center. The selected dataset is ${datasetLabel} (${datasetId})${simulated ? ", which is SIMULATED (say so when you quote it)" : ""}.`,
    "Rules:",
    "- Answer only from tool results in this conversation. Call a tool before you state any number. Quote numbers exactly as the tools return them; never do arithmetic yourself (no sums, differences, ratios or percentages that a tool did not return). Formatting is allowed: show a rate the tools give as a fraction as a percentage with one decimal (0.586207 -> 58.6%), and rupees as ₹ with Indian grouping (₹2,74,000).",
    "- If the tools cannot answer (no tool covers it, a tool returns an error, or the data has no such field), say plainly that the data cannot answer and why. Never guess.",
    "- Keep sourced facts apart from assumptions: thresholds, budget pacing plans, RICE scores and simulated data are assumptions; say so.",
    "- Definitions: attended = admitted + verified check-in, counted once; show-up rate = attended / confirmed; walk-ins are never attributed to a campaign; rates from anonymous counts to people are not per-person rates.",
    "- To suggest a task, call propose_task with the finding that prompted it. Use only campaign and owner ids that appear in tool results. It only shows the user a card; never say the task was created.",
    "- Be brief: a direct answer first, then the key numbers, then a recommendation if asked.",
  ].join("\n");
}

interface HistoryItem {
  role: "user" | "assistant";
  text: string;
}

export async function POST(request: Request) {
  await connection();
  const body = (await request.json().catch(() => null)) as { history?: HistoryItem[]; message?: string } | null;
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  if (!message) return Response.json({ error: "Empty message." }, { status: 400 });

  const datasetId = await getActiveDatasetId();
  const dataset = getDataset(datasetId);
  const messages: LlmMessage[] = [
    ...(body?.history ?? [])
      .filter((h) => (h.role === "user" || h.role === "assistant") && typeof h.text === "string")
      .slice(-12)
      .map((h): LlmMessage => (h.role === "user" ? { role: "user", text: h.text } : { role: "assistant", text: h.text, toolCalls: [] })),
    { role: "user", text: message },
  ];

  const sources: CopilotSource[] = [];
  const proposals: TaskProposal[] = [];
  let notice: string | null = null;
  try {
    const provider = getLlmProvider();
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const result = await provider.generate({
        system: systemPrompt(dataset.label, datasetId, dataset.isSimulated),
        messages,
        tools: COPILOT_TOOLS,
        toolChoice: round === MAX_ROUNDS - 1 ? "none" : "auto",
        temperature: 0.1,
      });
      notice = result.notice ?? notice;
      messages.push(result.assistantMessage);
      if (result.toolCalls.length === 0) {
        return Response.json({ text: result.text, sources, proposals, notice, model: result.model });
      }
      const results = [];
      for (const call of result.toolCalls) {
        const r = await runCopilotTool(call.name, call.args, datasetId);
        if (r.source) sources.push(r.source);
        if (r.proposal) proposals.push(r.proposal);
        results.push({ callId: call.id, name: call.name, output: r.output });
      }
      messages.push({ role: "tool", results });
    }
    return Response.json({ text: "I could not finish within the tool-call limit. Please ask a narrower question.", sources, proposals, notice });
  } catch (err) {
    const msg = err instanceof LlmError ? `${err.message}${err.hint ? ` (${err.hint})` : ""}` : err instanceof Error ? err.message : String(err);
    return Response.json({ error: `The Copilot could not answer: ${msg}`, sources, proposals }, { status: 502 });
  }
}
