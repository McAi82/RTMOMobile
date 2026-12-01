// rtmo-mobile/src/services/SyncService.ts
import { syncAll, syncType, type SyncSummary } from "./SyncEngine";

type ProgressCallback = (
  type: string,
  current: number,
  total: number,
  row: unknown,
) => void;
type CompleteCallback = (synced: number, failed: number) => void;
type ErrorCallback = (message: string) => void;

class SyncService {
  private isSyncing = false;
  private onProgress: ProgressCallback | null = null;
  private onComplete: CompleteCallback | null = null;
  private onError: ErrorCallback | null = null;

  setCallbacks({
    onProgress,
    onComplete,
    onError,
  }: {
    onProgress?: ProgressCallback;
    onComplete?: CompleteCallback;
    onError?: ErrorCallback;
  } = {}): void {
    this.onProgress = onProgress || null;
    this.onComplete = onComplete || null;
    this.onError = onError || null;
  }

  async syncAll(): Promise<{
    success: boolean;
    synced?: number;
    failed?: number;
    raw?: unknown;
    error?: string;
  }> {
    if (this.isSyncing) {
      return { success: false, error: "Sync already in progress" };
    }

    this.isSyncing = true;

    try {
      const result = await syncAll({
        onProgress: (current, total, row) => {
          this.onProgress?.("mixed", current, total, row);
        },
      });

      if (result.aborted) {
        this.onError?.(result.abortReason || "Sync aborted");
        return {
          success: false,
          error: result.abortReason || "Sync aborted",
        };
      }

      const synced = result.overall.synced;
      const failed = result.overall.failed;

      this.onComplete?.(synced, failed);
      return { success: true, synced, failed, raw: result };
    } catch (err: any) {
      const message = err?.message || "Sync failed";
      this.onError?.(message);
      return { success: false, error: message };
    } finally {
      this.isSyncing = false;
    }
  }

  async syncAttendance(): Promise<SyncSummary> {
    return syncType("attendance");
  }
  async syncTickets(): Promise<SyncSummary> {
    return syncType("ticket");
  }
  async syncViolators(): Promise<SyncSummary> {
    return syncType("violator");
  }
  async syncVehicles(): Promise<SyncSummary> {
    return syncType("vehicle");
  }

  getIsSyncing(): boolean {
    return this.isSyncing;
  }

  resetSyncState(): void {
    this.isSyncing = false;
  }
}

export default new SyncService();
