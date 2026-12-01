// rtmo-mobile/src/components/QRCodeGenerator.tsx
//
// react-native-qrcode-svg does NOT expose a static `toDataURL()` function.
// It's a React component; to get base64 PNG data you must mount it and
// read the base64 off its ref via `ref.toDataURL(callback)`.
//
// This component renders one (invisible, off-screen) <QRCode/> and exposes
// a plain async function, `generateQRCodeBase64`, that any non-component
// module (like BluetoothService) can import and call directly.
//
// Mount <QRCodeGenerator /> ONCE near the root of your app (e.g. in App.tsx),
// alongside your other top-level providers. It renders nothing visible.

import React, { useRef, useCallback, useEffect, useState } from "react";
import { View, StyleSheet } from "react-native";
import QRCode from "react-native-qrcode-svg";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/**
 * The QRCode library's imperative handle. Only `toDataURL` is guaranteed;
 * everything else the library exposes at runtime is not part of our
 * contract here.
 */
export interface QRCodeRef {
  toDataURL: (callback: (data: string) => void) => void;
}

interface PendingJob {
  value: string;
  size: number;
  resolve: (base64: string) => void;
  reject: (err: Error) => void;
}

// ---------------------------------------------------------------------------
// Module-level queue and processor hook
//
// The queue and the "process next" pointer live at module scope so that
// generateQRCodeBase64 (a plain async function, not a hook) can push jobs
// and the mounted component can pull them off.
// ---------------------------------------------------------------------------

let pendingQueue: PendingJob[] = [];
let processNext: (() => void) | null = null;

/**
 * Generate a QR code as a raw base64 PNG string (no data URL prefix).
 *
 * Requires <QRCodeGenerator /> to be mounted somewhere in the tree —
 * typically once, near the app root. If it isn't mounted when this is
 * called, the promise rejects after `timeoutMs` with a descriptive error.
 */
export async function generateQRCodeBase64(
  value: string | number | null | undefined,
  size: number = 200,
  timeoutMs: number = 5000,
): Promise<string | null> {
  if (value == null || value === "") {
    console.warn("[QRCodeGenerator] No value provided");
    return null;
  }

  const stringValue = String(value);

  if (!processNext) {
    console.warn(
      "[QRCodeGenerator] generateQRCodeBase64 called but <QRCodeGenerator /> " +
        "is not mounted yet. Make sure it is rendered near your app root " +
        "(e.g. in App.tsx) BEFORE any code that prints a QR code runs.",
    );
  }

  return new Promise<string>((resolve, reject) => {
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(
        new Error(
          `QR code generation timed out after ${timeoutMs}ms — ` +
            `<QRCodeGenerator /> may not be mounted, or its ref never attached.`,
        ),
      );
    }, timeoutMs);

    pendingQueue.push({
      value: stringValue,
      size,
      resolve: (result: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      },
      reject: (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      },
    });

    if (processNext) processNext();
  });
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

const QRCodeGenerator: React.FC = () => {
  const svgRef = useRef<QRCodeRef | null>(null);
  const [job, setJob] = useState<PendingJob | null>(null);

  const runNext = useCallback((): void => {
    setJob((current) => {
      if (current) return current;
      const next = pendingQueue.shift();
      return next ?? null;
    });
  }, []);

  // Register ourselves as the queue processor on mount, deregister on unmount.
  useEffect(() => {
    processNext = runNext;
    if (pendingQueue.length > 0) runNext();
    return () => {
      processNext = null;
    };
  }, [runNext]);

  // When a job lands, wait a tick for the QRCode to render (so its ref
  // attaches), then grab the base64 out of it.
  useEffect(() => {
    if (!job) {
      if (pendingQueue.length > 0) runNext();
      return;
    }

    const timer = setTimeout(() => {
      if (!svgRef.current) {
        job.reject(new Error("QRCode ref not available"));
        setJob(null);
        return;
      }

      svgRef.current.toDataURL((base64: string) => {
        if (base64) {
          // Return just the base64 data without the data URL prefix.
          // The printer expects raw base64, not the full data URL.
          let rawBase64 = base64;

          if (base64.startsWith("data:image/png;base64,")) {
            rawBase64 = base64.replace("data:image/png;base64,", "");
          } else if (base64.startsWith("data:image/png;base64")) {
            rawBase64 = base64.replace("data:image/png;base64", "");
          }

          console.log("✅ QR Code generated, length:", rawBase64.length);
          job.resolve(rawBase64);
        } else {
          job.reject(new Error("QR Code generation returned empty data"));
        }
        setJob(null);
      });
    }, 100);

    return () => clearTimeout(timer);
  }, [job, runNext]);

  if (!job) return null;

  return (
    <View pointerEvents="none" style={styles.hidden}>
      <QRCode
        value={String(job.value)}
        size={job.size}
        color="black"
        backgroundColor="white"
        getRef={(c) => {
          svgRef.current = c as QRCodeRef | null;
        }}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  hidden: {
    position: "absolute",
    top: -9999,
    left: -9999,
  },
});

export default QRCodeGenerator;
