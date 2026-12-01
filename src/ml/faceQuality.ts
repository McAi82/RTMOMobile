// src/ml/faceQuality.ts

export type QualityReason = "too_dark" | "too_bright" | "blurry";

export interface CropQuality {
  ok: boolean;
  reason: QualityReason | null;
  /** Mean luma, 0..255. */
  brightness: number;
  /** Variance of the Laplacian of the luma channel. Higher = sharper. */
  sharpness: number;
}

export const FACE_QUALITY_CONFIG = {
  enabled: true,
  minBrightness: 45,
  maxBrightness: 220,
  minSharpness: 20,
};

export function assessCropQuality(rgb: Uint8Array, size: number): CropQuality {
  const n = size * size;
  if (rgb.length !== n * 3) {
    throw new Error(
      `[faceQuality] expected ${n * 3} values, got ${rgb.length}`,
    );
  }

  const luma = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const j = i * 3;
    const y = 0.299 * rgb[j] + 0.587 * rgb[j + 1] + 0.114 * rgb[j + 2];
    luma[i] = y;
    sum += y;
  }
  const brightness = sum / n;

  // Variance of the 4-neighbour Laplacian over the interior pixels.
  let lapSum = 0;
  let lapSumSq = 0;
  let count = 0;
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      const i = y * size + x;
      const lap =
        4 * luma[i] - luma[i - 1] - luma[i + 1] - luma[i - size] - luma[i + size];
      lapSum += lap;
      lapSumSq += lap * lap;
      count++;
    }
  }
  const mean = lapSum / count;
  const sharpness = lapSumSq / count - mean * mean;

  if (!FACE_QUALITY_CONFIG.enabled) {
    return { ok: true, reason: null, brightness, sharpness };
  }

  let reason: QualityReason | null = null;
  if (brightness < FACE_QUALITY_CONFIG.minBrightness) reason = "too_dark";
  else if (brightness > FACE_QUALITY_CONFIG.maxBrightness) reason = "too_bright";
  else if (sharpness < FACE_QUALITY_CONFIG.minSharpness) reason = "blurry";

  return { ok: reason === null, reason, brightness, sharpness };
}