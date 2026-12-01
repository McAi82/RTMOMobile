// rtmo-mobile/src/components/LoadingSpinner.tsx
import React from "react";
import { View, ActivityIndicator, Text, StyleSheet } from "react-native";

interface LoadingSpinnerProps {
  message?: string;
}

const LoadingSpinner: React.FC<LoadingSpinnerProps> = ({
  message = "Loading...",
}) => (
  <View style={styles.container}>
    <ActivityIndicator size="large" color="#2563eb" />
    <Text style={styles.text}>{message}</Text>
  </View>
);

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "#f3f4f6",
  },
  text: { marginTop: 12, fontSize: 14, color: "#6b7280" },
});

export default LoadingSpinner;
