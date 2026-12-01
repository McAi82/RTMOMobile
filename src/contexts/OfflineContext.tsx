// rtmo-mobile/src/contexts/OfflineContext.tsx
import React, {
  createContext,
  useState,
  useContext,
  useEffect,
  useRef,
  ReactNode,
} from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";
import api, { TOKEN_KEY, isPreloadingNow } from "../api/client";

interface OfflineContextValue {
  isOfflineMode: boolean;
  isOnline: boolean;
  isServerReachable: boolean;
  isSyncing: boolean;
  setIsSyncing: (value: boolean) => void;
  pendingSyncCount: number;
  pendingTicketCount: number;
  toggleOfflineMode: () => Promise<void>;
  setPendingCount: (attendance: number, tickets: number) => void;
  getActualOnlineStatus: () => boolean;
  refreshServerStatus: () => Promise<boolean>;
  checkServerReachability: () => Promise<void>;
  isAuthenticated: boolean;
}

const OfflineContext = createContext<OfflineContextValue | undefined>(
  undefined,
);

export const useOffline = (): OfflineContextValue => {
  const context = useContext(OfflineContext);
  if (!context) {
    throw new Error("useOffline must be used within OfflineProvider");
  }
  return context;
};

export const OfflineProvider: React.FC<{ children: ReactNode }> = ({
  children,
}) => {
  const [isOfflineMode, setIsOfflineMode] = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const [isServerReachable, setIsServerReachable] = useState(true);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [pendingTicketCount, setPendingTicketCount] = useState(0);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isAuthenticated, setIsAuthenticated] = useState(false);

  const syncInterval = useRef<ReturnType<typeof setInterval> | null>(null);
  const serverCheckInterval = useRef<ReturnType<typeof setInterval> | null>(
    null,
  );
  const isCheckingServer = useRef(false);

  useEffect(() => {
    loadOfflinePreference();
    checkAuthStatus();

    // ⚠️ DO NOT call SyncEngine.syncAll() from this listener.
    // Pending offline writes are only pushed when the user taps "Sync".
    const unsubscribe = NetInfo.addEventListener((state) => {
      const connected = state.isConnected === true;
      setIsOnline(connected);

      if (connected) {
        checkServerReachability();
      } else {
        setIsServerReachable(false);
      }
    });

    serverCheckInterval.current = setInterval(() => {
      if (isOnline && isAuthenticated) {
        checkServerReachability();
      }
    }, 30000);

    return () => {
      unsubscribe();
      if (syncInterval.current) clearInterval(syncInterval.current);
      if (serverCheckInterval.current)
        clearInterval(serverCheckInterval.current);
    };
  }, [isAuthenticated]);

  const checkAuthStatus = async (): Promise<void> => {
    try {
      const token = await AsyncStorage.getItem(TOKEN_KEY);
      setIsAuthenticated(!!token);
    } catch (error) {
      setIsAuthenticated(false);
    }
  };

  const loadOfflinePreference = async (): Promise<void> => {
    try {
      const saved = await AsyncStorage.getItem("@offline_mode");
      if (saved !== null) setIsOfflineMode(saved === "true");
    } catch (error) {
      console.error("Error loading offline preference:", error);
    }
  };

  const saveOfflinePreference = async (value: boolean): Promise<void> => {
    try {
      await AsyncStorage.setItem("@offline_mode", String(value));
    } catch (error) {
      console.error("Error saving offline preference:", error);
    }
  };

  const checkServerReachability = async (): Promise<void> => {
    if (!isAuthenticated) return;
    if (isCheckingServer.current) return;
    if (isPreloadingNow()) return; // ← skip during preload

    try {
      const token = await AsyncStorage.getItem(TOKEN_KEY);
      if (!token) {
        setIsAuthenticated(false);
        return;
      }
    } catch {
      return;
    }

    isCheckingServer.current = true;

    try {
      const response = await api.get("/profile", { timeout: 5000 });
      setIsServerReachable(response.status === 200);
    } catch (error: any) {
      if (error.response?.status === 401) {
        setIsServerReachable(true);
      } else {
        setIsServerReachable(false);
      }
    } finally {
      isCheckingServer.current = false;
    }
  };

  const toggleOfflineMode = async (): Promise<void> => {
    const newMode = !isOfflineMode;
    setIsOfflineMode(newMode);
    await saveOfflinePreference(newMode);

    if (!newMode) await checkServerReachability();
  };

  const getActualOnlineStatus = (): boolean =>
    isOnline && isServerReachable && !isOfflineMode;

  const setPendingCount = (attendance: number, tickets: number): void => {
    setPendingSyncCount(attendance || 0);
    setPendingTicketCount(tickets || 0);
  };

  const refreshServerStatus = async (): Promise<boolean> => {
    await checkServerReachability();
    return isServerReachable;
  };

  useEffect(() => {
    const checkToken = async () => {
      const token = await AsyncStorage.getItem(TOKEN_KEY);
      setIsAuthenticated(!!token);
    };
    checkToken();

    const interval = setInterval(checkToken, 5000);
    return () => clearInterval(interval);
  }, []);

  return (
    <OfflineContext.Provider
      value={{
        isOfflineMode,
        isOnline,
        isServerReachable,
        isSyncing,
        setIsSyncing,
        pendingSyncCount,
        pendingTicketCount,
        toggleOfflineMode,
        setPendingCount,
        getActualOnlineStatus,
        refreshServerStatus,
        checkServerReachability,
        isAuthenticated,
      }}
    >
      {children}
    </OfflineContext.Provider>
  );
};

export default OfflineContext;