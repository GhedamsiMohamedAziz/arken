import { RunEventType } from "@prisma/client";

export interface BusEvent {
  runId: string;
  seq: number;
  type: RunEventType;
  payload: unknown;
  createdAt: string;
}

type Listener = (event: BusEvent) => void;

/**
 * In-memory pub/sub keyed by runId — feeds the SSE event stream.
 * Durability lives in PostgreSQL (EventService); this bus is delivery only.
 */
const listeners = new Map<string, Set<Listener>>();

export function publish(event: BusEvent): void {
  const set = listeners.get(event.runId);
  if (!set) return;
  for (const listener of set) listener(event);
}

export function subscribe(runId: string, listener: Listener): () => void {
  let set = listeners.get(runId);
  if (!set) {
    set = new Set();
    listeners.set(runId, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(runId);
  };
}
