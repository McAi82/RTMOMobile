// src/ml/modelPath.ts
import * as FileSystem from "expo-file-system/legacy";
import { Asset } from "expo-asset";

export const MODEL_VERSION = 1;

const CACHED_PREFIX = "mobilefacenet";
const CACHED_FILENAME = `${CACHED_PREFIX}_v${MODEL_VERSION}.tflite`;

const MIN_PLAUSIBLE_MODEL_BYTES = 1_000_000;

let resolvePromise: Promise<string> | null = null;
let cachedUri: string | null = null;

async function sizeOf(uri: string): Promise<number> {
    try {
        const info = await FileSystem.getInfoAsync(uri);
        return info.exists ? ((info as { size?: number }).size ?? 0) : 0;
    } catch {
        return 0;
    }
}

async function removeStaleModelFiles(): Promise<void> {
    try {
        const dir = FileSystem.documentDirectory;
        if (!dir) return;
        const names = await FileSystem.readDirectoryAsync(dir);
        await Promise.all(
            names
                .filter(
                    (n) =>
                        n.startsWith(CACHED_PREFIX) &&
                        n.endsWith(".tflite") &&
                        n !== CACHED_FILENAME,
                )
                .map((n) =>
                    FileSystem.deleteAsync(dir + n, { idempotent: true }).catch(() => { }),
                ),
        );
    } catch {
        // Best effort only.
    }
}

function finish(destUri: string): string {
    cachedUri = destUri;
    void removeStaleModelFiles();
    if (__DEV__) console.log("[modelPath] resolved model URI:", destUri);
    return destUri;
}

export function resolveModelUri(): Promise<string> {
    if (resolvePromise) return resolvePromise;

    resolvePromise = (async (): Promise<string> => {
        if (!FileSystem.documentDirectory) {
            throw new Error("[modelPath] FileSystem.documentDirectory is unavailable.");
        }
        const destUri = FileSystem.documentDirectory + CACHED_FILENAME;

        // 1. Fast path: a good copy for this MODEL_VERSION already exists.
        if ((await sizeOf(destUri)) >= MIN_PLAUSIBLE_MODEL_BYTES) {
            return finish(destUri);
        }

        // 2. Resolve the bundled asset.
        const asset = Asset.fromModule(
            require("../../assets/models/mobilefacenet.tflite"),
        );
        try {
            if (!asset.localUri) await asset.downloadAsync();
        } catch (e: unknown) {
            // Not fatal: embedded assets may be readable even if this fails.
            console.warn("[modelPath] asset.downloadAsync failed:", e);
        }

        const candidates = Array.from(
            new Set(
                [asset.localUri, asset.uri].filter(
                    (u): u is string => typeof u === "string" && u.length > 0,
                ),
            ),
        );
        if (candidates.length === 0) {
            throw new Error(
                "[modelPath] Asset.fromModule returned no URI. The tflite is not " +
                "registered with Metro (check metro.config.js assetExts) or the " +
                "bundle is stale (run: npx expo start --clear).",
            );
        }

        // 3. Copy from the first candidate that works.
        const failures: string[] = [];
        for (const source of candidates) {
            try {
                await FileSystem.deleteAsync(destUri, { idempotent: true });
                await FileSystem.copyAsync({ from: source, to: destUri });

                const size = await sizeOf(destUri);
                if (size >= MIN_PLAUSIBLE_MODEL_BYTES) return finish(destUri);

                failures.push(`${source}: copy too small (${size} bytes)`);
            } catch (e: unknown) {
                failures.push(`${source}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }

        await FileSystem.deleteAsync(destUri, { idempotent: true }).catch(() => { });
        throw new Error(
            `[modelPath] could not copy the bundled model. Tried: ${failures.join(" | ")}. ` +
            `Check that metro.config.js has "tflite" in assetExts, then restart Metro with ` +
            `--clear and rebuild the app.`,
        );
    })();

    // Clear the memo on failure so a later call can retry.
    resolvePromise.catch(() => {
        resolvePromise = null;
    });

    return resolvePromise;
}

export function getCachedModelUri(): string | null {
    return cachedUri;
}

resolveModelUri().catch(() => { });