// rtmo-mobile/src/services/PrefetchService.ts
//
// Downloads reference data for offline use and stores it in the SQLite
// cache tables. Called by PreloadGate at boot (and after login).
//
// Only reads from the server → writes to cached_* tables.
// Never touches the pending_* tables, never triggers SyncEngine.

import AsyncStorage from "@react-native-async-storage/async-storage";
import api, { TOKEN_KEY, setPreloading } from "../api/client";
import {
  replaceCachedViolations,
  replaceCachedViolators,
  replaceCachedVehicles,
  replaceCachedDutyLocations,
  replaceCachedSchedules,
  replaceCachedTickets,
  replaceCachedAttendance,
  getOfflineSetting,
  setOfflineSetting,
} from "../db/queries";

const LAST_PREFETCH_KEY = "last_prefetch_at_v2";
const PREFETCH_MIN_INTERVAL_MS = 5 * 60 * 1000;

export interface PrefetchStep {
  key: string;
  label: string;
  run: (signal: AbortSignal) => Promise<number>;
}

export interface PrefetchStepResult {
  key: string;
  label: string;
  ok: boolean;
  count: number;
  error?: string;
}

export interface PrefetchProgress {
  percent: number;
  stepIndex: number;
  stepTotal: number;
  currentLabel: string;
  results: PrefetchStepResult[];
  done: boolean;
  skipped: boolean;
  aborted: boolean;
}

export interface PrefetchOptions {
  force?: boolean;
  onProgress?: (p: PrefetchProgress) => void;
  signal?: AbortSignal;
  stepTimeoutMs?: number;
}

class PrefetchService {
  private isRunning = false;

  async prefetchAll(opts: PrefetchOptions = {}): Promise<PrefetchProgress> {
    const {
      force = false,
      onProgress,
      signal,
      stepTimeoutMs = 20_000,
    } = opts;

    const steps = this.buildSteps();

    const initial: PrefetchProgress = {
      percent: 0,
      stepIndex: 0,
      stepTotal: steps.length,
      currentLabel: "Preparing…",
      results: [],
      done: false,
      skipped: false,
      aborted: false,
    };

    // ── Preconditions ──
    if (this.isRunning) {
      const p = { ...initial, done: true, skipped: true, percent: 100 };
      onProgress?.(p);
      return p;
    }

    try {
      const token = await AsyncStorage.getItem(TOKEN_KEY);
      if (!token) {
        const p = { ...initial, done: true, skipped: true, percent: 100 };
        onProgress?.(p);
        return p;
      }
    } catch {
      const p = { ...initial, done: true, skipped: true, percent: 100 };
      onProgress?.(p);
      return p;
    }

    if (!force) {
      try {
        const last = await getOfflineSetting(LAST_PREFETCH_KEY, null);
        if (last && Date.now() - Number(last) < PREFETCH_MIN_INTERVAL_MS) {
          const p = { ...initial, done: true, skipped: true, percent: 100 };
          onProgress?.(p);
          return p;
        }
      } catch {
        /* run anyway */
      }
    }

    this.isRunning = true;
    setPreloading(true);

    const results: PrefetchStepResult[] = [];
    const emit = (over: Partial<PrefetchProgress>) => {
      const p: PrefetchProgress = {
        ...initial,
        results: [...results],
        ...over,
      };
      onProgress?.(p);
      return p;
    };

    emit({ percent: 0, currentLabel: "Starting…" });

    for (let i = 0; i < steps.length; i++) {
      if (signal?.aborted) {
        this.isRunning = false;
        setPreloading(false);
        return emit({
          percent: Math.round((i / steps.length) * 100),
          aborted: true,
          done: true,
        });
      }

      const step = steps[i];
      emit({
        stepIndex: i,
        currentLabel: step.label,
        percent: Math.round((i / steps.length) * 100),
      });

      let count = 0;
      let ok = true;
      let error: string | undefined;

      try {
        count = await this.withTimeout(step.run(signal!), stepTimeoutMs);
      } catch (err: any) {
        ok = false;
        error = err?.message ?? "failed";
        if (__DEV__) {
          console.warn(`[Prefetch] step "${step.key}" failed:`, error);
        }
      }

      results.push({ key: step.key, label: step.label, ok, count, error });
      emit({ percent: Math.round(((i + 1) / steps.length) * 100) });
    }

    try {
      await setOfflineSetting(LAST_PREFETCH_KEY, String(Date.now()));
    } catch {
      /* ignore */
    }

    this.isRunning = false;
    setPreloading(false);

    return emit({ percent: 100, currentLabel: "Ready", done: true });
  }

  async forceRefresh(): Promise<PrefetchProgress> {
    return this.prefetchAll({ force: true });
  }

  /* ------------------------------------------------------------------ */

  private withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
    return Promise.race([
      p,
      new Promise<never>((_, rej) =>
        setTimeout(() => rej(new Error("timeout")), ms),
      ),
    ]);
  }

  private buildSteps(): PrefetchStep[] {
    return [
      { key: "violations", label: "Loading violations", run: (s) => this.prefetchViolations(s) },
      { key: "violators", label: "Loading violators", run: (s) => this.prefetchViolators(s) },
      { key: "vehicles", label: "Loading vehicles", run: (s) => this.prefetchVehicles(s) },
      { key: "dutyLocations", label: "Loading duty locations", run: (s) => this.prefetchDutyLocations(s) },
      { key: "schedules", label: "Loading schedules", run: (s) => this.prefetchSchedules(s) },
      { key: "tickets", label: "Loading tickets", run: (s) => this.prefetchTickets(s) },
      { key: "attendance", label: "Loading attendance history", run: (s) => this.prefetchAttendance(s) },
    ];
  }

  private async prefetchViolations(signal: AbortSignal): Promise<number> {
    const res = await api.get("/violations", { params: { all: 1 }, signal });
    const body = res.data;
    const list: any[] = Array.isArray(body) ? body : body?.data ?? [];
    if (list.length === 0) return 0;
    await replaceCachedViolations(list);
    return list.length;
  }

  private async prefetchViolators(signal: AbortSignal): Promise<number> {
    let list: any[] = [];
    try {
      const res = await api.get("/violators", { params: { all: 1 }, signal });
      const body = res.data;
      list = Array.isArray(body) ? body : body?.data ?? [];
    } catch {
      const res = await api.get("/violators", {
        params: { per_page: 500 },
        signal,
      });
      list = res.data?.data ?? [];
    }
    if (list.length === 0) return 0;
    await replaceCachedViolators(list);
    return list.length;
  }

  private async prefetchVehicles(signal: AbortSignal): Promise<number> {
    let list: any[] = [];
    try {
      const res = await api.get("/vehicles", { params: { all: 1 }, signal });
      const body = res.data;
      list = Array.isArray(body) ? body : body?.data ?? [];
    } catch {
      const res = await api.get("/vehicles", {
        params: { per_page: 500 },
        signal,
      });
      list = res.data?.data ?? [];
    }
    if (list.length === 0) return 0;
    await replaceCachedVehicles(list);
    return list.length;
  }

  private async prefetchDutyLocations(signal: AbortSignal): Promise<number> {
    const res = await api.get("/duty-locations", { signal });
    const body = res.data;
    const list: any[] = Array.isArray(body) ? body : body?.data ?? [];
    if (list.length === 0) return 0;
    await replaceCachedDutyLocations(list);
    return list.length;
  }

  private async prefetchSchedules(signal: AbortSignal): Promise<number> {
    let list: any[] = [];
    try {
      const res = await api.get("/schedules", { params: { all: 1 }, signal });
      const body = res.data;
      list = Array.isArray(body) ? body : body?.data ?? [];
    } catch {
      const res = await api.get("/schedules", {
        params: { per_page: 500 },
        signal,
      });
      list = res.data?.data ?? [];
    }
    if (list.length === 0) return 0;
    await replaceCachedSchedules(list);
    return list.length;
  }

  private async prefetchTickets(signal: AbortSignal): Promise<number> {
    let list: any[] = [];
    try {
      const res = await api.get("/tickets", { params: { all: 1 }, signal });
      const body = res.data;
      list = Array.isArray(body) ? body : body?.data ?? [];
    } catch {
      const res = await api.get("/tickets", {
        params: { per_page: 500 },
        signal,
      });
      list = res.data?.data ?? [];
    }
    if (list.length === 0) return 0;
    await replaceCachedTickets(list);
    return list.length;
  }

  private async prefetchAttendance(signal: AbortSignal): Promise<number> {
    const res = await api.get("/my-attendance-history", { signal });
    const body = res.data;
    const list: any[] = Array.isArray(body) ? body : body?.data ?? [];
    if (list.length === 0) return 0;
    await replaceCachedAttendance(list);
    return list.length;
  }
}

export default new PrefetchService();