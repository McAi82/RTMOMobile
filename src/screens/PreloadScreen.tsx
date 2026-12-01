// rtmo-mobile/src/screens/PreloadScreen.tsx
import React, { useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, Animated } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import PrefetchService, {
  type PrefetchProgress,
} from "../services/PrefetchService";

const NAVY = "#16233F";
const YELLOW = "#FFC72C";
const MUTED = "#B4BED4";
const GREEN = "#2FB36B";
const RED = "#E5483A";

interface Props {
  onDone: (p: PrefetchProgress) => void;
}

export default function PreloadScreen({ onDone }: Props) {
  const [progress, setProgress] = useState<PrefetchProgress>({
    percent: 0,
    stepIndex: 0,
    stepTotal: 7,
    currentLabel: "Starting…",
    results: [],
    done: false,
    skipped: false,
    aborted: false,
  });
  const widthAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const ac = new AbortController();

    PrefetchService.prefetchAll({
      signal: ac.signal,
      onProgress: (p) => {
        setProgress(p);
        Animated.timing(widthAnim, {
          toValue: p.percent,
          duration: 250,
          useNativeDriver: false,
        }).start();
      },
    }).then((final) => {
      // Give the bar a beat to reach 100% before handing off.
      setTimeout(() => onDone(final), 300);
    });

    return () => ac.abort();
  }, []);

  const failed = progress.results.filter((r) => !r.ok).length;

  return (
    <View style={styles.root}>
      <View style={styles.iconWrap}>
        <Ionicons name="cloud-download-outline" size={40} color={YELLOW} />
      </View>

      <Text style={styles.title}>Preparing your workspace</Text>
      <Text style={styles.subtitle}>Syncing with the server…</Text>

      <View style={styles.barTrack}>
        <Animated.View
          style={[
            styles.barFill,
            {
              width: widthAnim.interpolate({
                inputRange: [0, 100],
                outputRange: ["0%", "100%"],
              }),
            },
          ]}
        />
      </View>

      <View style={styles.progressRow}>
        <Text style={styles.currentLabel} numberOfLines={1}>
          {progress.currentLabel}
        </Text>
        <Text style={styles.percentText}>{progress.percent}%</Text>
      </View>

      <Text style={styles.stepText}>
        Step {Math.min(progress.stepIndex + 1, progress.stepTotal)} of{" "}
        {progress.stepTotal}
        {failed > 0 ? `  ·  ${failed} failed` : ""}
      </Text>

      <View style={styles.stepList}>
        {progress.results.map((r) => (
          <View key={r.key} style={styles.stepRow}>
            <Ionicons
              name={r.ok ? "checkmark-circle" : "alert-circle"}
              size={16}
              color={r.ok ? GREEN : RED}
            />
            <Text style={styles.stepLabel} numberOfLines={1}>
              {r.label}
              {r.ok && r.count > 0 ? `  ·  ${r.count}` : ""}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: NAVY,
    justifyContent: "center",
    paddingHorizontal: 28,
  },
  iconWrap: {
    alignSelf: "center",
    width: 88,
    height: 88,
    borderRadius: 44,
    backgroundColor: "rgba(255,255,255,0.08)",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 24,
  },
  title: {
    color: "#ffffff",
    fontSize: 22,
    fontWeight: "800",
    textAlign: "center",
    marginBottom: 6,
  },
  subtitle: {
    color: MUTED,
    fontSize: 14,
    textAlign: "center",
    marginBottom: 30,
  },
  barTrack: {
    height: 8,
    borderRadius: 4,
    backgroundColor: "rgba(255,255,255,0.12)",
    overflow: "hidden",
  },
  barFill: { height: "100%", backgroundColor: YELLOW, borderRadius: 4 },
  progressRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 12,
  },
  currentLabel: { color: "#ffffff", fontSize: 13, flex: 1, marginRight: 12 },
  percentText: { color: YELLOW, fontSize: 13, fontWeight: "800" },
  stepText: { color: MUTED, fontSize: 11, marginTop: 4 },
  stepList: { marginTop: 24, gap: 8 },
  stepRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  stepLabel: { color: MUTED, fontSize: 12, flex: 1 },
});