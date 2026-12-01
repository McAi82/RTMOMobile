// rtmo-mobile/app/(app)/bluetooth-print.tsx
import React from "react";
import { useLocalSearchParams } from "expo-router";
import BluetoothPrintScreen from "../../src/screens/BluetoothPrintScreen";

export default function BluetoothPrint() {
  const params = useLocalSearchParams<{ ticketId?: string }>();
  return <BluetoothPrintScreen ticketId={params.ticketId} />;
}
