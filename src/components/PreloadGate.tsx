// rtmo-mobile/src/components/PreloadGate.tsx
import React, { useEffect, useState } from "react";
import { View, ActivityIndicator, StyleSheet } from "react-native";
import { useAuth } from "../contexts/AuthContext";
import { useOffline } from "../contexts/OfflineContext";
import PreloadScreen from "../screens/PreloadScreen";

type GateState = "checking" | "preload" | "ready";

const PreloadGate: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const { loading, token } = useAuth();
  const { isOnline, isServerReachable, isOfflineMode } = useOffline();
  const [state, setState] = useState<GateState>("checking");

  useEffect(() => {
    if (loading) {
      setState("checking");
      return;
    }
    if (!token) {
      setState("ready");
      return;
    }
    if (!isOnline || !isServerReachable || isOfflineMode) {
      setState("ready");
      return;
    }
    setState("preload");
  }, [loading, token, isOnline, isServerReachable, isOfflineMode]);

  if (state === "checking") {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color="#F0B429" />
      </View>
    );
  }

  if (state === "preload") {
    return <PreloadScreen onDone={() => setState("ready")} />;
  }

  return <>{children}</>;
};

const styles = StyleSheet.create({
  center: {
    flex: 1,
    backgroundColor: "#16233F",
    justifyContent: "center",
    alignItems: "center",
  },
});

export default PreloadGate;