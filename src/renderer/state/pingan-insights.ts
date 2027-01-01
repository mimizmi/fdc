import { useEffect, useSyncExternalStore } from 'react';
import type { PinganAiInsight } from '../../shared/types';

/** Matches the host-side cap on stocks per request. */
export const PINGAN_MAX_BATCH = 50;

interface PinganState {
  insights: ReadonlyMap<string, PinganAiInsight>;
  loading: ReadonlySet<string>;
  errors: ReadonlyMap<string, string>;
}

// Module-level so the detail drawer and every table show the same stock in the same state.
let state: PinganState = { insights: new Map(), loading: new Set(), errors: new Map() };
const listeners = new Set<() => void>();
const cacheChecked = new Set<string>();

function setState(next: Partial<PinganState>): void {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function mergeInsights(items: PinganAiInsight[]): ReadonlyMap<string, PinganAiInsight> {
  const next = new Map(state.insights);
  for (const i of items) next.set(i.thscode, i);
  return next;
}

async function loadCached(codes: string[]): Promise<void> {
  const unchecked = codes.filter((c) => !cacheChecked.has(c));
  if (unchecked.length === 0) return;
  unchecked.forEach((c) => cacheChecked.add(c));
  try {
    const found = await window.fdc.getCachedPinganInsights(unchecked);
    // A fetch finishing first is newer than what we just read from disk.
    const fresh = found.filter((i) => !state.insights.has(i.thscode));
    if (fresh.length > 0) setState({ insights: mergeInsights(fresh) });
  } catch {
    unchecked.forEach((c) => cacheChecked.delete(c));
  }
}

export async function fetchPinganInsights(codes: string[]): Promise<void> {
  const targets = [...new Set(codes)].filter((c) => !state.loading.has(c));
  if (targets.length === 0) return;

  const errors = new Map(state.errors);
  targets.forEach((c) => errors.delete(c));
  setState({ loading: new Set([...state.loading, ...targets]), errors });

  for (let i = 0; i < targets.length; i += PINGAN_MAX_BATCH) {
    const batch = targets.slice(i, i + PINGAN_MAX_BATCH);
    const nextErrors = new Map(state.errors);
    let insights = state.insights;
    try {
      const res = await window.fdc.fetchPinganInsights(batch);
      insights = mergeInsights(res.insights);
      res.failed.forEach((f) => nextErrors.set(f.thscode, f.error));
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const message = raw.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      batch.forEach((c) => nextErrors.set(c, message));
    }
    const loading = new Set(state.loading);
    batch.forEach((c) => loading.delete(c));
    setState({ insights, errors: nextErrors, loading });
  }
}

export async function removePinganInsight(thscode: string): Promise<void> {
  await window.fdc.removePinganInsights([thscode]);
  const insights = new Map(state.insights);
  insights.delete(thscode);
  setState({ insights });
}

/** Subscribes to the shared store and loads already-saved insights (local only, no network). */
export function usePinganInsights(codes: string[]): PinganState {
  const snapshot = useSyncExternalStore(subscribe, () => state);
  const key = codes.join(',');
  useEffect(() => {
    if (key) void loadCached(key.split(','));
  }, [key]);
  return snapshot;
}
