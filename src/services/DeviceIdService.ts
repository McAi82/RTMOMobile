// rtmo-mobile/src/services/DeviceIdService.ts
//
// Generates a stable per-install UUID and stores it in SecureStore.
// The same ID is sent with every Mobilelogin / DeviceSwitch request.
//
// iOS: SecureStore persists across uninstalls (Keychain). The user
//      keeps the same device ID even after reinstalling.
// Android: SecureStore does NOT persist across uninstalls (Keystore
//      is wiped). The user gets a new ID on reinstall, which is
//      treated as a device switch by the server.

import * as SecureStore from "expo-secure-store";

const DEVICE_ID_KEY = "rtmo_device_id";

// iOS Keychain + Android Keystore, no biometric gate — we just want
// a stable string that survives restarts.
const STORE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  requireAuthentication: false,
};

/**
 * Minimal RFC4122 v4 UUID. Avoids pulling in `uuid` just for this.
 */
function generateUuid(): string {
  const hex = (n: number) => n.toString(16).padStart(2, "0");
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
  // Set version (4) and variant (10xx).
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return (
    hex(bytes[0]) + hex(bytes[1]) + hex(bytes[2]) + hex(bytes[3]) + "-" +
    hex(bytes[4]) + hex(bytes[5]) + "-" +
    hex(bytes[6]) + hex(bytes[7]) + "-" +
    hex(bytes[8]) + hex(bytes[9]) + "-" +
    hex(bytes[10]) + hex(bytes[11]) + hex(bytes[12]) + hex(bytes[13]) +
    hex(bytes[14]) + hex(bytes[15])
  );
}

let cachedDeviceId: string | null = null;

/**
 * Returns the device ID, generating and persisting one on first call.
 * Safe to call from anywhere — the result is memoized in memory after
 * the first successful read.
 */
export async function getDeviceId(): Promise<string> {
  if (cachedDeviceId) return cachedDeviceId;

  try {
    const existing = await SecureStore.getItemAsync(
      DEVICE_ID_KEY,
      STORE_OPTIONS,
    );
    if (existing && existing.length > 0) {
      cachedDeviceId = existing;
      return existing;
    }
  } catch (err) {
    console.warn("[DeviceId] read failed, generating new:", err);
  }

  const fresh = generateUuid();
  try {
    await SecureStore.setItemAsync(DEVICE_ID_KEY, fresh, STORE_OPTIONS);
  } catch (err) {
    console.warn("[DeviceId] persist failed, using in-memory only:", err);
  }

  cachedDeviceId = fresh;
  return fresh;
}

/**
 * Dev helper — wipes the stored device ID. The next getDeviceId()
 * call will generate a fresh one, which the server will see as a
 * brand-new device.
 */
export async function resetDeviceId(): Promise<void> {
  cachedDeviceId = null;
  try {
    await SecureStore.deleteItemAsync(DEVICE_ID_KEY);
  } catch {
    /* ignore */
  }
}