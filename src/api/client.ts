// rtmo-mobile/src/api/client.ts
import axios from "axios";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getDeviceId } from "../services/DeviceIdService";

const API_BASE_URL = "https://ivory-gerbil-502781.hostingersite.com/api";
// const API_BASE_URL = "http://192.168.254.111:8000/api";

// 🔑 Single source of truth for storage keys
export const TOKEN_KEY = "auth_token";
export const USER_KEY = "auth_user";

// 🔧 Suppress request/response logs while a logout is in flight.
let _isLoggingOut = false;

export const setLoggingOut = (value: boolean) => {
  _isLoggingOut = value;
};

// 🔧 Suppress request/response logs while prefetch is in flight.
let _isPreloading = false;

export const setPreloading = (value: boolean) => {
  _isPreloading = value;
};

export const isPreloadingNow = () => _isPreloading;

/**
 * Safely extract a message string from any error-like object.
 * Never touches `.response`, `.request`, or any native property that
 * can throw when serialized by the bridge.
 */
function safeErrorMessage(err: unknown): string {
  try {
    if (err && typeof err === "object") {
      const maybe = err as { message?: unknown };
      if (typeof maybe.message === "string") return maybe.message;
    }
    return String(err);
  } catch {
    return "[unserializable error]";
  }
}

const api = axios.create({
  baseURL: API_BASE_URL,
  headers: { Accept: "application/json" },
  timeout: 30000,
});

// -------- Request interceptor --------
api.interceptors.request.use(
  async (config) => {
    const token = await AsyncStorage.getItem(TOKEN_KEY);
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    if (!_isLoggingOut && !_isPreloading) {
      try {
        console.log(
          `📤 [API] ${config.method?.toUpperCase()} ${config.url} | token? ${!!token}`,
        );
      } catch {
        /* swallow log errors */
      }
    }
    return config;
  },
  (error) => {
    if (!_isLoggingOut && !_isPreloading) {
      try {
        console.warn("❌ [API] Request Error:", safeErrorMessage(error));
      } catch {
        /* swallow */
      }
    }
    return Promise.reject(error);
  },
);

// -------- Response interceptor --------
api.interceptors.response.use(
  (response) => {
    if (!_isLoggingOut && !_isPreloading) {
      try {
        console.log(`✅ [API] ${response.status} ${response.config?.url ?? "?"}`);
      } catch {
        /* swallow */
      }

      const url = response.config?.url || "";
      if (url.includes("/Mobilelogin") || url.includes("/Weblogin")) {
        try {
          const redacted = JSON.parse(JSON.stringify(response.data));
          if (redacted && typeof redacted === "object" && redacted.token) {
            redacted.token = `***${String(redacted.token).length} chars***`;
          }
          console.log(
            "🔎 [API] Login response body:",
            JSON.stringify(redacted, null, 2),
          );
        } catch (e) {
          console.log("🔎 [API] Login response (unserializable)");
        }
      }
    }
    return response;
  },
  async (error) => {
    // ── Non-axios errors (native/worklet/canceled) ──
    if (!(error && typeof error === "object" && (error as any).isAxiosError)) {
      if (!_isLoggingOut && !_isPreloading) {
        try {
          console.warn(
            "❌ [API] Non-axios error intercepted:",
            safeErrorMessage(error),
          );
        } catch {
          /* swallow */
        }
      }
      return Promise.reject(error);
    }

    const status = (error as any).response?.status;
    const url = (error as any).config?.url;
    const msg = (error as any).response?.data?.message;

    if (!_isLoggingOut && !_isPreloading) {
      try {
        if ((error as any).response) {
          console.log(`❌ [API] ${status} ${url} — ${msg || "error"}`);

          const body = (error as any).response.data;
          if (typeof body === "string") {
            console.log("🔎 [API] Error body:", body.slice(0, 500));
          } else if (body && typeof body === "object") {
            const proto = Object.getPrototypeOf(body);
            const isPlain =
              proto === Object.prototype ||
              proto === null ||
              body.constructor?.name === "Object";

            if (isPlain) {
              console.log(
                "🔎 [API] Error body:",
                JSON.stringify(body, null, 2),
              );
            } else {
              console.log(
                "🔎 [API] Error body (non-plain):",
                body.constructor?.name ?? "?",
              );
            }
          } else {
            console.log("🔎 [API] Error body (primitive):", String(body));
          }
        } else if ((error as any).request) {
          console.log(`📡 [API] No response from ${url} — network/timeout`);
        } else {
          console.log(
            "❌ [API] Request setup error:",
            safeErrorMessage(error),
          );
        }
      } catch (logErr) {
        try {
          console.warn(
            "⚠️ [API] Response interceptor logging failed:",
            safeErrorMessage(logErr),
          );
        } catch {
          /* swallow */
        }
      }
    }

    if (status === 401) {
      await AsyncStorage.multiRemove([TOKEN_KEY, USER_KEY]);
    }

    return Promise.reject(error);
  },
);

// ==================== FACE REGISTRATION API ====================

export const uploadFaceRegistration = (payload: {
  front_encoding: number[];
  left_encoding: number[];
  right_encoding: number[];
  front_image: string;
  left_image: string;
  right_image: string;
  device_id: string;
  app_version?: string;
  threshold_used?: number;
  model_version?: number;
}) => api.post("/faces/register", payload);

export const checkFaceDuplicate = (payload: {
  front_encoding: number[];
  left_encoding: number[];
  right_encoding: number[];
  device_id: string;
}) => api.post("/faces/check-duplicate", payload);

export const requestFaceTakeover = (payload: {
  existing_registration_id?: number | null;
  current_owner_user_id?: number | null;
  similarity: number;
  device_id: string;
  front_encoding: number[];
  left_encoding: number[];
  right_encoding: number[];
  front_image: string;
  left_image: string;
  right_image: string;
}) => api.post("/faces/takeover/request", payload);

export const getMyFaceRegistration = () =>
  api.get("/faces/my-registration");

export const getDeviceFaceRegistrations = (deviceId: string) =>
  api.get(`/faces/device/${deviceId}/registrations`);

export const getPendingTakeoverCount = () =>
  api.get("/face-takeover-requests/pending-count");

// ==================== AUTH API ====================

export const login = async (email: string, password: string) => {
  const deviceId = await getDeviceId();
  return api.post("/Mobilelogin", { email, password, device_id: deviceId });
};

export const getProfile = () => api.get("/me");
export const logoutApi = () => api.post("/logout");

export const requestPasswordReset = (email: string) =>
  api.post("/PasswordReset/request", { email });

export const verifyPasswordReset = ({
  challengeId,
  code,
  password,
  passwordConfirmation,
}: {
  challengeId: string;
  code: string;
  password: string;
  passwordConfirmation: string;
}) =>
  api.post("/PasswordReset/verify", {
    challenge_id: challengeId,
    code,
    password,
    password_confirmation: passwordConfirmation,
  });

export const requestDeviceSwitch = async (email: string, password: string) => {
  const deviceId = await getDeviceId();
  return api.post("/DeviceSwitch/request", {
    email,
    password,
    device_id: deviceId,
  });
};

export const verifyDeviceSwitch = async ({
  challengeId,
  code,
}: {
  challengeId: string;
  code: string;
}) => {
  const deviceId = await getDeviceId();
  return api.post("/DeviceSwitch/verify", {
    challenge_id: challengeId,
    code,
    device_id: deviceId,
  });
};

export const getDeviceSwitchStatus = async (email: string) => {
  const deviceId = await getDeviceId();
  return api.get("/DeviceSwitch/status", {
    params: { email, device_id: deviceId },
  });
};

// ==================== PROFILE API ====================
export const updateProfile = (data: Record<string, unknown>) =>
  api.put("/profile", data);

export const uploadProfileImage = (asset: {
  uri: string;
  fileName?: string | null;
  mimeType?: string | null;
}) => {
  const formData = new FormData();
  formData.append("profile_image", {
    uri: asset.uri,
    name: asset.fileName ?? `profile_${Date.now()}.jpg`,
    type: asset.mimeType ?? "image/jpeg",
  } as unknown as Blob);
  return api.post("/profile/image", formData);
};

export const removeProfileImage = () => api.delete("/profile/image");

// ==================== FACE API ====================
export const markFaceRegistered = () => api.post("/faces/register-local");

// ==================== VIOLATORS API ====================
export const getViolators = (params: Record<string, unknown> = {}) =>
  api.get("/violators", { params });

export const searchViolatorByLicense = (license: string) =>
  api.get(`/violators/search/license/${license}`);

export const createViolator = (data: FormData | Record<string, unknown>) => {
  if (data instanceof FormData) {
    return api.post("/violators", data, {
      headers: { "Content-Type": "multipart/form-data" },
    });
  }
  return api.post("/violators", data);
};

export const updateViolator = (
  id: number | string,
  data: FormData | Record<string, unknown>,
) => {
  if (data instanceof FormData) {
    return api.post(`/violators/${id}?_method=PUT`, data, {
      headers: { "Content-Type": "multipart/form-data" },
    });
  }
  return api.put(`/violators/${id}`, data);
};

export const deleteViolator = (id: number | string) =>
  api.delete(`/violators/${id}`);

// ==================== VEHICLES API ====================
export const searchVehicleByPlate = (plate: string) =>
  api.get(`/vehicles/search/plate/${plate}`);

export const createVehicle = (data: Record<string, unknown>) =>
  api.post("/vehicles", data);

// ==================== VIOLATIONS API ====================
export const getViolations = (params: Record<string, unknown> = {}) =>
  api.get("/violations", { params });

// ==================== TICKETS API ====================
export const createTicket = (data: Record<string, unknown>) =>
  api.post("/tickets", data);

export const getMyTickets = () => api.get("/my-tickets");
export const getTicket = (id: number | string) => api.get(`/tickets/${id}`);

// ==================== ATTENDANCE API ====================
export const timeIn = (photoBase64: string, location: string | null) =>
  api.post("/attendance/time-in", { photo: photoBase64, location });

export const timeOut = (photoBase64: string, location: string | null) =>
  api.post("/attendance/time-out", { photo: photoBase64, location });

export const getTodayAttendance = () => api.get("/today-attendance");
export const getMyAttendanceHistory = () => api.get("/my-attendance-history");

// ==================== DUTY LOCATIONS API ====================
export const getDutyLocations = () => api.get("/duty-locations");
export const getDutyLocation = (id: number | string) =>
  api.get(`/duty-locations/${id}`);
export const createDutyLocation = (data: Record<string, unknown>) =>
  api.post("/duty-locations", data);
export const updateDutyLocation = (
  id: number | string,
  data: Record<string, unknown>,
) => api.put(`/duty-locations/${id}`, data);
export const deleteDutyLocation = (id: number | string) =>
  api.delete(`/duty-locations/${id}`);
export const getNearbyDutyLocations = (
  lat: number,
  lng: number,
  radius: number,
) =>
  api.get(
    `/duty-locations/nearby?latitude=${lat}&longitude=${lng}&radius=${radius}`,
  );
export const getEnforcerDutyLocations = (enforcerId: number | string) =>
  api.get(`/duty-locations/enforcer/${enforcerId}`);

// ==================== SCHEDULES API ====================
export const getSchedules = (params?: Record<string, unknown>) =>
  api.get("/schedules", { params });
export const getSchedule = (id: number | string) => api.get(`/schedules/${id}`);
export const createSchedule = (data: Record<string, unknown>) =>
  api.post("/schedules", data);
export const updateSchedule = (
  id: number | string,
  data: Record<string, unknown>,
) => api.put(`/schedules/${id}`, data);
export const deleteSchedule = (id: number | string) =>
  api.delete(`/schedules/${id}`);
export const getTodaySchedules = () => api.get("/schedules/today");
export const getWeeklySchedules = (params?: Record<string, unknown>) =>
  api.get("/schedules/weekly", { params });
export const updateScheduleStatus = (id: number | string, status: string) =>
  api.put(`/schedules/${id}/status`, { status });
export const getEnforcerSchedules = (
  enforcerId: number | string,
  params?: Record<string, unknown>,
) => api.get(`/schedules/enforcer/${enforcerId}`, { params });

// ==================== USERS API ====================
export const getUsers = () => api.get("/users");

export const getPendingPayments = (
  page = 1,
  perPage = 20,
  filters: Record<string, unknown> = {},
) =>
  api.get("/payments/pending", {
    params: { page, per_page: perPage, ...filters },
  });

export const getOverduePayments = (
  page = 1,
  perPage = 20,
  filters: Record<string, unknown> = {},
) =>
  api.get("/payments/overdue", {
    params: { page, per_page: perPage, ...filters },
  });

export const getTickets = (
  page = 1,
  perPage = 20,
  filters: Record<string, unknown> = {},
) => api.get("/tickets", { params: { page, per_page: perPage, ...filters } });

// ==================== LOCATION TRACKING API ====================
export const updateLocation = (
  latitude: number,
  longitude: number,
  accuracy: number | null,
  speed: number | null,
) =>
  api.post("/location/update", {
    latitude,
    longitude,
    accuracy,
    speed,
    timestamp: new Date().toISOString(),
  });

export default api;