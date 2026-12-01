// rtmo-mobile/src/services/VehicleBridge.ts
import type { Vehicle } from "../types/api";

type VehicleCallback = (vehicle: Vehicle) => void;

let callback: VehicleCallback | null = null;

export function setVehicleCallback(fn: VehicleCallback): void {
  // 🔧 FIX: warn on overwrite so leaks surface during dev
  if (callback) {
    console.warn(
      "[VehicleBridge] overwriting an existing callback — a previous " +
        "screen forgot to clear it on unmount.",
    );
  }
  callback = fn;
}

export function clearVehicleCallback(): void {
  callback = null;
}

export function fireVehicleCreated(vehicle: Vehicle): void {
  if (callback) {
    const fn = callback;
    callback = null; // one-shot
    fn(vehicle);
  }
}