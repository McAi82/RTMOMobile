// rtmo-mobile/src/screens/LoadingScreen.tsx
//
// Full-screen loading / splash state. Purely presentational: it holds no
// auth or navigation logic, so whatever decides when to show it (auth
// bootstrap, session restore, etc.) keeps working as before.
//
// Visual design matches the redesigned screens: navy + yellow, rounded
// logo chip with a spinning yellow ring.
import React, { useEffect, useRef } from "react";
import { View, Text, StyleSheet, Image, Animated, Easing, StatusBar } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

const rtmoLogo = require("../../assets/rtmo-logo.png");

const NAVY = "#16233F";
const YELLOW = "#FFC72C";

interface LoadingScreenProps {
  /** Short status line under the wordmark. */
  message?: string;
}

const RING = 124;

const LoadingScreen: React.FC<LoadingScreenProps> = ({
  message = "Loading…",
}) => {
  const insets = useSafeAreaInsets();
  const spin = useRef(new Animated.Value(0)).current;
  const fade = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(spin, {
        toValue: 1,
        duration: 1100,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();

    Animated.timing(fade, {
      toValue: 1,
      duration: 350,
      useNativeDriver: true,
    }).start();

    return () => loop.stop();
  }, [spin, fade]);

  const rotate = spin.interpolate({
    inputRange: [0, 1],
    outputRange: ["0deg", "360deg"],
  });

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor={NAVY} />

      <Animated.View style={[styles.center, { opacity: fade }]}>
        <View style={styles.logoWrap}>
          <View style={styles.ringTrack} />
          <Animated.View
            style={[styles.ringArc, { transform: [{ rotate }] }]}
          />
          <View style={styles.logoChip}>
            <Image
              source={rtmoLogo}
              style={styles.logoImage}
              resizeMode="contain"
            />
          </View>
        </View>

        <Text style={styles.wordmark}>RTMO</Text>
        <Text style={styles.subtitle}>
          Road Traffic Management Office
        </Text>

        <Text style={styles.message}>{message}</Text>
      </Animated.View>

      <Text style={[styles.footer, { paddingBottom: insets.bottom + 20 }]}>
        Opol Misamis Oriental
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: NAVY,
    alignItems: "center",
    justifyContent: "center",
  },
  center: { alignItems: "center", paddingHorizontal: 32 },

  logoWrap: {
    width: RING,
    height: RING,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 28,
  },
  ringTrack: {
    position: "absolute",
    width: RING,
    height: RING,
    borderRadius: RING / 2,
    borderWidth: 4,
    borderColor: "rgba(255,255,255,0.12)",
  },
  ringArc: {
    position: "absolute",
    width: RING,
    height: RING,
    borderRadius: RING / 2,
    borderWidth: 4,
    borderColor: "transparent",
    borderTopColor: YELLOW,
  },
  logoChip: {
    width: 92,
    height: 92,
    borderRadius: 46,
    backgroundColor: "#ffffff",
    alignItems: "center",
    justifyContent: "center",
  },
  logoImage: { width: 64, height: 64 },

  wordmark: {
    fontSize: 44,
    fontWeight: "900",
    letterSpacing: -1,
    color: "#ffffff",
  },
  subtitle: {
    fontSize: 14,
    color: "#B4BED4",
    textAlign: "center",
    marginTop: 4,
  },
  message: {
    fontSize: 14,
    fontWeight: "600",
    color: YELLOW,
    marginTop: 28,
  },

  footer: {
    position: "absolute",
    bottom: 0,
    fontSize: 12,
    color: "#7F8AA6",
  },
});

export default LoadingScreen;