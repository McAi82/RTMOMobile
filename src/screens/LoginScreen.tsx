// rtmo-mobile/src/screens/LoginScreen.tsx
import React, { useState, useCallback, useEffect, useRef } from "react";
import {
  View,
  Text,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  Alert,
  Keyboard,
  TouchableOpacity,
  ScrollView,
  Image,
  StatusBar,
  Animated,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router, useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useAuth } from "../contexts/AuthContext";
import Input from "../components/Input";
import Button from "../components/Button";
import { BiometricService } from "../services/BiometricService";

const rtmoLogo = require("../../assets/rtmo-logo.png");

const ASPHALT = "#15171C";
const LANE_YELLOW = "#FFC72C";
const INK = "#1B2559";
const STOP_RED = "#E5483A";
const GO_GREEN = "#2FB36B";

const ROAD_DASHES = Array.from({ length: 24 });

type SignalState = "red" | "amber" | "green";

/** One lamp: dim base + animated lit layer + soft halo. The lit lamp flashes. */
const Lamp: React.FC<{
  color: string;
  dim: string;
  lit: boolean;
  onMs: number; // how long the lamp stays bright
  offMs: number; // how long it stays dark between flashes
}> = ({ color, dim, lit, onMs, offMs }) => {
  const level = useRef(new Animated.Value(lit ? 1 : 0)).current;
  const flash = useRef(new Animated.Value(1)).current;

  // Switch the lamp on/off when its state changes.
  useEffect(() => {
    Animated.timing(level, {
      toValue: lit ? 1 : 0,
      duration: 120,
      useNativeDriver: true,
    }).start();
  }, [lit, level]);

  // Sharp on/off flashing while the lamp is lit.
  useEffect(() => {
    if (!lit) {
      flash.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(flash, { toValue: 1, duration: 60, useNativeDriver: true }),
        Animated.delay(onMs),
        Animated.timing(flash, { toValue: 0.08, duration: 60, useNativeDriver: true }),
        Animated.delay(offMs),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [lit, onMs, offMs, flash]);

  const opacity = Animated.multiply(level, flash);
  const haloScale = flash.interpolate({ inputRange: [0, 1], outputRange: [0.7, 1.1] });

  return (
    <View style={styles.lampSlot}>
      <Animated.View
        style={[
          styles.lampHalo,
          {
            backgroundColor: color,
            opacity: Animated.multiply(opacity, 0.4),
            transform: [{ scale: haloScale }],
          },
        ]}
      />
      <View style={[styles.lamp, { backgroundColor: dim }]} />
      <Animated.View
        style={[styles.lamp, styles.lampLit, { backgroundColor: color, opacity }]}
      />
    </View>
  );
};

/** Red = empty form (slow flash), green = ready (steady flash), amber = signing in (fast flash). */
const SignalLamps: React.FC<{ state: SignalState }> = ({ state }) => (
  <View style={styles.signalHousing}>
    <Lamp color={STOP_RED} dim="#3A2222" lit={state === "red"} onMs={650} offMs={450} />
    <Lamp color={LANE_YELLOW} dim="#3A3322" lit={state === "amber"} onMs={160} offMs={160} />
    <Lamp color={GO_GREEN} dim="#1F3328" lit={state === "green"} onMs={450} offMs={350} />
  </View>
);

const LoginScreen: React.FC = () => {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const [biometricSupported, setBiometricSupported] = useState(false);
  const [biometricEnrolled, setBiometricEnrolled] = useState(false);
  const [biometricEnabled, setBiometricEnabled] = useState(false);
  const [biometricHasToken, setBiometricHasToken] = useState(false);
  const [biometricInProgress, setBiometricInProgress] = useState(false);

  const insets = useSafeAreaInsets();
  const { verifyCredentials, commitSession, loginWithStoredToken } = useAuth();

  useFocusEffect(
    useCallback(() => {
      let active = true;

      (async () => {
        try {
          const { isSupported, isEnrolled } =
            await BiometricService.checkBiometricSupport();
          const enabled = await BiometricService.isBiometricEnabled();
          const hasToken = enabled
            ? !!(await BiometricService.getStoredToken())
            : false;

          if (!active) return;
          setBiometricSupported(isSupported);
          setBiometricEnrolled(isEnrolled);
          setBiometricEnabled(enabled);
          setBiometricHasToken(hasToken);
        } catch (err) {
          console.warn("[Login] biometric bootstrap failed:", err);
        }
      })();

      return () => {
        active = false;
      };
    }, []),
  );

  /* ------------------------------------------------------------------ */
  /* Password login                                                      */
  /* ------------------------------------------------------------------ */

  const handleLogin = async (): Promise<void> => {
    if (loading || biometricInProgress) return;

    if (!email || !password) {
      Alert.alert("Error", "Please enter email and password");
      return;
    }

    setLoading(true);
    const result = await verifyCredentials(email, password);
    setLoading(false);

    // Device conflict → offer the OTP switch flow.
    if (result.deviceConflict) {
      const dc = result.deviceConflict;

      if (!dc.canSwitch) {
        const when = dc.availableAt
          ? new Date(dc.availableAt).toLocaleString()
          : `in ${dc.cooldownHours} hours`;
        Alert.alert(
          "Device Locked",
          `This account is signed in on another device. ` +
          `Device switching will be available ${when}.`,
          [{ text: "OK" }],
        );
        return;
      }

      Alert.alert(
        "Account Already Active",
        "This account is signed in on another device. " +
        "Do you want to move it to this device? You'll need to verify a code " +
        "sent to your email.",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Move to This Device",
            onPress: () =>
              router.push({
                pathname: "/device-switch",
                params: { email },
              }),
          },
        ],
      );
      return;
    }

    if (!result.success || !result.token || !result.user) {
      Alert.alert("Login Failed", result.error || "Unknown error occurred");
      return;
    }

    // Optional fingerprint second factor.
    const { isEnrolled } = await BiometricService.checkBiometricSupport();
    const enabled = await BiometricService.isBiometricEnabled();

    if (enabled && isEnrolled) {
      Keyboard.dismiss();
      await new Promise((resolve) => setTimeout(resolve, 300));

      setBiometricInProgress(true);
      let ok = false;
      try {
        ok = await BiometricService.authenticate(
          "Confirm your fingerprint to complete login",
        );
      } finally {
        setBiometricInProgress(false);
      }

      if (!ok) {
        Alert.alert(
          "Fingerprint Required",
          "Login cancelled. Please try again.",
        );
        return;
      }
    }

    try {
      await commitSession(result.token, result.user, email);
    } catch (err: any) {
      Alert.alert("Login Failed", err?.message || "Could not save session.");
      return;
    }

    router.replace("/dashboard");
  };

  /* ------------------------------------------------------------------ */
  /* Biometric login                                                     */
  /* ------------------------------------------------------------------ */

  const handleBiometricLogin = useCallback(async (): Promise<void> => {
    if (biometricInProgress) return;

    setBiometricInProgress(true);
    try {
      const ok = await BiometricService.authenticate(
        "Login to RTMO with your fingerprint",
      );

      if (!ok) return;

      const result = await loginWithStoredToken();

      if (!result.success) {
        Alert.alert(
          "Biometric Login Failed",
          result.error || "Please sign in with your email and password.",
        );
        const stillEnabled = await BiometricService.isBiometricEnabled();
        const stillHasToken = !!(await BiometricService.getStoredToken());
        setBiometricEnabled(stillEnabled);
        setBiometricHasToken(stillHasToken);
        return;
      }

      router.replace("/dashboard");
    } catch (err: any) {
      console.warn("[Login] biometric auth error:", err);
      Alert.alert(
        "Authentication Error",
        err?.message || "Could not complete biometric login.",
      );
    } finally {
      setBiometricInProgress(false);
    }
  }, [biometricInProgress, loginWithStoredToken]);

  const signalState: SignalState =
    loading || biometricInProgress
      ? "amber"
      : email.trim() && password
        ? "green"
        : "red";

  const toggleShowPassword = () => setShowPassword((s) => !s);

  const showBiometricButton =
    biometricEnabled && biometricEnrolled && biometricHasToken;

  return (
    <KeyboardAvoidingView
      style={styles.container}
      // iOS needs "padding"; Android resizes the window itself (Expo default).
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <StatusBar barStyle="light-content" backgroundColor={ASPHALT} />
      {/* Lane marking running down the left edge */}
      <View style={styles.laneTrack} pointerEvents="none">
        {ROAD_DASHES.map((_, i) => (
          <View key={i} style={styles.laneDash} />
        ))}
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingTop: insets.top + 5,
            paddingBottom: insets.bottom + 32,
          },
        ]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
      >
        {/* ---------------- Masthead ---------------- */}
        <View style={styles.masthead}>
          <View style={styles.mastheadTopRow}>
            <Text style={styles.cityLine}>Opol Misamis Oriental</Text>
            <SignalLamps state={signalState} />
          </View>
          <Text style={styles.wordmark}>RTMO</Text>
          <Text style={styles.wordmarkSub}>
            Road Traffic Management Office
          </Text>
        </View>

        {/* ---------------- Citation-slip card ---------------- */}
        <View style={styles.slipWrap}>
          <View style={styles.slip}>
            <View style={styles.slipHead}>
              <View style={styles.logoBadge}>
                <Image
                  source={rtmoLogo}
                  style={styles.logoImage}
                  resizeMode="contain"
                />
              </View>
              <View style={styles.slipHeadText}>
                <Text style={styles.slipTitle}>Enforcer sign in</Text>
                <Text style={styles.slipSubtitle}>
                  Use your assigned account to start your shift.
                </Text>
              </View>
            </View>

            <View style={styles.divider} />

            <View style={styles.form}>
              <Input
                label="Email Address"
                value={email}
                onChangeText={setEmail}
                placeholder="enforcer@rtmo.gov.ph"
                keyboardType="email-address"
                autoCapitalize="none"
                leftIcon={
                  <Ionicons name="mail-outline" size={20} color="#8A90A6" />
                }
              />

              <Input
                label="Password"
                value={password}
                onChangeText={setPassword}
                placeholder="••••••••"
                secureTextEntry={!showPassword}
                leftIcon={
                  <Ionicons
                    name="lock-closed-outline"
                    size={20}
                    color="#8A90A6"
                  />
                }
                rightIcon={
                  <Ionicons
                    name={showPassword ? "eye-off-outline" : "eye-outline"}
                    size={20}
                    color="#8A90A6"
                  />
                }
                onRightIconPress={toggleShowPassword}
              />

              <Button
                title="Sign In"
                onPress={handleLogin}
                loading={loading}
                style={styles.signInButton}
              />

              <TouchableOpacity
                onPress={() => router.push("/forgot-password")}
                style={styles.forgotPasswordLink}
                hitSlop={8}
              >
                <Text style={styles.forgotPasswordText}>Forgot password?</Text>
              </TouchableOpacity>

              {showBiometricButton ? (
                <TouchableOpacity
                  style={[
                    styles.biometricButton,
                    biometricInProgress && styles.biometricButtonDisabled,
                  ]}
                  onPress={handleBiometricLogin}
                  disabled={biometricInProgress}
                  activeOpacity={0.7}
                >
                  <View style={styles.biometricIcon}>
                    <Ionicons name="finger-print" size={24} color={ASPHALT} />
                  </View>
                  <Text style={styles.biometricButtonText}>
                    {biometricInProgress
                      ? "Authenticating…"
                      : "Sign in with fingerprint"}
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </View>
        </View>

        {/* ---------------- Notice ---------------- */}
        <View style={styles.notice}>
          <Ionicons
            name="information-circle-outline"
            size={18}
            color={LANE_YELLOW}
          />
          <Text style={styles.noticeText}>
            Enforcer accounts work on the mobile app only. Admin and staff sign
            in on the web.
          </Text>
        </View>

        <Text style={styles.footerText}>
          &copy; {new Date().getFullYear()} RTMO, Opol Mis. Or.
        </Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: ASPHALT },

  /* Lane marking */
  laneTrack: {
    position: "absolute",
    left: 16,
    top: 0,
    bottom: 0,
    width: 5,
    overflow: "hidden",
    alignItems: "center",
  },
  laneDash: {
    width: 5,
    height: 30,
    marginBottom: 26,
    borderRadius: 2,
    backgroundColor: LANE_YELLOW,
    opacity: 0.85,
  },

  scrollContent: {
    flexGrow: 1,
    paddingLeft: 44,
    paddingRight: 20,
  },

  /* Masthead */
  masthead: { marginBottom: 28 },
  mastheadTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  cityLine: {
    fontSize: 13,
    fontWeight: "600",
    color: LANE_YELLOW,
  },
  signalHousing: {
    flexDirection: "row",
    backgroundColor: "#0B0C0F",
    paddingHorizontal: 8,
    paddingVertical: 8,
    borderRadius: 4,
  },
  lampSlot: {
    width: 14,
    height: 14,
    marginHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  lamp: { width: 14, height: 14, borderRadius: 7 },
  lampLit: { position: "absolute" },
  lampHalo: {
    position: "absolute",
    width: 26,
    height: 26,
    borderRadius: 13,
  },
  wordmark: {
    fontSize: 64,
    fontWeight: "900",
    letterSpacing: -2,
    color: "#ffffff",
    lineHeight: 68,
  },
  wordmarkSub: {
    fontSize: 14,
    color: "#9AA1B5",
    marginTop: 2,
  },

  /* Square white login card */
  slipWrap: { position: "relative" },
  slip: {
    backgroundColor: "#ffffff",
    borderRadius: 0,
    paddingBottom: 24,
  },
  slipHead: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingTop: 22,
    paddingBottom: 18,
  },
  logoBadge: {
    width: 60,
    height: 60,
    borderRadius: 0,
    backgroundColor: "#ffffff",
    justifyContent: "center",
    alignItems: "center",
    borderWidth: 2,
    borderColor: INK,
    marginRight: 14,
  },
  logoImage: { width: 44, height: 44 },
  slipHeadText: { flex: 1 },
  slipTitle: {
    fontSize: 22,
    fontWeight: "800",
    color: INK,
    letterSpacing: -0.4,
  },
  slipSubtitle: {
    fontSize: 13,
    color: "#5B617A",
    marginTop: 3,
    lineHeight: 18,
  },

  divider: {
    height: 2,
    backgroundColor: INK,
    marginBottom: 18,
  },

  form: { paddingHorizontal: 20 },

  signInButton: {
    marginTop: 10,
    backgroundColor: INK,
    borderRadius: 0,
  },

  forgotPasswordLink: {
    alignSelf: "center",
    marginTop: 16,
    paddingVertical: 4,
  },
  forgotPasswordText: {
    fontSize: 14,
    color: INK,
    fontWeight: "700",
  },

  biometricButton: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 18,
    padding: 8,
    paddingRight: 18,
    borderRadius: 0,
    borderWidth: 2,
    borderColor: ASPHALT,
    backgroundColor: "#ffffff",
  },
  biometricIcon: {
    width: 44,
    height: 44,
    borderRadius: 0,
    backgroundColor: LANE_YELLOW,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },
  biometricButtonDisabled: { opacity: 0.6 },
  biometricButtonText: {
    flex: 1,
    fontSize: 15,
    fontWeight: "700",
    color: ASPHALT,
  },

  /* Notice */
  notice: {
    flexDirection: "row",
    alignItems: "flex-start",
    marginTop: 30,
    paddingHorizontal: 4,
  },
  noticeText: {
    flex: 1,
    marginLeft: 10,
    fontSize: 13,
    color: "#B4BACB",
    lineHeight: 19,
  },

  footerText: {
    fontSize: 11,
    color: "#6C7388",
    marginTop: 28,
  },
});

export default LoginScreen;