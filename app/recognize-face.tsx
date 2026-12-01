// rtmo-mobile/app/recognize-face.tsx
import React from "react";
import { useLocalSearchParams } from "expo-router";
import RecognizeFaceScreen from "../src/screens/RecognizeFaceScreen";

export default function RecognizeFace() {
  const params = useLocalSearchParams<{
    returnTo?: string;
    type?: string;
    locationStr?: string;
  }>();

  const type: "in" | "out" = params.type === "out" ? "out" : "in";

  return (
    <RecognizeFaceScreen
      returnTo={params.returnTo}
      type={type}
      locationStr={params.locationStr ?? ""}
    />
  );
}