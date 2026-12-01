// rtmo-mobile/src/ml/faceAlignment.ts

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Landmarks {
  leftEye?: { x: number; y: number };
  rightEye?: { x: number; y: number };
  noseBase?: { x: number; y: number };
  mouthLeft?: { x: number; y: number };
  mouthRight?: { x: number; y: number };
}

export interface EyePoints {
  leftEye: { x: number; y: number };
  rightEye: { x: number; y: number };
}

/* ------------------------------------------------------------------ */
/* Configuration                                                       */
/* ------------------------------------------------------------------ */

export const FACE_CROP_CONFIG = {
  /** Side of the square crop relative to the larger detector-box side. */
  boxPadding: 1.35,

  /**
   * Orientation of the resizer's pixel buffer.
   *
   * false = row 0 of the buffer is the TOP of the picture (normal).
   * true  = row 0 is the BOTTOM of the picture (some resizers do this).
   *         CONFIRMED on the test phone: with false the registration preview
   *         showed heads at the bottom / upside-down, so this is true.
   *
   * The crop is ALWAYS written upright (top row of the crop = top of the
   * face), whichever way the buffer is stored. The old `flipVertical` flag
   * flipped the OUTPUT but not the sampling window, which only works if both
   * the face position and the pixels happen to be mirrored in just the right
   * way; it most likely produced upside-down crops. MobileFaceNet needs
   * upright faces.
   *
   * HOW TO CHECK: register once (a dev build shows the captured crops under
   * the progress dots, and the saved images on the server show the same
   * thing). Faces must be upright and centred. If they are upside-down or
   * the face sits in the wrong part of the crop, flip this to true.
   *
   * Changing it changes every embedding, so users must re-register.
   */
  bufferBottomUp: true,

  /**
   * Eye-based similarity alignment (rotation + scale + translation to the
   * ArcFace reference eye positions). This is what MobileFaceNet was trained
   * on, and is the single biggest accuracy gain for the front pose.
   * Requires detector runLandmarks (wired automatically from this flag).
   *
   * Switching this on changes every embedding: users must re-register.
   */
  useLandmarkAlignment: true,

  /**
   * Eye alignment is only trustworthy for near-frontal faces. Kept just
   * under the left/right pose ranges (20 deg) so a pose never straddles the
   * boundary between aligned and box crops.
   */
  maxAlignYawDeg: 18,

  /**
   * Keep the crop window inside the real picture (the part of the buffer
   * that is not letterbox padding) so no black bars reach the model. If the
   * padded box is larger than the picture the window is shrunk to fit, and
   * if it hangs over an edge it is shifted back inside.
   */
  clampToPicture: true,

  /**
   * Log the crop geometry whenever the window had to be shifted/shrunk, plus
   * a random sample of normal crops. Only for investigating crop problems.
   */
  debugGeometry: false,
  debugLogRate: 0.15,
};

// ArcFace reference eye positions for a 112x112 aligned face.
const REF_IMG_LEFT_EYE_X = 38.2946;
const REF_IMG_LEFT_EYE_Y = 51.6963;
const REF_IMG_RIGHT_EYE_X = 73.5318;
const REF_IMG_RIGHT_EYE_Y = 51.5014;
const REF_SIZE = 112;

/* ------------------------------------------------------------------ */
/* Landmark extraction                                                 */
/* ------------------------------------------------------------------ */

interface LandmarkPoint {
  x: number;
  y: number;
}

/**
 * Returns the two eye centres when alignment is enabled, the face is
 * near-frontal, and the detector supplied both plausible points. Otherwise
 * null, and the caller falls back to the padded box crop.
 *
 * Which eye is which does not matter: cropFaceToUint8 orders them by their
 * x position, so a mirrored front camera cannot rotate the face by 180 deg.
 */
export function extractEyePoints(
  face: { landmarks?: unknown; bounds?: BoundingBox },
  yawDeg: number,
): EyePoints | null {
  "worklet";
  if (!FACE_CROP_CONFIG.useLandmarkAlignment) return null;
  if (Math.abs(yawDeg) > FACE_CROP_CONFIG.maxAlignYawDeg) return null;

  const lm = face.landmarks as
    | Record<string, LandmarkPoint | undefined>
    | undefined;
  if (!lm) return null;

  const left = lm.LEFT_EYE ?? lm.leftEye;
  const right = lm.RIGHT_EYE ?? lm.rightEye;
  if (!left || !right) return null;
  if (
    !Number.isFinite(left.x) ||
    !Number.isFinite(left.y) ||
    !Number.isFinite(right.x) ||
    !Number.isFinite(right.y)
  ) {
    return null;
  }

  const dx = right.x - left.x;
  const dy = right.y - left.y;
  // Eyes on top of each other means the landmarks are unusable.
  if (Math.hypot(dx, dy) < 8) return null;
  // Eye line tilted more than ~35 deg from horizontal is not a normal face.
  if (Math.abs(dy) > Math.abs(dx) * 0.7) return null;

  // Both eyes must sit inside the detector box (plus a margin).
  const b = face.bounds;
  if (b) {
    const mx = b.width * 0.25;
    const my = b.height * 0.25;
    if (
      left.x < b.x - mx ||
      left.x > b.x + b.width + mx ||
      left.y < b.y - my ||
      left.y > b.y + b.height + my ||
      right.x < b.x - mx ||
      right.x > b.x + b.width + mx ||
      right.y < b.y - my ||
      right.y > b.y + b.height + my
    ) {
      return null;
    }
  }

  return { leftEye: left, rightEye: right };
}

/* ------------------------------------------------------------------ */
/* Cropping                                                            */
/* ------------------------------------------------------------------ */

/**
 * Crop a square, UPRIGHT face image of outSize x outSize from a tightly
 * packed RGB buffer using bilinear sampling.
 *
 * Coordinates arrive in DETECTOR-FRAME pixels (frameW x frameH, y pointing
 * down). The resizer runs with scaleMode "contain", so the frame is scaled
 * uniformly by min(bufW/frameW, bufH/frameH) and centred (letterboxed).
 *
 * All geometry is computed in "picture space" (y down). Only at the very end
 * is a picture row converted to a buffer row, which is where
 * FACE_CROP_CONFIG.bufferBottomUp matters.
 */
export function cropFaceToUint8(
  buf: Uint8Array,
  bufW: number,
  bufH: number,
  frameW: number,
  frameH: number,
  box: { x: number; y: number; width: number; height: number },
  eyes: EyePoints | null,
  outSize: number,
): Uint8Array {
  "worklet";
  const out = new Uint8Array(outSize * outSize * 3);

  const scale = Math.min(bufW / frameW, bufH / frameH);
  const offX = (bufW - frameW * scale) / 2;
  const offY = (bufH - frameH * scale) / 2;

  // The real picture inside the letterboxed buffer. Anything outside this
  // rectangle is padding (black) and must never be sampled.
  const picW = frameW * scale;
  const picH = frameH * scale;
  const picL = offX;
  const picT = offY;
  const picR = offX + picW;
  const picB = offY + picH;

  // Debug bookkeeping (filled by the box-crop branch below).
  let dbgSide = 0;
  let dbgUsedSide = 0;
  let dbgShiftX = 0;
  let dbgShiftY = 0;
  let dbgCx = 0;
  let dbgCy = 0;

  // Similarity transform from output pixel space to picture space:
  //   srcX = a*x - b*y + tx,   srcY = b*x + a*y + ty
  let a: number;
  let b: number;
  let tx: number;
  let ty: number;

  if (eyes) {
    const k = outSize / REF_SIZE;

    // Order the eyes by image x so the face can never be rotated by 180 deg
    // if the detector's left/right labels are mirrored.
    const first = eyes.leftEye.x <= eyes.rightEye.x ? eyes.leftEye : eyes.rightEye;
    const second = eyes.leftEye.x <= eyes.rightEye.x ? eyes.rightEye : eyes.leftEye;

    const p1x = first.x * scale + offX;
    const p1y = first.y * scale + offY;
    const p2x = second.x * scale + offX;
    const p2y = second.y * scale + offY;

    const r1x = REF_IMG_LEFT_EYE_X * k;
    const r1y = REF_IMG_LEFT_EYE_Y * k;
    const r2x = REF_IMG_RIGHT_EYE_X * k;
    const r2y = REF_IMG_RIGHT_EYE_Y * k;

    const dRx = r2x - r1x;
    const dRy = r2y - r1y;
    const dPx = p2x - p1x;
    const dPy = p2y - p1y;
    const den = dRx * dRx + dRy * dRy;

    a = (dPx * dRx + dPy * dRy) / den;
    b = (dPy * dRx - dPx * dRy) / den;
    tx = p1x - (a * r1x - b * r1y);
    ty = p1y - (b * r1x + a * r1y);
  } else {
    const bw = box.width * scale;
    const bh = box.height * scale;
    const cx = box.x * scale + offX + bw / 2;
    const cy = box.y * scale + offY + bh / 2;
    const wantedSide = Math.max(bw, bh) * FACE_CROP_CONFIG.boxPadding;
    let side = wantedSide;
    let left = cx - side / 2;
    let top = cy - side / 2;

    if (FACE_CROP_CONFIG.clampToPicture) {
      // Shrink if the window is bigger than the picture, then shift it back
      // inside so it never covers letterbox padding.
      side = Math.min(side, picW, picH);
      const maxLeft = picR - side;
      const maxTop = picB - side;
      const wantedLeft = cx - side / 2;
      const wantedTop = cy - side / 2;
      left = Math.min(maxLeft, Math.max(picL, wantedLeft));
      top = Math.min(maxTop, Math.max(picT, wantedTop));
      dbgShiftX = left - wantedLeft;
      dbgShiftY = top - wantedTop;
    }

    dbgSide = wantedSide;
    dbgUsedSide = side;
    dbgCx = cx;
    dbgCy = cy;

    a = side / outSize;
    b = 0;
    tx = left;
    ty = top;
  }

  // Clamp samples to the picture, not the whole buffer, so anything that
  // falls outside repeats the nearest picture pixel instead of black padding.
  // (Picture-space rows; converted to buffer rows when reading.)
  let minX = 0;
  let minY = 0;
  let maxX = bufW - 1;
  let maxY = bufH - 1;
  if (FACE_CROP_CONFIG.clampToPicture) {
    const cMinX = Math.ceil(picL);
    const cMinY = Math.ceil(picT);
    const cMaxX = Math.min(bufW - 1, Math.floor(picR) - 1);
    const cMaxY = Math.min(bufH - 1, Math.floor(picB) - 1);
    if (cMaxX > cMinX && cMaxY > cMinY) {
      minX = Math.max(0, cMinX);
      minY = Math.max(0, cMinY);
      maxX = cMaxX;
      maxY = cMaxY;
    }
  }
  const bottomUp = FACE_CROP_CONFIG.bufferBottomUp;

  for (let oy = 0; oy < outSize; oy++) {
    const v = oy + 0.5;

    for (let ox = 0; ox < outSize; ox++) {
      const u = ox + 0.5;
      const px = a * u - b * v + tx - 0.5;
      const py = b * u + a * v + ty - 0.5;

      const fx0 = Math.floor(px);
      const fy0 = Math.floor(py);
      const wx = px - fx0;
      const wy = py - fy0;

      const x0 = Math.min(maxX, Math.max(minX, fx0));
      const x1 = Math.min(maxX, Math.max(minX, fx0 + 1));
      const y0 = Math.min(maxY, Math.max(minY, fy0));
      const y1 = Math.min(maxY, Math.max(minY, fy0 + 1));

      // Picture row -> buffer row.
      const r0 = bottomUp ? bufH - 1 - y0 : y0;
      const r1 = bottomUp ? bufH - 1 - y1 : y1;

      const i00 = (r0 * bufW + x0) * 3;
      const i10 = (r0 * bufW + x1) * 3;
      const i01 = (r1 * bufW + x0) * 3;
      const i11 = (r1 * bufW + x1) * 3;
      const dst = (oy * outSize + ox) * 3;

      for (let c = 0; c < 3; c++) {
        const topRow = buf[i00 + c] * (1 - wx) + buf[i10 + c] * wx;
        const bottomRow = buf[i01 + c] * (1 - wx) + buf[i11 + c] * wx;
        out[dst + c] = Math.round(topRow * (1 - wy) + bottomRow * wy);
      }
    }
  }

  if (FACE_CROP_CONFIG.debugGeometry && !eyes) {
    const moved =
      Math.abs(dbgShiftX) > 0.5 ||
      Math.abs(dbgShiftY) > 0.5 ||
      dbgUsedSide < dbgSide - 0.5;
    if (moved || Math.random() < FACE_CROP_CONFIG.debugLogRate) {
      const r = (n: number) => Math.round(n * 10) / 10;
      console.log(
        `[CROP] ${moved ? "ADJUSTED" : "ok"} ` +
          `frame=${frameW}x${frameH} buf=${bufW}x${bufH} ` +
          `scale=${r(scale)} pic=[${r(picL)},${r(picT)}..${r(picR)},${r(picB)}] ` +
          `box=(${r(box.x)},${r(box.y)},${r(box.width)}x${r(box.height)}) ` +
          `center=(${r(dbgCx)},${r(dbgCy)}) side=${r(dbgSide)}->${r(dbgUsedSide)} ` +
          `shift=(${r(dbgShiftX)},${r(dbgShiftY)})`,
      );
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Legacy helpers                                                      */
/* ------------------------------------------------------------------ */

const MODEL_INPUT_SIZE = 112;

/** @deprecated Not used by the live pipeline. Kept for external callers. */
export function padBoundingBox(
  box: BoundingBox,
  frameWidth: number,
  frameHeight: number,
  paddingRatio = 0.2,
): BoundingBox {
  const padX = box.width * paddingRatio;
  const padY = box.height * paddingRatio;

  const x = Math.max(0, box.x - padX / 2);
  const y = Math.max(0, box.y - padY / 2);
  const width = Math.min(frameWidth - x, box.width + padX);
  const height = Math.min(frameHeight - y, box.height + padY);

  return { x, y, width, height };
}

/** @deprecated Not used by the live pipeline. Kept for external callers. */
export function getCropRegion(
  box: BoundingBox,
  frameWidth: number,
  frameHeight: number,
): { x: number; y: number; size: number; targetSize: number } {
  const padded = padBoundingBox(box, frameWidth, frameHeight);
  const side = Math.max(padded.width, padded.height);
  const cx = padded.x + padded.width / 2;
  const cy = padded.y + padded.height / 2;

  let x = cx - side / 2;
  let y = cy - side / 2;
  x = Math.max(0, Math.min(x, frameWidth - side));
  y = Math.max(0, Math.min(y, frameHeight - side));

  return { x, y, size: side, targetSize: MODEL_INPUT_SIZE };
}

/** @deprecated Not used by the live pipeline. Kept for external callers. */
export function computeEyeLevelAngle(landmarks: Landmarks): number {
  if (!landmarks.leftEye || !landmarks.rightEye) return 0;
  const dy = landmarks.rightEye.y - landmarks.leftEye.y;
  const dx = landmarks.rightEye.x - landmarks.leftEye.x;
  return Math.atan2(dy, dx) * (180 / Math.PI);
}