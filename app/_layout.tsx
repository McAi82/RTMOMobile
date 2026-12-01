// rtmo-mobile/app/_layout.tsx
import React, { useEffect, useState } from "react";
import { View, Text, ActivityIndicator, StyleSheet } from "react-native";
import { Stack, useRouter, useSegments } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";

import { AuthProvider, useAuth } from "../src/contexts/AuthContext";
import { OfflineProvider } from "../src/contexts/OfflineContext";
import { LocationProvider } from "../src/contexts/LocationContext";
import QRCodeGenerator from "../src/components/QRCodeGenerator";
import PreloadGate from "../src/components/PreloadGate";
import { initDatabase } from "../src/db/database";
import { migrateAsyncStorageToSqlite } from "../src/db/migration";
import { initFaceStore } from "../src/db/faceStore";

// Redirects to /login whenever the session is cleared while inside (app):
// logout, expired token, revoked access, etc.
function AuthGate() {
  const { user, token, loading } = useAuth();
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    if (loading) return;
    const inProtectedArea = segments[0] === "(app)";
    if (inProtectedArea && (!token || !user)) {
      router.replace("/login");
    }
  }, [user, token, loading, segments]);

  return null;
}

export default function RootLayout() {
  const [dbReady, setDbReady] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;

    (async () => {
      try {
        await initDatabase();
        initFaceStore();
        const migration = await migrateAsyncStorageToSqlite();
        console.log("🚀 Boot: migration result:", migration);
        if (mounted) setDbReady(true);
      } catch (err: any) {
        console.error("🚀 Boot failed:", err);
        if (mounted) setBootError(err?.message || "Database init failed");
      }
    })();

    return () => {
      mounted = false;
    };
  }, []);

  if (bootError) {
    return (
      <View style={styles.center}>
        <StatusBar style="dark" />
        <Text style={styles.errorTitle}>Startup Error</Text>
        <Text style={styles.errorText}>{bootError}</Text>
      </View>
    );
  }

  if (!dbReady) {
    return (
      <View style={styles.center}>
        <StatusBar style="dark" />
        <ActivityIndicator size="large" color="#F0B429" />
        <Text style={styles.loadingText}>Preparing offline storage…</Text>
      </View>
    );
  }

  return (
    <View style={styles.safeArea}>
      <StatusBar style="dark" />
      <AuthProvider>
        <OfflineProvider>
          <LocationProvider>
            <AuthGate />
            <PreloadGate>
              <Stack screenOptions={{ headerShown: false }}>
                <Stack.Screen name="index" />
                <Stack.Screen name="login" />
                <Stack.Screen name="forgot-password" />
                <Stack.Screen name="device-switch" />
                <Stack.Screen name="face-registration" />
                <Stack.Screen
                  name="recognize-face"
                  options={{ presentation: "modal" }}
                />
                <Stack.Screen
                  name="camera-capture"
                  options={{ presentation: "modal" }}
                />
                <Stack.Screen name="(app)" />
              </Stack>
            </PreloadGate>
            <QRCodeGenerator />
          </LocationProvider>
        </OfflineProvider>
      </AuthProvider>
    </View>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: "#16233F" },
  center: {
    flex: 1,
    backgroundColor: "#16233F",
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  loadingText: { color: "#A9B3C9", fontSize: 14, marginTop: 12 },
  errorTitle: {
    color: "#F3A6AD",
    fontSize: 18,
    fontWeight: "700",
    marginBottom: 8,
  },
  errorText: { color: "#A9B3C9", fontSize: 13, textAlign: "center" },
});