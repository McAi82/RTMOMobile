// rtmo-mobile/app/(app)/ticket-detail.tsx
import React from "react";
import { useLocalSearchParams } from "expo-router";
import TicketDetailScreen from "../../src/screens/TicketDetailScreen";

export default function TicketDetail() {
  const params = useLocalSearchParams<{
    ticketId?: string;
    isOffline?: string;
  }>();

  const ticketId = params.ticketId ?? "";
  const isOffline = params.isOffline === "true";

  return <TicketDetailScreen ticketId={ticketId} isOffline={isOffline} />;
}
