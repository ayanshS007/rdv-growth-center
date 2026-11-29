"use client";

import { useCallback, useState, useSyncExternalStore } from "react";

const CHANGE_EVENT = "rdv:stored-boolean";

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

function read(key: string): boolean | null {
  try {
    const value = window.localStorage.getItem(key);
    return value === null ? null : value === "1";
  } catch {
    return null;
  }
}

/**
 * A per-viewer boolean preference saved in localStorage. It returns `null`
 * until the viewer sets it (and always during server rendering), so callers
 * can fall back to a responsive default without a hydration mismatch. It keeps
 * working in memory when storage is blocked.
 */
export function useStoredBoolean(key: string): [boolean | null, (next: boolean) => void] {
  const stored = useSyncExternalStore(subscribe, () => read(key), () => null);
  const [inMemory, setInMemory] = useState<boolean | null>(null);

  const set = useCallback(
    (next: boolean) => {
      setInMemory(next);
      try {
        window.localStorage.setItem(key, next ? "1" : "0");
        window.dispatchEvent(new Event(CHANGE_EVENT));
      } catch {
        // Storage unavailable (private mode, blocked site data): in-memory state still works.
      }
    },
    [key],
  );

  return [inMemory ?? stored, set];
}
