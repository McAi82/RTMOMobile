// rtmo-mobile/src/ml/faceEmbedding.ts
import { Platform } from "react-native";
import {
  loadTensorflowModel,
  type TensorflowModel,
} from "react-native-fast-tflite";
import { resolveModelUri } from "./modelPath";

const INPUT_SIZE = 112;
const EMBEDDING_SIZE = 192;
const EXPECTED_INPUT_VALUES = INPUT_SIZE * INPUT_SIZE * 3; // 37632

type PreprocessMode = "neg1_1" | "0_1" | "raw_uint8";

const PREPROCESS_MODE: PreprocessMode = "neg1_1";

let modelPromise: Promise<TensorflowModel> | null = null;

interface TensorInfo {
  dataType?: string;
  shape?: number[];
}

function assertModelIO(model: TensorflowModel): void {
  const m = model as unknown as { inputs?: TensorInfo[]; outputs?: TensorInfo[] };
  const inp = m.inputs?.[0];
  const out = m.outputs?.[0];

  if (__DEV__) {
    console.log("[FE] model inputs :", JSON.stringify(m.inputs));
    console.log("[FE] model outputs:", JSON.stringify(m.outputs));
  }

  const wantInput = PREPROCESS_MODE === "raw_uint8" ? "uint8" : "float32";
  if (inp?.dataType && inp.dataType !== wantInput) {
    throw new Error(
      `[FE] model input dataType is "${inp.dataType}" but PREPROCESS_MODE ` +
      `"${PREPROCESS_MODE}" feeds ${wantInput}.`,
    );
  }
  if (out?.dataType && out.dataType !== "float32") {
    throw new Error(
      `[FE] model output dataType is "${out.dataType}"; expected float32.`,
    );
  }
  if (inp?.shape && inp.shape.length > 0) {
    const total = inp.shape.reduce((a, b) => a * b, 1);
    if (total !== EXPECTED_INPUT_VALUES) {
      throw new Error(
        `[FE] model input shape [${inp.shape.join(",")}] holds ${total} values; ` +
        `expected ${EXPECTED_INPUT_VALUES} (1x112x112x3).`,
      );
    }
  }
  if (out?.shape && out.shape.length > 0) {
    const total = out.shape.reduce((a, b) => a * b, 1);
    if (total !== EMBEDDING_SIZE) {
      throw new Error(
        `[FE] model output shape [${out.shape.join(",")}] holds ${total} values; ` +
        `expected ${EMBEDDING_SIZE}.`,
      );
    }
  }
}

/**
 * Set to false to force CPU everywhere (useful for A/B timing).
 * The hardware delegates also need the config plugin options in app.json
 * (enableCoreMLDelegate / enableAndroidGpuLibraries) and a native rebuild;
 * without them the load fails and we fall back to CPU automatically.
 */
const USE_HARDWARE_DELEGATE = false;

type Delegates = NonNullable<Parameters<typeof loadTensorflowModel>[1]>;

const ACCELERATED: Delegates = (
  !USE_HARDWARE_DELEGATE
    ? []
    : Platform.OS === "ios"
      ? ["core-ml"]
      : Platform.OS === "android"
        ? ["android-gpu"]
        : []
) as Delegates;

/** Which delegate the loaded model actually uses (for logging/diagnostics). */
export let activeDelegate: string = "cpu";

/**
 * Load the model once with the given delegates.
 *
 * Primary path : modelPath.resolveModelUri() copies the asset to the
 *                document directory and returns a file:// URI.
 * Fallback path: pass the `require()`d asset straight to the library.
 */
async function loadOnce(delegates: Delegates): Promise<TensorflowModel> {
  let model: TensorflowModel;

  try {
    const uri = await resolveModelUri();
    if (!uri.startsWith("file://") && !uri.startsWith("http")) {
      throw new Error(`resolveModelUri returned a non-URL path: "${uri}"`);
    }
    if (__DEV__) console.log("[FE] loading TFLite model from:", uri);
    model = await loadTensorflowModel({ url: uri }, delegates);
  } catch (primaryErr: unknown) {
    const primaryMsg =
      primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
    console.warn("[FE] file:// load failed, trying direct asset load:", primaryMsg);
    try {
      model = await loadTensorflowModel(
        require("../../assets/models/mobilefacenet.tflite"),
        delegates,
      );
    } catch (fallbackErr: unknown) {
      const fallbackMsg =
        fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
      throw new Error(
        `[FE] model load failed. file:// path: ${primaryMsg} | ` +
          `direct asset: ${fallbackMsg}`,
      );
    }
  }

  assertModelIO(model);
  await warmUp(model);
  return model;
}

/**
 * One dummy inference right after loading. It proves the delegate really
 * runs this model (some devices load a GPU delegate but fail at run time)
 * and pays the one-time initialisation cost before the first real face.
 */
async function warmUp(model: TensorflowModel): Promise<void> {
  const zeros =
    PREPROCESS_MODE === "raw_uint8"
      ? new Uint8Array(EXPECTED_INPUT_VALUES)
      : new Float32Array(EXPECTED_INPUT_VALUES);
  const t0 = Date.now();
  const outs = await model.run([zeros.buffer as ArrayBuffer]);
  const out = outs[0] as { byteLength?: number } | undefined;
  if (!out || out.byteLength !== EMBEDDING_SIZE * 4) {
    throw new Error(
      `[FE] warm-up output has ${out?.byteLength} bytes, ` +
        `expected ${EMBEDDING_SIZE * 4}`,
    );
  }
  if (__DEV__) console.log(`[FE] warm-up inference ${Date.now() - t0}ms`);
}

export function getModel(): Promise<TensorflowModel> {
  if (!modelPromise) {
    modelPromise = (async (): Promise<TensorflowModel> => {
      if (ACCELERATED.length > 0) {
        try {
          const accelerated = await loadOnce(ACCELERATED);
          activeDelegate = String(ACCELERATED[0]);
          console.log(`[FE] using delegate: ${activeDelegate}`);
          return accelerated;
        } catch (e: unknown) {
          console.warn(
            "[FE] hardware delegate failed, falling back to CPU:",
            e instanceof Error ? e.message : String(e),
          );
        }
      }
      const cpu = await loadOnce([] as unknown as Delegates);
      activeDelegate = "cpu";
      console.log("[FE] using delegate: cpu");
      return cpu;
    })();

    modelPromise.catch((e: unknown) => {
      console.error("[FE] model load FAILED:", e);
      // Clear the memo so a later call can retry.
      modelPromise = null;
    });
  }
  return modelPromise;
}

export function preprocess(rgbUint8: Uint8Array): Float32Array | Uint8Array {
  if (!rgbUint8 || rgbUint8.length !== EXPECTED_INPUT_VALUES) {
    throw new Error(
      `[preprocess] expected ${EXPECTED_INPUT_VALUES} values, got ${rgbUint8?.length}`,
    );
  }

  if (PREPROCESS_MODE === "raw_uint8") {
    return new Uint8Array(rgbUint8);
  }

  const out = new Float32Array(rgbUint8.length);
  if (PREPROCESS_MODE === "neg1_1") {
    for (let i = 0; i < rgbUint8.length; i++) {
      out[i] = (rgbUint8[i] - 127.5) / 127.5;
    }
  } else {
    for (let i = 0; i < rgbUint8.length; i++) {
      out[i] = rgbUint8[i] / 255;
    }
  }
  return out;
}

export async function embedFace(
  preprocessed: Float32Array | Uint8Array,
): Promise<Float32Array> {
  const model = await getModel();

  // One copy into a standalone ArrayBuffer (respects byteOffset/byteLength).
  const buf = preprocessed.buffer.slice(
    preprocessed.byteOffset,
    preprocessed.byteOffset + preprocessed.byteLength,
  ) as ArrayBuffer;

  // Async inference: runSync would block the JS thread for the whole pass.
  const outputs = await model.run([buf]);

  const out = outputs[0];
  if (!out || (out as { byteLength?: number }).byteLength === 0) {
    throw new Error("Model returned empty output");
  }

  const raw = new Float32Array(out as ArrayBuffer);
  if (raw.length !== EMBEDDING_SIZE) {
    throw new Error(`Model output length ${raw.length} !== ${EMBEDDING_SIZE}`);
  }

  let sumSq = 0;
  for (let i = 0; i < raw.length; i++) {
    const v = raw[i];
    if (!Number.isFinite(v)) {
      throw new Error("Degenerate embedding: non-finite value.");
    }
    sumSq += v * v;
  }
  if (sumSq <= 1e-8) {
    throw new Error("Degenerate embedding: zero vector. Check preprocessing.");
  }

  const normalized = l2Normalize(raw);
  if (__DEV__) {
    // Parity check: run the same saved crop through a reference model
    // (Python / ONNX) and compare these first values. They should agree to
    // ~3 decimals; if not, preprocessing or the model conversion is off.
    console.log(`[FE] embedding fp ${embeddingFingerprint(normalized)}`);
  }
  return normalized;
}

/** First few components of an embedding, for comparing against a reference. */
export function embeddingFingerprint(vec: Float32Array, n = 6): string {
  const parts: string[] = [];
  for (let i = 0; i < Math.min(n, vec.length); i++) {
    parts.push(vec[i].toFixed(4));
  }
  return `[${parts.join(", ")}]`;
}

export function l2Normalize(vec: Float32Array): Float32Array {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i] * vec[i];

  if (!Number.isFinite(sumSq) || sumSq <= 0) {
    throw new Error("l2Normalize: degenerate vector");
  }

  const norm = Math.sqrt(sumSq);
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] / norm;
  return out;
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) {
    console.warn(
      `[FE] cosineSimilarity: length mismatch ${a.length} vs ${b.length}`,
    );
    return 0;
  }
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

export const FACE_EMBEDDING_CONFIG = {
  inputSize: INPUT_SIZE,
  embeddingSize: EMBEDDING_SIZE,
};