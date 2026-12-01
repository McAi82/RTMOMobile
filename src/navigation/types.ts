// rtmo-mobile/src/navigation/types.ts

export type RootStackParamList = {
  Loading: undefined;
  Login: undefined;
  FaceRegistration: undefined;
  RecognizeFace: { returnTo?: string } | undefined;
  Main: undefined;
  EncodeViolation: undefined;
  CreateViolator:
    | { onViolatorCreated?: (violator: unknown) => void }
    | undefined;
  CreateVehicle: { onVehicleCreated?: (vehicle: unknown) => void } | undefined;
  MyTickets: undefined;
  TicketDetail: { ticketId: number | string; isOffline?: boolean };
  Attendance: undefined;
  CameraCapture: { type: "in" | "out"; locationStr?: string | null };
  Schedules: undefined;
  LocationTracking: undefined;
  BluetoothPrint: { ticketId?: number | string } | undefined;
  OfflineDatabase: undefined;
  Profile: undefined;
};

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace ReactNavigation {
    interface RootParamList extends RootStackParamList {}
  }
}
