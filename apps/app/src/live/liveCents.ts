/**
 * The live cents readout's own tiny store.
 *
 * Pitch readings arrive ~47×/sec; routing them through the main live-score
 * React state re-rendered the entire play view (notation, chip strip, controls)
 * on every reading. Only one small number on screen actually changes per frame,
 * so it gets a dedicated external store and the one component that shows it
 * subscribes via useSyncExternalStore — everything else re-renders per NOTE,
 * not per reading. Same values, same cadence, ~47× fewer subtree renders.
 */
import { useSyncExternalStore } from "react";

let value: number | null = null;
const subs = new Set<() => void>();

function get(): number | null {
  return value;
}

function subscribe(fn: () => void): () => void {
  subs.add(fn);
  return () => subs.delete(fn);
}

export function setLiveCents(v: number | null): void {
  if (v === value) return;
  value = v;
  subs.forEach((fn) => fn());
}

export function useLiveCents(): number | null {
  return useSyncExternalStore(subscribe, get, get);
}
