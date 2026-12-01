// rtmo-mobile/src/contexts/LocationContext.tsx
import React, {
  createContext,
  useState,
  useContext,
  useEffect,
  useRef,
  ReactNode,
} from "react";
import LocationService, {
  type LocationData,
  type LocationStatus,
} from "../services/LocationService";
import { useAuth } from "./AuthContext";
import { useOffline } from "./OfflineContext";

interface LocationContextValue {
  isTracking: boolean;
  currentLocation: LocationData | null;
  locationHistory: LocationData[];
  isLoading: boolean;
  error: string | null;
  lastSentTime: number;
  sendInterval: number;
  offDuty: boolean;
  startTracking: () => Promise<void>;
  stopTracking: () => Promise<void>;
  sendLocationNow: () => Promise<void>;
  getLocationHistory: (limit?: number) => LocationData[];
  getStatus: () => LocationStatus;
  clearHistory: () => void;
  refreshScheduleStatus: () => Promise<void>;
}

const LocationContext = createContext<LocationContextValue | undefined>(
  undefined,
);

export const useLocation = (): LocationContextValue => {
  const ctx = useContext(LocationContext);
  if (!ctx) {
    throw new Error("useLocation must be used within LocationProvider");
  }
  return ctx;
};

export const LocationProvider: React.FC<{ children: ReactNode }> = ({
  children,
}) => {
  const { user, token } = useAuth();
  const { isOfflineMode } = useOffline();

  const [isTracking, setIsTracking] = useState(false);
  const [currentLocation, setCurrentLocation] = useState<LocationData | null>(
    null,
  );
  const [locationHistory, setLocationHistory] = useState<LocationData[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastSentTime, setLastSentTime] = useState(0);
  const [sendInterval, setSendInterval] = useState(60000);
  const [offDuty, setOffDuty] = useState(false);

  const statusCheckRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const isAuthenticated = !!token && !!user;

  useEffect(() => {
    initializeLocationService();
    return () => {
      cleanup();
    };
  }, []);

  useEffect(() => {
    if (isAuthenticated && user?.role === "enforcer") {
      // startTracking() checks the schedule itself and will no-op
      // (with offDuty = true) if the enforcer isn't scheduled today.
      startTracking();
    } else {
      stopTracking();
    }
  }, [isAuthenticated, user]);

  useEffect(() => {
    if (isOfflineMode && isTracking) {
      console.log("📍 Offline mode - tracking but not sending");
    }
  }, [isOfflineMode, isTracking]);

  const initializeLocationService = async (): Promise<void> => {
    try {
      setIsLoading(true);
      const last = await LocationService.getLastSavedLocation();
      if (last) setCurrentLocation(last);

      const status = LocationService.getStatus();
      setIsTracking(status.isTracking);
      setLastSentTime(status.lastSentTime);
      setOffDuty(status.offDuty);
      setIsLoading(false);
    } catch (err) {
      console.error("Error initializing location service:", err);
      setIsLoading(false);
    }
  };

  const startTracking = async (): Promise<void> => {
    if (isTracking) return;

    try {
      const success = await LocationService.startTracking(
        handleLocationUpdate,
        handleLocationError,
        handleOffDuty,
      );

      if (success) {
        setIsTracking(true);
        setOffDuty(false);
        statusCheckRef.current = setInterval(() => {
          const status = LocationService.getStatus();
          setLastSentTime(status.lastSentTime);
          setOffDuty(status.offDuty);
          // Mirror the service's tracking state in case it was stopped
          // internally (e.g. schedule gate).
          setIsTracking(status.isTracking);
        }, 30000);
      } else {
        // Either permission denied or off-duty — handleOffDuty already
        // ran if it was the schedule gate.
        const status = LocationService.getStatus();
        setOffDuty(status.offDuty);
      }
    } catch (err: any) {
      setError(err.message);
    }
  };

  const stopTracking = async (): Promise<void> => {
    if (!isTracking) return;

    try {
      await LocationService.stopTracking();
      setIsTracking(false);

      if (statusCheckRef.current) {
        clearInterval(statusCheckRef.current);
        statusCheckRef.current = null;
      }
    } catch (err) {
      console.error("Error stopping location tracking:", err);
    }
  };

  const handleLocationUpdate = (location: LocationData): void => {
    setCurrentLocation(location);
    setLocationHistory((prev) => [location, ...prev].slice(0, 50));
    const status = LocationService.getStatus();
    setLastSentTime(status.lastSentTime);
  };

  const handleLocationError = (err: string): void => {
    setError(err);
  };

  const handleOffDuty = (): void => {
    setIsTracking(false);
    setOffDuty(true);
  };

  const sendLocationNow = async (): Promise<void> => {
    try {
      await LocationService.sendLocationToServer();
      const status = LocationService.getStatus();
      setLastSentTime(status.lastSentTime);
      setOffDuty(status.offDuty);
    } catch (err) {
      console.error("Error sending location:", err);
    }
  };

  const refreshScheduleStatus = async (): Promise<void> => {
    LocationService.invalidateScheduleCache();
    const onDuty = await LocationService.checkScheduleToday(true);
    setOffDuty(!onDuty);

    if (onDuty && !isTracking && isAuthenticated && user?.role === "enforcer") {
      await startTracking();
    }
    if (!onDuty && isTracking) {
      await stopTracking();
    }
  };

  const getLocationHistory = (limit = 10): LocationData[] =>
    LocationService.getLocationHistory(limit);

  const getStatus = (): LocationStatus => LocationService.getStatus();

  const clearHistory = (): void => {
    LocationService.clearHistory();
    setLocationHistory([]);
  };

  const cleanup = async (): Promise<void> => {
    if (statusCheckRef.current) {
      clearInterval(statusCheckRef.current);
      statusCheckRef.current = null;
    }
    await stopTracking();
  };

  const value: LocationContextValue = {
    isTracking,
    currentLocation,
    locationHistory,
    isLoading,
    error,
    lastSentTime,
    sendInterval,
    offDuty,
    startTracking,
    stopTracking,
    sendLocationNow,
    getLocationHistory,
    getStatus,
    clearHistory,
    refreshScheduleStatus,
  };

  return (
    <LocationContext.Provider value={value}>
      {children}
    </LocationContext.Provider>
  );
};

export default LocationContext;