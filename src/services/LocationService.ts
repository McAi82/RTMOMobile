// rtmo-mobile/src/services/LocationService.ts
import * as Location from "expo-location";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform, AppState, type AppStateStatus } from "react-native";
import api, { TOKEN_KEY, getEnforcerSchedules } from "../api/client";

export interface LocationData {
  latitude: number;
  longitude: number;
  accuracy?: number | null;
  speed?: number | null;
  timestamp: string;
}

export interface LocationStatus {
  isTracking: boolean;
  lastLocation: LocationData | null;
  historyCount: number;
  lastSentTime: number;
  sendInterval: number;
  heartbeatInterval: number;
  consecutiveFailures: number;
  isAppInBackground: boolean;
  offDuty: boolean;
}

interface FailedLocation extends LocationData {
  failed_at: string;
  retry_count: number;
}

class LocationService {
  private watchId: Location.LocationSubscription | null = null;
  private isTracking = false;
  private lastLocation: LocationData | null = null;
  private locationHistory: LocationData[] = [];
  private trackingInterval: ReturnType<typeof setInterval> | null = null;
  private heartbeatInterval: ReturnType<typeof setInterval> | null = null;
  private onLocationUpdate: ((location: LocationData) => void) | null = null;
  private onError: ((error: string) => void) | null = null;
  private onOffDuty: (() => void) | null = null;
  private lastSentTime = 0;
  private sendInterval = 60000;
  private heartbeatIntervalTime = 30000;
  private isHeartbeatInProgress = false;
  private isLocationSendInProgress = false;
  private consecutiveFailures = 0;
  private maxConsecutiveFailures = 5;
  private lastConnectivityCheck = 0;
  private cachedConnectivity = false;
  private connectivityCacheTime = 10000;
  private appState: AppStateStatus = AppState.currentState;
  private isAppInBackground = false;
  private appStateSubscription: { remove: () => void } | null = null;

  /** Cached "does this enforcer have a schedule today?" flag. */
  private hasScheduleToday = false;
  private lastScheduleCheckAt = 0;
  /** How often to re-check the schedule (per heartbeat). */
  private scheduleCheckInterval = 5 * 60 * 1000; // 5 min

  initAppStateListeners(): void {
    if (this.appStateSubscription) return;
    this.appStateSubscription = AppState.addEventListener(
      "change",
      this.handleAppStateChange.bind(this),
    );
  }

  async handleAppStateChange(nextAppState: AppStateStatus): Promise<void> {
    const wasInBackground = this.isAppInBackground;
    this.isAppInBackground =
      nextAppState === "background" || nextAppState === "inactive";

    if (nextAppState === "active" && wasInBackground && this.isTracking) {
      // Re-check schedule before resuming — the day may have rolled over.
      const onDuty = await this.checkScheduleToday();
      if (!onDuty) {
        await this.stopTracking();
        this.onOffDuty?.();
        return;
      }
      setTimeout(() => {
        this.sendLocationToServer();
        this.sendHeartbeat();
      }, 1000);
      this.consecutiveFailures = 0;
    } else if (nextAppState === "background" && !wasInBackground) {
      if (this.isTracking) await this.markOffline();
    }

    this.appState = nextAppState;
  }

  async markOffline(): Promise<void> {
    try {
      const token = await AsyncStorage.getItem(TOKEN_KEY);
      if (!token) return;
      await api.post("/location/offline");
    } catch {
      /* offline — ignore */
    }
  }

  /**
   * Ask the server whether the enforcer has an active schedule for today.
   * Returns the cached value if called within the cache window.
   */
  async checkScheduleToday(force = false): Promise<boolean> {
    const now = Date.now();
    if (!force && now - this.lastScheduleCheckAt < this.scheduleCheckInterval) {
      return this.hasScheduleToday;
    }

    try {
      const token = await AsyncStorage.getItem(TOKEN_KEY);
      if (!token) {
        this.hasScheduleToday = false;
        this.lastScheduleCheckAt = now;
        return false;
      }

      // The /my-schedule endpoint isn't a thing; use the enforcer
      // schedules endpoint with today's date. The user_id is embedded
      // in the response's own auth, so we just need to pass a valid
      // userId. Since we don't have it in this service, ask /profile
      // for the current user_id first (cached by axios).
      const me = await api.get("/me", { timeout: 8000 });
      const userId = me?.data?.user_id;
      if (!userId) {
        this.hasScheduleToday = false;
        this.lastScheduleCheckAt = now;
        return false;
      }

      const today = new Date();
      const pad = (n: number) => String(n).padStart(2, "0");
      const ymd = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(
        today.getDate(),
      )}`;

      const res = await getEnforcerSchedules(userId, { date: ymd });
      const list: any[] = Array.isArray(res?.data) ? res.data : [];
      const active = list.find(
        (s) =>
          s.status === "scheduled" || s.status === "in_progress",
      );
      this.hasScheduleToday = !!active;
      this.lastScheduleCheckAt = now;
      return this.hasScheduleToday;
    } catch (err: any) {
      // Network error → keep last known value so we don't flap.
      if (__DEV__) {
        console.log("[LocationService] schedule check failed:", err?.message);
      }
      return this.hasScheduleToday;
    }
  }

  async checkConnectivity(): Promise<boolean> {
    const now = Date.now();
    if (now - this.lastConnectivityCheck < this.connectivityCacheTime) {
      return this.cachedConnectivity;
    }
    try {
      const token = await AsyncStorage.getItem(TOKEN_KEY);
      if (!token) {
        this.cachedConnectivity = false;
        this.lastConnectivityCheck = now;
        return false;
      }
      const response = await api.head("/profile", { timeout: 5000 });
      const isReachable = response.status === 200 || response.status === 401;
      this.cachedConnectivity = isReachable;
      this.lastConnectivityCheck = now;
      return isReachable;
    } catch {
      this.cachedConnectivity = false;
      this.lastConnectivityCheck = now;
      return false;
    }
  }

  /**
   * Start location tracking.
   *
   * @param onUpdate called on every fresh GPS fix
   * @param onError fired on permission/positioning errors
   * @param onOffDuty fired if the schedule check reveals the enforcer is
   *                  not scheduled for today (caller should surface this).
   */
  async startTracking(
    onUpdate: ((location: LocationData) => void) | null = null,
    onError: ((error: string) => void) | null = null,
    onOffDuty: (() => void) | null = null,
  ): Promise<boolean> {
    try {
      this.onLocationUpdate = onUpdate;
      this.onError = onError;
      this.onOffDuty = onOffDuty;

      // ── SCHEDULE GATE ──
      const onDuty = await this.checkScheduleToday(true);
      if (!onDuty) {
        this.onOffDuty?.();
        return false;
      }

      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== "granted") {
        this.onError?.("Location permission denied");
        return false;
      }

      if (Platform.OS === "android") {
        try {
          await Location.requestBackgroundPermissionsAsync();
        } catch {
          /* foreground-only is fine */
        }
      }

      this.initAppStateListeners();

      this.watchId = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.High,
          timeInterval: 10000,
          distanceInterval: 10,
        },
        this.handleLocationUpdate.bind(this),
      );

      this.isTracking = true;
      this.consecutiveFailures = 0;

      this.startPeriodicSend();
      this.startHeartbeat();

      setTimeout(() => this.sendLocationToServer(), 2000);
      return true;
    } catch (error: any) {
      this.onError?.(error.message);
      return false;
    }
  }

  async handleLocationUpdate(location: Location.LocationObject): Promise<void> {
    try {
      const { latitude, longitude, accuracy, speed } = location.coords;
      const timestamp = new Date().toISOString();

      this.lastLocation = {
        latitude,
        longitude,
        accuracy,
        speed,
        timestamp,
      };

      this.locationHistory.push(this.lastLocation);
      if (this.locationHistory.length > 100) this.locationHistory.shift();

      await this.saveLocationToStorage(this.lastLocation);
      this.onLocationUpdate?.(this.lastLocation);
    } catch (error) {
      console.error("Error handling location update:", error);
    }
  }

  startPeriodicSend(): void {
    if (this.trackingInterval) clearInterval(this.trackingInterval);
    this.trackingInterval = setInterval(() => {
      if (!this.isLocationSendInProgress && this.lastLocation) {
        this.sendLocationToServer();
      }
    }, this.sendInterval);
  }

  startHeartbeat(): void {
    if (this.heartbeatInterval) clearInterval(this.heartbeatInterval);
    this.heartbeatInterval = setInterval(async () => {
      if (
        !this.isHeartbeatInProgress &&
        this.consecutiveFailures < this.maxConsecutiveFailures
      ) {
        // Re-check schedule at each heartbeat — cheap (cached for 5 min).
        const onDuty = await this.checkScheduleToday();
        if (!onDuty) {
          await this.stopTracking();
          this.onOffDuty?.();
          return;
        }
        this.sendHeartbeat();
      } else if (this.consecutiveFailures >= this.maxConsecutiveFailures) {
        if (this.heartbeatInterval) {
          clearInterval(this.heartbeatInterval);
          this.heartbeatInterval = null;
          setTimeout(() => {
            this.consecutiveFailures = 0;
            this.startHeartbeat();
          }, 120000);
        }
      }
    }, this.heartbeatIntervalTime);
  }

  async sendHeartbeat(): Promise<void> {
    if (this.isHeartbeatInProgress) return;
    this.isHeartbeatInProgress = true;

    try {
      const token = await AsyncStorage.getItem(TOKEN_KEY);
      if (!token) return;

      const isConnected = await this.checkConnectivity();
      if (!isConnected) {
        this.consecutiveFailures++;
        return;
      }

      const response = await api.post(
        "/location/heartbeat",
        {},
        { timeout: 10000 },
      );
      if (response.status === 200) this.consecutiveFailures = 0;
      else {
        this.consecutiveFailures++;
        if (response.status === 401) this.stopTracking();
      }
    } catch (error: any) {
      const status = error?.response?.status;
      const code = error?.response?.data?.code;

      // ── Server says "no schedule today" → stop tracking cleanly ──
      if (status === 422 && code === "NO_SCHEDULE_TODAY") {
        this.hasScheduleToday = false;
        this.lastScheduleCheckAt = Date.now();
        await this.stopTracking();
        this.onOffDuty?.();
        return;
      }

      this.consecutiveFailures++;
      if (status === 401) this.stopTracking();
    } finally {
      this.isHeartbeatInProgress = false;
    }
  }

  async sendLocationToServer(): Promise<void> {
    if (this.isLocationSendInProgress || !this.lastLocation) return;
    this.isLocationSendInProgress = true;

    try {
      const token = await AsyncStorage.getItem(TOKEN_KEY);
      if (!token) {
        await this.storeFailedLocation();
        return;
      }

      const isConnected = await this.checkConnectivity();
      if (!isConnected) {
        await this.storeFailedLocation();
        return;
      }

      const { latitude, longitude, accuracy, speed } = this.lastLocation;
      const response = await api.post(
        "/location/update",
        {
          latitude,
          longitude,
          accuracy: accuracy ?? null,
          speed: speed ?? null,
          timestamp: new Date().toISOString(),
        },
        { timeout: 15000 },
      );

      if (response.status === 200) {
        this.lastSentTime = Date.now();
        this.consecutiveFailures = 0;
      } else {
        await this.storeFailedLocation();
        if (response.status === 401) this.stopTracking();
      }
    } catch (error: any) {
      const status = error?.response?.status;
      const code = error?.response?.data?.code;

      // ── Server says "no schedule today" → stop + notify ──
      if (status === 422 && code === "NO_SCHEDULE_TODAY") {
        this.hasScheduleToday = false;
        this.lastScheduleCheckAt = Date.now();
        await this.stopTracking();
        this.onOffDuty?.();
        return;
      }

      await this.storeFailedLocation();
      if (status === 401) this.stopTracking();
    } finally {
      this.isLocationSendInProgress = false;
    }
  }

  async saveLocationToStorage(location: LocationData): Promise<void> {
    try {
      await AsyncStorage.setItem("@last_location", JSON.stringify(location));
    } catch (error) {
      console.error("Error saving location:", error);
    }
  }

  async getLastSavedLocation(): Promise<LocationData | null> {
    try {
      const data = await AsyncStorage.getItem("@last_location");
      return data ? (JSON.parse(data) as LocationData) : null;
    } catch {
      return null;
    }
  }

  async storeFailedLocation(): Promise<void> {
    try {
      if (!this.lastLocation) return;
      const key = "@failed_locations";
      const data = await AsyncStorage.getItem(key);
      let failed: FailedLocation[] = data
        ? (JSON.parse(data) as FailedLocation[])
        : [];

      const exists = failed.some(
        (f) =>
          f.latitude === this.lastLocation!.latitude &&
          f.longitude === this.lastLocation!.longitude,
      );

      if (!exists) {
        failed.push({
          ...this.lastLocation,
          failed_at: new Date().toISOString(),
          retry_count: 0,
        });
      }

      if (failed.length > 50) failed = failed.slice(-50);
      await AsyncStorage.setItem(key, JSON.stringify(failed));
    } catch (error) {
      console.error("Error storing failed location:", error);
    }
  }

  async retryFailedLocations(): Promise<void> {
    try {
      const key = "@failed_locations";
      const data = await AsyncStorage.getItem(key);
      if (!data) return;

      const token = await AsyncStorage.getItem(TOKEN_KEY);
      if (!token) return;

      const failed = JSON.parse(data) as FailedLocation[];
      if (failed.length === 0) return;

      const isConnected = await this.checkConnectivity();
      if (!isConnected) return;

      const newFailed: FailedLocation[] = [];
      for (const loc of failed) {
        try {
          const response = await api.post(
            "/location/update",
            {
              latitude: loc.latitude,
              longitude: loc.longitude,
              accuracy: loc.accuracy ?? null,
              speed: loc.speed ?? null,
              timestamp: loc.timestamp || new Date().toISOString(),
            },
            { timeout: 10000 },
          );
          if (response.status !== 200) {
            loc.retry_count += 1;
            if (loc.retry_count < 3) newFailed.push(loc);
          }
        } catch (err: any) {
          const status = err?.response?.status;
          const code = err?.response?.data?.code;
          if (status === 422 && code === "NO_SCHEDULE_TODAY") {
            // Drop the whole backlog — the enforcer isn't on duty.
            await AsyncStorage.removeItem(key);
            return;
          }
          loc.retry_count += 1;
          if (loc.retry_count < 3) newFailed.push(loc);
        }
      }

      await AsyncStorage.setItem(key, JSON.stringify(newFailed));
    } catch (error) {
      console.error("Error retrying failed locations:", error);
    }
  }

  async stopTracking(): Promise<boolean> {
    try {
      await this.markOffline();

      if (this.watchId) {
        this.watchId.remove();
        this.watchId = null;
      }
      if (this.trackingInterval) {
        clearInterval(this.trackingInterval);
        this.trackingInterval = null;
      }
      if (this.heartbeatInterval) {
        clearInterval(this.heartbeatInterval);
        this.heartbeatInterval = null;
      }

      this.isTracking = false;
      this.isHeartbeatInProgress = false;
      this.isLocationSendInProgress = false;

      return true;
    } catch (error) {
      console.error("Error stopping tracking:", error);
      return false;
    }
  }

  getStatus(): LocationStatus {
    return {
      isTracking: this.isTracking,
      lastLocation: this.lastLocation,
      historyCount: this.locationHistory.length,
      lastSentTime: this.lastSentTime,
      sendInterval: this.sendInterval,
      heartbeatInterval: this.heartbeatIntervalTime,
      consecutiveFailures: this.consecutiveFailures,
      isAppInBackground: this.isAppInBackground,
      offDuty: !this.hasScheduleToday,
    };
  }

  getLocationHistory(limit = 10): LocationData[] {
    return this.locationHistory.slice(-limit);
  }

  clearHistory(): void {
    this.locationHistory = [];
  }

  setSendInterval(interval: number): void {
    this.sendInterval = interval;
    if (this.isTracking) this.startPeriodicSend();
  }

  /** Force a schedule refresh (called when the user comes back from Schedule screen). */
  invalidateScheduleCache(): void {
    this.lastScheduleCheckAt = 0;
  }
}

export default new LocationService();