"use client";

import { useOptimistic, useTransition } from "react";

import { setActiveDataset } from "@/app/actions/dataset";
import { SimulatedBadge } from "@/components/simulated-badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DATASETS, type DatasetId, getDataset, isDatasetId } from "@/lib/datasets";

const ITEMS = Object.fromEntries(DATASETS.map((dataset) => [dataset.id, dataset.label]));

export function DatasetSelect({ activeId }: { activeId: DatasetId }) {
  const [pending, startTransition] = useTransition();
  const [shownId, setShownId] = useOptimistic(activeId);

  function handleChange(value: unknown) {
    if (!isDatasetId(value) || value === shownId) return;
    startTransition(async () => {
      setShownId(value);
      await setActiveDataset(value);
    });
  }

  return (
    <div className="flex min-w-0 items-center gap-2">
      {getDataset(shownId).isSimulated && <SimulatedBadge compact />}
      <Select items={ITEMS} value={shownId} onValueChange={handleChange} disabled={pending}>
        <SelectTrigger aria-label="Dataset" className="w-40 sm:w-52">
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="end">
          {DATASETS.map((dataset) => (
            <SelectItem key={dataset.id} value={dataset.id}>
              <span className="flex flex-col">
                <span>{dataset.label}</span>
                <span className="font-mono text-xs text-muted-foreground">{dataset.id}</span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
