
import React, { useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  TouchableOpacity,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Alert,
  ActivityIndicator,
  Keyboard,
  Image,
  StatusBar,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";

import Input from "../components/Input";
import Button from "../components/Button";
import {
  requestDeviceSwitch,
  verifyDeviceSwitch,
} from "../api/client";
import { useAuth } from "../contexts/AuthContext";

const rtmoLogo = require("../../assets/rtmo-logo.png");

const NAVY = "#16233F";
const YELLOW = "#FFC72C";
const MUTED = "#5B6784";
const LINE = "#D9DEEA";
const WASH = "#F3F5FA";

const OTP_LENGTH = 6;

type Step = "idle" | "verify";

/* ------------------------------------------------------------------ */
/* Step tracker                                                        */
/* ------------------------------------------------------------------ */

const StepDot: React.FC<{ n: number; state: "done" | "active" | "todo" }> = ({
  n,
  state,
}) => (
  <View
    style={[
      styles.dot,
      state === "active" && styles.dotActive,
      state === "done" && styles.dotDone,
    ]}
  >
    {state === "done" ? (
      <Ionicons name="checkmark" size={16} color={NAVY} />
    ) : (
      <Text
        style={[styles.dotText, state === "active" && styles.dotTextActive]}
      >
        {n}
      </Text>
    )}
  </View>
);

const StepTracker: React.FC<{ step: Step }> = ({ step }) => (
  <View style={styles.tracker}>
    <StepDot n={1} state={step === "idle" ? "active" : "done"} />
    <View
      style={[styles.trackerLine, step === "verify" && styles.trackerLineDone]}
    />
    <StepDot n={2} state={step === "verify" ? "active" : "todo"} />
    <Text style={styles.trackerLabel}>
      {step === "idle" ? "Confirm your account" : "Enter the code"}
    </Text>
  </View>
);

/* ------------------------------------------------------------------ */
/* Screen                                                              */
/* ------------------------------------------------------------------ */

const DeviceSwitchScreen: React.FC = () => {
  const insets = useSafeAreaInsets();
  const { commitSession } = useAuth();
  const params = useLocalSearchParams<{ email?: string }>();

  const [step, setStep] = useState<Step>("idle");

  const [email, setEmail] = useState(params.email ?? "");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [maskedEmail, setMaskedEmail] = useState("");
  const [code, setCode] = useState("");
  const [codeFocused, setCodeFocused] = useState(false);
  const [attemptsRemaining, setAttemptsRemaining] = useState<number | null>(
    null,
  );

  const [loading, setLoading] = useState(false);
  const [verifying, setVerifying] = useState(false);

  const codeInputRef = useRef<TextInput>(null);

  const [secondsLeft, setSecondsLeft] = useState(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, []);

  const startCountdown = (secs: number): void => {
    if (timerRef.current) clearInterval(timerRef.current);
    setSecondsLeft(secs);
    timerRef.current = setInterval(() => {
      setSecondsLeft((s) => {
        if (s <= 1) {
          if (timerRef.current) clearInterval(timerRef.current);
          return 0;
        }
        return s - 1;
      });
    }, 1000);
  };

  /* ------------------------------------------------------------------ */
  /* Step 1 — request a code                                             */
  /* ------------------------------------------------------------------ */

  const handleRequestCode = async (): Promise<void> => {
    const trimmed = email.trim().toLowerCase();
    if (!trimmed || !password) {
      Alert.alert("Error", "Enter your email and password to continue.");
      return;
    }

    Keyboard.dismiss();
    setLoading(true);
    try {
      const res = await requestDeviceSwitch(trimmed, password);
      const body = res?.data ?? {};
      const cid: string | undefined = body.challenge_id;

      if (!cid) {
        Alert.alert("Error", body?.message || "Could not send code.");
        return;
      }

      setChallengeId(cid);
      setMaskedEmail(body.masked_email ?? trimmed);
      setCode("");
      setAttemptsRemaining(null);
      startCountdown(body.expires_in ?? 600);
      setStep("verify");
    } catch (err: any) {
      const status = err?.response?.status;
      const body = err?.response?.data;

      if (status === 429 && body?.code === "SWITCH_COOLDOWN") {
        Alert.alert(
          "Switching Locked",
          body?.message ||
          "You cannot switch devices yet. Please wait for the cooldown to end.",
        );
        return;
      }

      Alert.alert(
        "Could Not Send Code",
        body?.message || "Please try again.",
      );
    } finally {
      setLoading(false);
    }
  };

  /* ------------------------------------------------------------------ */
  /* Step 2 — verify the code                                            */
  /* ------------------------------------------------------------------ */

  const handleVerify = async (): Promise<void> => {
    if (!challengeId) {
      Alert.alert("Error", "Session expired. Request a new code.");
      setStep("idle");
      return;
    }
    if (code.length !== OTP_LENGTH) {
      Alert.alert("Error", `Enter the ${OTP_LENGTH}-digit code.`);
      return;
    }

    Keyboard.dismiss();
    setVerifying(true);
    try {
      const res = await verifyDeviceSwitch({ challengeId, code });
      const body = res?.data ?? {};
      const token: string | undefined = body.token;
      const user = body.user;

      if (!token || !user) {
        Alert.alert("Error", "Server response was incomplete.");
        return;
      }

      await commitSession(token, user, email.trim().toLowerCase());

      Alert.alert(
        "Device Switched",
        "Your other device has been signed out. You're now signed in on this device.",
        [
          {
            text: "Continue",
            onPress: () => router.replace("/dashboard"),
          },
        ],
        { cancelable: false },
      );
    } catch (err: any) {
      const status = err?.response?.status;
      const body = err?.response?.data;
      const msg = body?.message || "Verification failed.";

      if (typeof body?.attempts_remaining === "number") {
        setAttemptsRemaining(body.attempts_remaining);
      }

      if (status === 429 && body?.code === "SWITCH_COOLDOWN") {
        Alert.alert("Switching Locked", msg);
        return;
      }

      if (
        status === 422 &&
        /expired|invalid or expired/i.test(String(msg))
      ) {
        Alert.alert("Code Expired", String(msg), [
          {
            text: "OK",
            onPress: () => {
              setStep("idle");
              setCode("");
              setChallengeId(null);
            },
          },
        ]);
        return;
      }

      Alert.alert("Verification Failed", String(msg));
    } finally {
      setVerifying(false);
    }
  };

  const formatCountdown = (s: number): string => {
    const m = Math.floor(s / 60);
    const sec = s % 60;
    return `${m}:${String(sec).padStart(2, "0")}`;
  };

  /* ------------------------------------------------------------------ */
  /* Render                                                              */
  /* ------------------------------------------------------------------ */

  const isCodeComplete = code.length === OTP_LENGTH;
  const activeIndex = Math.min(code.length, OTP_LENGTH - 1);

  return (
    <KeyboardAvoidingView
      style={styles.container}
      // iOS needs "padding"; Android resizes the window itself (Expo default).
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <StatusBar barStyle="light-content" backgroundColor={NAVY} />

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
      >
        {/* ---------------- Header ---------------- */}
        <View style={[styles.header, { paddingTop: insets.top + 12 }]}>
          <View style={styles.topRow}>
            <TouchableOpacity
              onPress={() => router.back()}
              style={styles.backBtn}
              hitSlop={8}
              activeOpacity={0.7}
            >
              <Ionicons name="chevron-back" size={22} color="#ffffff" />
            </TouchableOpacity>
            <View style={styles.logoChip}>
              <Image
                source={rtmoLogo}
                style={styles.logoImage}
                resizeMode="contain"
              />
            </View>
          </View>

          <StepTracker step={step} />

          <Text style={styles.title}>
            {step === "idle" ? "Move to this device" : "Enter your code"}
          </Text>
          <Text style={styles.subtitle}>
            {step === "idle" ? (
              "Your account is signed in on another device. Confirm it's you and we'll email a 6-digit code."
            ) : (
              <>
                We sent a {OTP_LENGTH}-digit code to{" "}
                <Text style={styles.subtitleStrong}>{maskedEmail}</Text>.
              </>
            )}
          </Text>
        </View>

        {/* ---------------- Sheet ---------------- */}
        <View style={[styles.sheet, { paddingBottom: insets.bottom + 24 }]}>
          {/* ================= STEP 1 — CONFIRM ACCOUNT ================= */}
          {step === "idle" ? (
            <>
              {/* Transfer strip: other device → this device */}
              <View style={styles.transfer}>
                <View style={styles.deviceCol}>
                  <View style={styles.deviceBox}>
                    <Ionicons
                      name="phone-portrait-outline"
                      size={26}
                      color={MUTED}
                    />
                  </View>
                  <Text style={styles.deviceLabel}>Other device</Text>
                </View>

                <View style={styles.transferPath}>
                  <View style={styles.transferDot} />
                  <View style={styles.transferDot} />
                  <View style={styles.transferDot} />
                  <Ionicons name="arrow-forward" size={18} color={NAVY} />
                </View>

                <View style={styles.deviceCol}>
                  <View style={[styles.deviceBox, styles.deviceBoxHere]}>
                    <Ionicons name="phone-portrait" size={26} color={NAVY} />
                  </View>
                  <Text style={[styles.deviceLabel, styles.deviceLabelHere]}>
                    This device
                  </Text>
                </View>
              </View>

              <Input
                label="Email Address"
                value={email}
                onChangeText={setEmail}
                placeholder="enforcer@rtmo.gov.ph"
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                editable={!loading}
                leftIcon={
                  <Ionicons name="mail-outline" size={20} color="#94A3B8" />
                }
              />

              <Input
                label="Password"
                value={password}
                onChangeText={setPassword}
                placeholder="••••••••"
                secureTextEntry={!showPassword}
                editable={!loading}
                leftIcon={
                  <Ionicons
                    name="lock-closed-outline"
                    size={20}
                    color="#94A3B8"
                  />
                }
                rightIcon={
                  <Ionicons
                    name={showPassword ? "eye-off-outline" : "eye-outline"}
                    size={20}
                    color="#94A3B8"
                  />
                }
                onRightIconPress={() => setShowPassword((s) => !s)}
              />

              <Button
                title={loading ? "Sending…" : "Send Verification Code"}
                onPress={handleRequestCode}
                loading={loading}
                disabled={loading}
                style={styles.primaryButton}
              />

              <TouchableOpacity
                onPress={() => router.back()}
                style={styles.linkRow}
                hitSlop={8}
              >
                <Text style={styles.linkText}>
                  Changed your mind?{" "}
                  <Text style={styles.linkAccent}>Go back</Text>
                </Text>
              </TouchableOpacity>
            </>
          ) : null}

          {/* ================= STEP 2 — CODE ================= */}
          {step === "verify" ? (
            <>
              {/* ---- Six-box code entry ---- */}
              <Text style={styles.fieldLabel}>Verification Code</Text>
              <TouchableOpacity
                activeOpacity={1}
                onPress={() => codeInputRef.current?.focus()}
                style={styles.otpRow}
                disabled={verifying}
              >
                {Array.from({ length: OTP_LENGTH }).map((_, i) => {
                  const digit = code[i];
                  const isActive = codeFocused && i === activeIndex;
                  return (
                    <View
                      key={i}
                      style={[
                        styles.otpBox,
                        digit ? styles.otpBoxFilled : null,
                        isActive ? styles.otpBoxActive : null,
                      ]}
                    >
                      <Text style={styles.otpDigit}>{digit ?? ""}</Text>
                    </View>
                  );
                })}

                {/* Real input sits invisibly on top and receives the typing. */}
                <TextInput
                  ref={codeInputRef}
                  style={styles.otpHiddenInput}
                  value={code}
                  onChangeText={(t) =>
                    setCode(t.replace(/\D/g, "").slice(0, OTP_LENGTH))
                  }
                  onFocus={() => setCodeFocused(true)}
                  onBlur={() => setCodeFocused(false)}
                  keyboardType="number-pad"
                  maxLength={OTP_LENGTH}
                  editable={!verifying}
                  textContentType="oneTimeCode"
                  autoComplete="sms-otp"
                  caretHidden
                />
              </TouchableOpacity>

              {attemptsRemaining !== null && attemptsRemaining > 0 ? (
                <View style={styles.attemptsBadge}>
                  <Ionicons
                    name="alert-circle-outline"
                    size={14}
                    color="#7A5600"
                  />
                  <Text style={styles.attemptsText}>
                    {attemptsRemaining} attempt
                    {attemptsRemaining === 1 ? "" : "s"} remaining
                  </Text>
                </View>
              ) : null}

              <View style={styles.resendRow}>
                {secondsLeft > 0 ? (
                  <View style={styles.countdownWrap}>
                    <Ionicons name="time-outline" size={15} color={MUTED} />
                    <Text style={styles.countdownText}>
                      Code expires in {formatCountdown(secondsLeft)}
                    </Text>
                  </View>
                ) : (
                  <TouchableOpacity
                    onPress={handleRequestCode}
                    disabled={loading}
                    hitSlop={8}
                  >
                    <Text style={styles.resendLink}>
                      Didn't get it? Resend code
                    </Text>
                  </TouchableOpacity>
                )}
              </View>

              <Button
                title={verifying ? "Switching…" : "Switch Device"}
                onPress={handleVerify}
                loading={verifying}
                disabled={verifying || !isCodeComplete}
                style={styles.primaryButton}
              />

              <TouchableOpacity
                onPress={() => {
                  if (timerRef.current) clearInterval(timerRef.current);
                  setStep("idle");
                  setCode("");
                  setAttemptsRemaining(null);
                }}
                style={styles.linkRow}
                hitSlop={8}
              >
                <Text style={styles.linkText}>
                  Wrong email?{" "}
                  <Text style={styles.linkAccent}>Use a different one</Text>
                </Text>
              </TouchableOpacity>
            </>
          ) : null}

          {/* ---- What happens next ---- */}
          <View style={styles.note}>
            <Ionicons name="lock-closed-outline" size={18} color="#7A5600" />
            <Text style={styles.noteText}>
              {step === "idle"
                ? "Entering the code signs out your previous device and locks device switching for 12 hours."
                : "Once verified, your other device is signed out right away."}
            </Text>
          </View>

          <Text style={styles.footerText}>
            &copy; {new Date().getFullYear()} RTMO, Opol Mis. Or.
          </Text>
        </View>
      </ScrollView>

      {/* Blocking overlay while switching — keeps the user from tapping
          around mid-request. */}
      {verifying ? (
        <View style={styles.blockingOverlay} pointerEvents="auto">
          <View style={styles.blockingCard}>
            <ActivityIndicator size="large" color={NAVY} />
            <Text style={styles.blockingText}>Switching device…</Text>
          </View>
        </View>
      ) : null}
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: NAVY },
  scroll: { flex: 1, backgroundColor: NAVY },
  scrollContent: { flexGrow: 1 },

  /* Header */
  header: {
    paddingHorizontal: 22,
    paddingBottom: 34,
    backgroundColor: NAVY,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 26,
  },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.12)",
  },
  logoChip: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#ffffff",
    alignItems: "center",
    justifyContent: "center",
  },
  logoImage: { width: 28, height: 28 },

  /* Step tracker */
  tracker: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 20,
  },
  dot: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
    borderColor: "rgba(255,255,255,0.35)",
  },
  dotActive: { backgroundColor: YELLOW, borderColor: YELLOW },
  dotDone: { backgroundColor: YELLOW, borderColor: YELLOW },
  dotText: { fontSize: 13, fontWeight: "700", color: "rgba(255,255,255,0.7)" },
  dotTextActive: { color: NAVY },
  trackerLine: {
    width: 34,
    height: 2,
    backgroundColor: "rgba(255,255,255,0.25)",
  },
  trackerLineDone: { backgroundColor: YELLOW },
  trackerLabel: {
    marginLeft: 14,
    fontSize: 13,
    fontWeight: "600",
    color: "#C9D1E3",
  },

  title: {
    fontSize: 30,
    fontWeight: "800",
    color: "#ffffff",
    letterSpacing: -0.6,
    lineHeight: 36,
  },
  subtitle: {
    fontSize: 15,
    color: "#B4BED4",
    lineHeight: 22,
    marginTop: 8,
  },
  subtitleStrong: { color: "#ffffff", fontWeight: "700" },

  /* Bottom sheet */
  sheet: {
    flexGrow: 1,
    backgroundColor: "#ffffff",
    borderTopLeftRadius: 32,
    borderTopRightRadius: 32,
    paddingHorizontal: 22,
    paddingTop: 28,
  },

  /* Transfer strip */
  transfer: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "center",
    marginBottom: 26,
  },
  deviceCol: { alignItems: "center", width: 96 },
  deviceBox: {
    width: 60,
    height: 60,
    borderRadius: 18,
    backgroundColor: WASH,
    borderWidth: 1.5,
    borderColor: LINE,
    alignItems: "center",
    justifyContent: "center",
  },
  deviceBoxHere: { backgroundColor: YELLOW, borderColor: YELLOW },
  deviceLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: MUTED,
    marginTop: 8,
  },
  deviceLabelHere: { color: NAVY, fontWeight: "700" },
  transferPath: {
    flexDirection: "row",
    alignItems: "center",
    height: 60,
    paddingHorizontal: 6,
  },
  transferDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: LINE,
    marginRight: 6,
  },

  primaryButton: {
    marginTop: 8,
    backgroundColor: NAVY,
    borderRadius: 14,
  },

  linkRow: {
    alignItems: "center",
    marginTop: 18,
    paddingVertical: 4,
  },
  linkText: { fontSize: 14, color: MUTED },
  linkAccent: { color: NAVY, fontWeight: "700" },

  /* Code entry */
  fieldLabel: {
    fontSize: 14,
    fontWeight: "500",
    color: NAVY,
    marginBottom: 10,
  },
  otpRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    position: "relative",
  },
  otpBox: {
    flex: 1,
    height: 58,
    marginHorizontal: 3,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: LINE,
    backgroundColor: WASH,
    alignItems: "center",
    justifyContent: "center",
  },
  otpBoxFilled: { backgroundColor: "#ffffff", borderColor: NAVY },
  otpBoxActive: {
    backgroundColor: "#ffffff",
    borderColor: YELLOW,
    borderWidth: 2.5,
  },
  otpDigit: { fontSize: 24, fontWeight: "800", color: NAVY },
  otpHiddenInput: {
    ...StyleSheet.absoluteFillObject,
    opacity: 0.02,
    color: "transparent",
  },

  attemptsBadge: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    backgroundColor: "#FFF3CC",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    marginTop: 12,
  },
  attemptsText: {
    fontSize: 12,
    fontWeight: "700",
    color: "#7A5600",
    marginLeft: 6,
  },

  resendRow: {
    alignItems: "center",
    paddingVertical: 8,
    marginTop: 8,
    marginBottom: 14,
  },
  countdownWrap: { flexDirection: "row", alignItems: "center" },
  countdownText: { fontSize: 13, color: MUTED, marginLeft: 6 },
  resendLink: { fontSize: 14, fontWeight: "700", color: NAVY },

  /* Note */
  note: {
    flexDirection: "row",
    alignItems: "flex-start",
    backgroundColor: "#FFF6DA",
    borderRadius: 14,
    padding: 14,
    marginTop: 26,
  },
  noteText: {
    flex: 1,
    marginLeft: 10,
    fontSize: 13,
    lineHeight: 19,
    color: "#6B5200",
  },

  footerText: {
    fontSize: 11,
    color: "#98A0B5",
    textAlign: "center",
    marginTop: 22,
  },

  /* Blocking overlay */
  blockingOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(22,35,63,0.6)",
    alignItems: "center",
    justifyContent: "center",
  },
  blockingCard: {
    backgroundColor: "#ffffff",
    borderRadius: 20,
    paddingVertical: 24,
    paddingHorizontal: 32,
    alignItems: "center",
  },
  blockingText: {
    color: NAVY,
    fontSize: 14,
    fontWeight: "600",
    marginTop: 12,
  },
});

export default DeviceSwitchScreen;