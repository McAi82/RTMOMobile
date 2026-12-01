// rtmo-mobile/app/camera-capture.tsx
import React from "react";
import { useLocalSearchParams } from "expo-router";
import CameraCaptureScreen from "../src/screens/CameraCaptureScreen";

export default function CameraCapture() {
  const params = useLocalSearchParams<{
    type?: string;
    locationStr?: string;
    autoCapture?: string;
  }>();

  const type: "in" | "out" = params.type === "out" ? "out" : "in";
  const locationStr = params.locationStr ?? null;
  const autoCapture = params.autoCapture === "true";

  return (
    <CameraCaptureScreen
      type={type}
      locationStr={locationStr}
      autoCapture={autoCapture}
    />
  );
}