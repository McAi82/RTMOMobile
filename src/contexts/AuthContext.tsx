// rtmo-mobile/src/contexts/AuthContext.tsx
import React, {
  createContext,
  useState,
  useContext,
  useEffect,
  useCallback,
  ReactNode,
} from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Alert } from "react-native";
import NetInfo from "@react-native-community/netinfo";

import {
  login as loginApi,
  getProfile,
  logoutApi,
  setLoggingOut,
  TOKEN_KEY,
  USER_KEY,
  default as api,
} from "../api/client";
import {
  getFaceCount,
  initFaceStore,
  FACE_COUNT_UNKNOWN,
} from "../db/faceStore";
import { BiometricService } from "../services/BiometricService";
import type { User } from "../types/api";

export interface DeviceConflictInfo {
  canSwitch: boolean;
  availableAt: string | null;
  cooldownHours: number;
}

interface AuthContextValue {
  user: User | null;
  token: string | null;
  loading: boolean;
  isOnline: boolean;
  needsFaceRegistration: boolean;
  setNeedsFaceRegistration: (value: boolean) => void;
  faceRegistered: boolean;
  login: (
    email: string,
    password: string,
  ) => Promise<{
    success: boolean;
    error?: string;
    deviceConflict?: DeviceConflictInfo;
  }>;
  verifyCredentials: (
    email: string,
    password: string,
  ) => Promise<{
    success: boolean;
    error?: string;
    token?: string;
    user?: User;
    deviceConflict?: DeviceConflictInfo;
  }>;
  commitSession: (
    token: string,
    user: User,
    email?: string,
  ) => Promise<void>;
  loginWithStoredToken: () => Promise<{
    success: boolean;
    error?: string;
  }>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<User | null>;
  refreshFaceState: () => void;
  checkServerFaceStatus: () => Promise<boolean | null>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export const useAuth = (): AuthContextValue => {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used within AuthProvider");
  return context;
};

const deviceFaceFlagKey = (userId: number | string): string =>
  `@device_face_registered_${userId}`;

export const AuthProvider: React.FC<{ children: ReactNode }> = ({
  children,
}) => {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [isOnline, setIsOnline] = useState(true);
  const [needsFaceRegistration, setNeedsFaceRegistration] = useState(false);
  const [faceRegistered, setFaceRegistered] = useState(false);

  useEffect(() => {
    try {
      initFaceStore();
    } catch (e) {
      console.warn("initFaceStore failed:", e);
    }

    checkAuth();

    const unsubscribe = NetInfo.addEventListener((state) => {
      setIsOnline(state.isConnected === true);
    });

    return () => unsubscribe();
  }, []);

  const applyFaceState = (u: User | null): void => {
    if (!u) {
      setFaceRegistered(false);
      setNeedsFaceRegistration(false);
      return;
    }

    const uid = String(u.user_id);
    const localCount = getFaceCount(uid);

    if (localCount > 0) {
      AsyncStorage.setItem(deviceFaceFlagKey(uid), "true").catch(() => {});
      setFaceRegistered(true);
      setNeedsFaceRegistration(false);
      return;
    }

    if (localCount === FACE_COUNT_UNKNOWN) {
      const serverSaysRegistered = !!u.has_face_registered;
      setFaceRegistered(serverSaysRegistered);
      setNeedsFaceRegistration(false);
      return;
    }

    AsyncStorage.getItem(deviceFaceFlagKey(uid))
      .then((deviceFlag) => {
        const registeredOnThisDevice = deviceFlag === "true";
        setFaceRegistered(false);
        setNeedsFaceRegistration(!registeredOnThisDevice);
      })
      .catch(() => {
        setFaceRegistered(false);
        setNeedsFaceRegistration(true);
      });
  };

  const checkAuth = async (): Promise<void> => {
    try {
      const storedToken = await AsyncStorage.getItem(TOKEN_KEY);
      const storedUser = await AsyncStorage.getItem(USER_KEY);

      if (!storedToken || !storedUser) {
        setLoading(false);
        return;
      }

      setToken(storedToken);
      const parsedUser = JSON.parse(storedUser) as User;
      setUser(parsedUser);

      try {
        const response = await getProfile();
        const freshUser = response?.data;

        if (!freshUser) {
          await logout();
          return;
        }

        if (!freshUser.has_mobile_access) {
          await logout();
          Alert.alert(
            "Access Denied",
            "This account does not have mobile access. Please use the web app.",
          );
          return;
        }

        setUser(freshUser);
        await AsyncStorage.setItem(USER_KEY, JSON.stringify(freshUser));
        applyFaceState(freshUser);
      } catch (error: any) {
        if (error.response?.status === 401 || error.response?.status === 403) {
          await logout();
          return;
        }

        console.log(
          "[Auth] /me unreachable, using cached user for face state",
        );
        applyFaceState(parsedUser);
      } finally {
        setLoading(false);
      }
    } catch (error) {
      console.error("Auth check error:", error);
      setLoading(false);
    }
  };

  const clearAuthData = async (): Promise<void> => {
    try {
      await AsyncStorage.multiRemove([TOKEN_KEY, USER_KEY]);
    } catch (e) {
      console.warn("Failed to clear auth storage:", e);
    }

    try {
      await BiometricService.clearSession();
    } catch (e) {
      console.warn("Failed to clear biometric token:", e);
    }

    setUser(null);
    setToken(null);
    setNeedsFaceRegistration(false);
    setFaceRegistered(false);
  };

  const verifyCredentials = async (
    email: string,
    password: string,
  ): Promise<{
    success: boolean;
    error?: string;
    token?: string;
    user?: User;
    deviceConflict?: DeviceConflictInfo;
  }> => {
    try {
      const response = await loginApi(email, password);
      const body = response?.data?.data ?? response?.data;

      if (!body) {
        return { success: false, error: "No response from server" };
      }

      const { token: authToken, user: authUser } = body;

      if (!authToken) {
        return { success: false, error: "Server did not return a token" };
      }

      if (!authUser?.has_mobile_access) {
        return {
          success: false,
          error:
            "This account does not have mobile access. Please use the web app.",
        };
      }

      return { success: true, token: authToken, user: authUser };
    } catch (error: any) {
      const status = error?.response?.status;
      const body = error?.response?.data;

      if (status === 409 && body?.code === "DEVICE_CONFLICT") {
        return {
          success: false,
          error:
            body?.message || "Account already signed in on another device.",
          deviceConflict: {
            canSwitch: !!body?.can_switch,
            availableAt: body?.available_at ?? null,
            cooldownHours: body?.cooldown_hours ?? 12,
          },
        };
      }

      return {
        success: false,
        error: body?.message || "Login failed. Check your connection.",
      };
    }
  };

  const commitSession = async (
    authToken: string,
    authUser: User,
    email?: string,
  ): Promise<void> => {
    await AsyncStorage.setItem(TOKEN_KEY, authToken);
    await AsyncStorage.setItem(USER_KEY, JSON.stringify(authUser));

    try {
      const biometricEnabled = await BiometricService.isBiometricEnabled();
      if (biometricEnabled) {
        await BiometricService.storeToken(authToken, email);
      }
    } catch (e) {
      console.warn("[Auth] Failed to store biometric token:", e);
    }

    setToken(authToken);
    setUser(authUser);
    applyFaceState(authUser);
  };

  const login = async (
    email: string,
    password: string,
  ): Promise<{
    success: boolean;
    error?: string;
    deviceConflict?: DeviceConflictInfo;
  }> => {
    const result = await verifyCredentials(email, password);
    if (result.deviceConflict) {
      return {
        success: false,
        error: result.error,
        deviceConflict: result.deviceConflict,
      };
    }
    if (!result.success || !result.token || !result.user) {
      return { success: false, error: result.error };
    }
    try {
      await commitSession(result.token, result.user, email);
      return { success: true };
    } catch (error: any) {
      return { success: false, error: error?.message || "Login failed." };
    }
  };

  const loginWithStoredToken = async (): Promise<{
    success: boolean;
    error?: string;
  }> => {
    try {
      const storedToken = await BiometricService.getStoredToken();
      if (!storedToken) {
        return {
          success: false,
          error: "No saved session. Please sign in with your password.",
        };
      }

      let freshUser: User;
      try {
        const res = await api.get("/me", {
          headers: { Authorization: `Bearer ${storedToken}` },
          timeout: 15000,
        });
        freshUser = res.data;
      } catch (err: any) {
        const status = err?.response?.status;
        if (status === 401 || status === 403) {
          await BiometricService.clearStoredToken();
          return {
            success: false,
            error: "Session expired. Please sign in again.",
          };
        }
        return {
          success: false,
          error: "Cannot reach server. Check your connection.",
        };
      }

      if (!freshUser?.has_mobile_access) {
        await BiometricService.clearStoredToken();
        return {
          success: false,
          error:
            "This account does not have mobile access. Please use the web app.",
        };
      }

      await AsyncStorage.setItem(TOKEN_KEY, storedToken);
      await AsyncStorage.setItem(USER_KEY, JSON.stringify(freshUser));

      setToken(storedToken);
      setUser(freshUser);
      applyFaceState(freshUser);

      return { success: true };
    } catch (err: any) {
      console.error("[Auth] loginWithStoredToken failed:", err);
      return {
        success: false,
        error: err?.message || "Biometric login failed.",
      };
    }
  };

  const logout = async (): Promise<void> => {
    setLoggingOut(true);

    try {
      await Promise.race([
        logoutApi(),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("logout timeout")), 3000),
        ),
      ]);
    } catch (e) {
      /* best-effort */
    }

    try {
      await clearAuthData();
    } catch (e) {
      console.error("clearAuthData threw unexpectedly:", e);
      setUser(null);
      setToken(null);
    }

    setTimeout(() => setLoggingOut(false), 1500);
  };

  const refreshUser = async (): Promise<User | null> => {
    try {
      const response = await getProfile();
      const freshUser = response?.data;
      if (!freshUser) return null;

      setUser(freshUser);
      await AsyncStorage.setItem(USER_KEY, JSON.stringify(freshUser));
      applyFaceState(freshUser);
      return freshUser;
    } catch (error) {
      return null;
    }
  };

  const refreshFaceState = (): void => applyFaceState(user);

  const checkServerFaceStatus = useCallback(async (): Promise<boolean | null> => {
    try {
      const response = await getProfile();
      const freshUser = response?.data;
      if (!freshUser) return null;

      setUser(freshUser);
      await AsyncStorage.setItem(USER_KEY, JSON.stringify(freshUser));

      return freshUser.has_face_registered === true;
    } catch (err: any) {
      console.warn("[Auth] checkServerFaceStatus failed:", err?.message);
      return null;
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        loading,
        login,
        verifyCredentials,
        commitSession,
        loginWithStoredToken,
        logout,
        isOnline,
        needsFaceRegistration,
        setNeedsFaceRegistration,
        faceRegistered,
        refreshUser,
        refreshFaceState,
        checkServerFaceStatus,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export default AuthContext;