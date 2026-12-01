// rtmo-mobile/app/index.tsx
import React from "react";
import { View, ActivityIndicator, StyleSheet } from "react-native";
import { Redirect } from "expo-router";
import { useAuth } from "../src/contexts/AuthContext";

export default function Index() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <View style={styles.container}>
        <ActivityIndicator size="large" color="#16233F" />
      </View>
    );
  }

  if (!user) return <Redirect href="/login" />;

  // Face registration is no longer forced on launch. Enforcers land on
  // the dashboard and can register from the "Register Face" tile when
  // they're ready.
  return <Redirect href="/dashboard" />;
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "#F5F6F8",
  },
});