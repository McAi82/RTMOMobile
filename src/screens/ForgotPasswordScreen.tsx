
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
import { router } from "expo-router";

import Input from "../components/Input";
import Button from "../components/Button";
import {
  requestPasswordReset,
  verifyPasswordReset,
} from "../api/client";

const rtmoLogo = require("../../assets/rtmo-logo.png");

const NAVY = "#16233F";
const YELLOW = "#FFC72C";
const MUTED = "#5B6784";
const LINE = "#D9DEEA";
const WASH = "#F3F5FA";

type Step = "email" | "verify";

const OTP_LENGTH = 6;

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
    <StepDot n={1} state={step === "email" ? "active" : "done"} />
    <View
      style={[styles.trackerLine, step === "verify" && styles.trackerLineDone]}
    />
    <StepDot n={2} state={step === "verify" ? "active" : "todo"} />
    <Text style={styles.trackerLabel}>
      {step === "email" ? "Verify your email" : "Set a new password"}
    </Text>
  </View>
);

/* ------------------------------------------------------------------ */
/* Screen                                                              */
/* ------------------------------------------------------------------ */

const ForgotPasswordScreen: React.FC = () => {
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState<Step>("email");

  // ---- Step 1 state ----
  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);

  // ---- Step 2 state ----
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [maskedEmail, setMaskedEmail] = useState("");
  const [code, setCode] = useState("");
  const [codeFocused, setCodeFocused] = useState(false);
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [attemptsRemaining, setAttemptsRemaining] = useState<number | null>(
    null,
  );

  const codeInputRef = useRef<TextInput>(null);

  // ---- Countdown ----
  const [secondsLeft, setSecondsLeft] = useState(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, []);

  const startCountdown = (seconds: number): void => {
    if (timerRef.current) clearInterval(timerRef.current);
    setSecondsLeft(seconds);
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

  const formatCountdown = (s: number): string => {
    const m = Math.floor(s / 60);
    const sec = s % 60;
    return `${m}:${String(sec).padStart(2, "0")}`;
  };

  /* ------------------------------------------------------------------ */
  /* Step 1 — request a reset code                                       */
  /* ------------------------------------------------------------------ */

  const handleRequestCode = async (): Promise<void> => {
    const trimmed = email.trim().toLowerCase();
    if (!trimmed) {
      Alert.alert("Error", "Please enter your email address.");
      return;
    }
    // Very light sanity check — the server does the real validation.
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      Alert.alert("Error", "That doesn't look like a valid email.");
      return;
    }

    Keyboard.dismiss();
    setSending(true);
    try {
      const res = await requestPasswordReset(trimmed);

      const body = res?.data;
      const cid: string | undefined = body?.challenge_id;
      const masked: string = body?.masked_email ?? trimmed;
      const expiresIn: number = body?.expires_in ?? 600;

      if (!cid) {
        Alert.alert(
          "Error",
          body?.message || "Could not start password reset. Try again.",
        );
        return;
      }

      setChallengeId(cid);
      setMaskedEmail(masked);
      setCode("");
      setAttemptsRemaining(null);
      startCountdown(expiresIn);
      setStep("verify");
    } catch (err: any) {
      const status = err?.response?.status;
      const msg =
        err?.response?.data?.message ||
        (status === 429
          ? "Too many reset codes requested. Please wait a few minutes."
          : "Could not send reset code. Please try again.");

      // Don't leak account existence: server returns 200 even for
      // unknown emails, so we only see this path for genuine failures.
      Alert.alert("Reset Failed", msg);
    } finally {
      setSending(false);
    }
  };

  /* ------------------------------------------------------------------ */
  /* Step 2 — verify code + set new password                             */
  /* ------------------------------------------------------------------ */

  const handleVerify = async (): Promise<void> => {
    if (!challengeId) {
      Alert.alert("Error", "Session expired. Please request a new code.");
      setStep("email");
      return;
    }

    if (code.length !== OTP_LENGTH) {
      Alert.alert("Error", `Please enter the ${OTP_LENGTH}-digit code.`);
      return;
    }
    if (password.length < 8) {
      Alert.alert("Error", "Password must be at least 8 characters long.");
      return;
    }
    if (password !== confirmPassword) {
      Alert.alert("Error", "Passwords do not match.");
      return;
    }

    Keyboard.dismiss();
    setVerifying(true);
    try {
      await verifyPasswordReset({
        challengeId,
        code,
        password,
        passwordConfirmation: confirmPassword,
      });

      // Success — the backend already nuked all sessions for this user.
      Alert.alert(
        "Password Reset",
        "Your password has been changed. Please sign in with your new password.",
        [
          {
            text: "OK",
            onPress: () => {
              router.replace("/login");
            },
          },
        ],
        { cancelable: false },
      );
    } catch (err: any) {
      const status = err?.response?.status;
      const body = err?.response?.data;
      const msg = body?.message || "Verification failed. Please try again.";

      // Server tells us how many attempts are left on wrong code.
      if (typeof body?.attempts_remaining === "number") {
        setAttemptsRemaining(body.attempts_remaining);
        if (body.attempts_remaining <= 0) {
          Alert.alert(
            "Too Many Attempts",
            "Please request a new reset code.",
            [
              {
                text: "OK",
                onPress: () => {
                  setCode("");
                  setPassword("");
                  setConfirmPassword("");
                  setAttemptsRemaining(null);
                  setStep("email");
                },
              },
            ],
          );
          return;
        }
      }

      // 422 with a reason like "Code expired" → push back to step 1.
      if (
        status === 422 &&
        /expired|invalid or expired challenge/i.test(String(msg))
      ) {
        Alert.alert("Code Expired", String(msg), [
          {
            text: "OK",
            onPress: () => {
              setCode("");
              setPassword("");
              setConfirmPassword("");
              setAttemptsRemaining(null);
              setStep("email");
            },
          },
        ]);
        return;
      }

      Alert.alert("Reset Failed", String(msg));
    } finally {
      setVerifying(false);
    }
  };

  /* ------------------------------------------------------------------ */
  /* Resend / back                                                       */
  /* ------------------------------------------------------------------ */

  const handleResend = async (): Promise<void> => {
    if (secondsLeft > 0) return;
    // Just re-trigger step 1 with the same email.
    await handleRequestCode();
  };

  const handleBack = (): void => {
    if (step === "verify") {
      Alert.alert(
        "Cancel reset?",
        "Your code will no longer be valid if you go back.",
        [
          { text: "Stay", style: "cancel" },
          {
            text: "Cancel",
            style: "destructive",
            onPress: () => {
              if (timerRef.current) clearInterval(timerRef.current);
              setStep("email");
              setChallengeId(null);
              setCode("");
              setPassword("");
              setConfirmPassword("");
              setAttemptsRemaining(null);
            },
          },
        ],
      );
    } else {
      router.back();
    }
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
              onPress={handleBack}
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
            {step === "email" ? "Forgot your password?" : "Enter your code"}
          </Text>
          <Text style={styles.subtitle}>
            {step === "email" ? (
              "Enter your account email and we'll send you a 6-digit code to reset it."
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
          {/* ================= STEP 1 — EMAIL ================= */}
          {step === "email" ? (
            <>
              <Input
                label="Email Address"
                value={email}
                onChangeText={setEmail}
                placeholder="enforcer@rtmo.gov.ph"
                keyboardType="email-address"
                autoCapitalize="none"
                editable={!sending}
                leftIcon={
                  <Ionicons name="mail-outline" size={20} color="#94A3B8" />
                }
              />

              <Button
                title={sending ? "Sending…" : "Send Reset Code"}
                onPress={handleRequestCode}
                loading={sending}
                disabled={sending}
                style={styles.primaryButton}
              />

              <TouchableOpacity
                onPress={() => router.back()}
                style={styles.linkRow}
                hitSlop={8}
              >
                <Text style={styles.linkText}>
                  Remembered it?{" "}
                  <Text style={styles.linkAccent}>Back to Sign In</Text>
                </Text>
              </TouchableOpacity>
            </>
          ) : null}

          {/* ================= STEP 2 — CODE + NEW PASSWORD ================= */}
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
                  <Text style={styles.attemptsBadgeText}>
                    {attemptsRemaining} attempt
                    {attemptsRemaining === 1 ? "" : "s"} remaining
                  </Text>
                </View>
              ) : null}

              {/* ---- Countdown / resend ---- */}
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
                    onPress={handleResend}
                    disabled={sending}
                    hitSlop={8}
                  >
                    <Text style={styles.resendLink}>
                      Didn't receive it? Resend code
                    </Text>
                  </TouchableOpacity>
                )}
              </View>

              {/* ---- New password ---- */}
              <Input
                label="New Password"
                value={password}
                onChangeText={setPassword}
                placeholder="At least 8 characters"
                secureTextEntry={!showPassword}
                editable={!verifying}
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

              <Input
                label="Confirm New Password"
                value={confirmPassword}
                onChangeText={setConfirmPassword}
                placeholder="Re-enter your password"
                secureTextEntry={!showPassword}
                editable={!verifying}
                leftIcon={
                  <Ionicons
                    name="lock-closed-outline"
                    size={20}
                    color="#94A3B8"
                  />
                }
                error={
                  confirmPassword.length > 0 && password !== confirmPassword
                    ? "Passwords do not match"
                    : undefined
                }
              />

              <Button
                title={verifying ? "Resetting…" : "Reset Password"}
                onPress={handleVerify}
                loading={verifying}
                disabled={verifying || !isCodeComplete}
                style={styles.primaryButton}
              />

              <TouchableOpacity
                onPress={() => {
                  if (timerRef.current) clearInterval(timerRef.current);
                  setStep("email");
                  setCode("");
                  setPassword("");
                  setConfirmPassword("");
                  setAttemptsRemaining(null);
                }}
                style={styles.linkRow}
                hitSlop={8}
              >
                <Text style={styles.linkText}>
                  Wrong email? <Text style={styles.linkAccent}>Change it</Text>
                </Text>
              </TouchableOpacity>
            </>
          ) : null}

          {/* ---- Security note ---- */}
          <View style={styles.note}>
            <Ionicons
              name="shield-checkmark-outline"
              size={18}
              color="#7A5600"
            />
            <Text style={styles.noteText}>
              {step === "email"
                ? "Reset codes are time-limited. Requesting too many in a row will temporarily block new codes."
                : "For your security, resetting your password signs you out of every device."}
            </Text>
          </View>

          <Text style={styles.footerText}>
            &copy; {new Date().getFullYear()} RTMO, Opol Mis. Or.
          </Text>
        </View>
      </ScrollView>

      {/* Blocking overlay while verifying — keeps the user from tapping
          around mid-request. */}
      {verifying ? (
        <View style={styles.blockingOverlay} pointerEvents="auto">
          <View style={styles.blockingCard}>
            <ActivityIndicator size="large" color={NAVY} />
            <Text style={styles.blockingOverlayText}>Resetting password…</Text>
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
  attemptsBadgeText: {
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

  /* Security note */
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
  blockingOverlayText: {
    color: NAVY,
    fontSize: 14,
    fontWeight: "600",
    marginTop: 12,
  },
});

export default ForgotPasswordScreen;