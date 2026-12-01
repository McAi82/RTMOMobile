// rtmo-mobile/src/types/face.ts

export type FacePose = "front" | "left" | "right";

export interface RegisteredFace {
  id: string;
  name: string;
  embedding: Float32Array;
  createdAt: number;
}

export interface MatchResult {
  face: RegisteredFace;
  similarity: number;
}

export type FaceMatch = MatchResult | null;

export interface FaceRegistrationResult {
  success: boolean;
  message?: string;
  confidence?: number;
  encoding?: number[] | null;
  quality?: {
    score: number;
    tip?: string;
    factors?: Record<string, unknown>;
  };
  tip?: string;
}