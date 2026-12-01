// rtmo-mobile/app/(app)/_layout.tsx
import React, { useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Platform,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Stack, useRouter, useSegments } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BottomTabBarHeightContext } from "@react-navigation/bottom-tabs";

/* ------------------------------------------------------------------ */
/* Palette                                                             */
/* ------------------------------------------------------------------ */

const NAVY = "#16233F";
const GOLD = "#F0B429";
const MUTED = "#8B93A5";
const LINE = "#2A303B";
const TEXT = "#F4F5F7";

/* ------------------------------------------------------------------ */
/* Tab definitions                                                     */
/* ------------------------------------------------------------------ */

interface TabDef {
  name: string;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  iconActive: keyof typeof Ionicons.glyphMap;
}

const TABS: TabDef[] = [
  {
    name: "dashboard",
    label: "Home",
    icon: "home-outline",
    iconActive: "home",
  },
  {
    name: "encode-violation",
    label: "Encode",
    icon: "create-outline",
    iconActive: "create",
  },
  {
    name: "my-tickets",
    label: "Tickets",
    icon: "ticket-outline",
    iconActive: "ticket",
  },
  {
    name: "attendance",
    label: "Duty",
    icon: "time-outline",
    iconActive: "time",
  },
  {
    name: "schedules",
    label: "Schedule",
    icon: "calendar-outline",
    iconActive: "calendar",
  },
  {
    name: "location-tracking",
    label: "Location",
    icon: "location-outline",
    iconActive: "location",
  },
  {
    name: "offline-database",
    label: "Offline",
    icon: "server-outline",
    iconActive: "server",
  },
  {
    name: "profile",
    label: "Profile",
    icon: "person-outline",
    iconActive: "person",
  },
];

/** Routes that hide the tab bar (full-screen flows). */
const HIDE_TAB_BAR = new Set<string>([
  "ticket-detail",
  "bluetooth-print",
  "create-violator",
  "create-vehicle",
  "violatorsScreen"
]);

/* ------------------------------------------------------------------ */
/* Layout                                                              */
/* ------------------------------------------------------------------ */

export default function AppLayout() {
  const router = useRouter();
  const segments = useSegments();
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ScrollView>(null);

  const appIdx = segments.indexOf("(app)");
  const activeRoute: string | null =
    appIdx !== -1 ? (segments[appIdx + 1] ?? null) : null;

  const showTabBar = activeRoute !== null && !HIDE_TAB_BAR.has(activeRoute);

  // Measured height of the custom tab bar. Screens read this through
  // BottomTabBarHeightContext to pad their content so nothing sits under it.
  const [tabBarHeight, setTabBarHeight] = useState(0);

  const [tabLayouts, setTabLayouts] = useState<
    Record<string, { x: number; width: number }>
  >({});

  useEffect(() => {
    if (!activeRoute || !showTabBar) return;
    const layout = tabLayouts[activeRoute];
    if (!layout || !scrollRef.current) return;
    const screenCenter = layout.x + layout.width / 2;
    scrollRef.current.scrollTo({
      x: Math.max(0, screenCenter - 180),
      animated: true,
    });
  }, [activeRoute, showTabBar, tabLayouts]);

  const handleTabPress = (tabName: string): void => {
    if (tabName === activeRoute) return;
    router.push(`/${tabName}` as never);
  };

  return (
    <SafeAreaView style={styles.root}>
      <BottomTabBarHeightContext.Provider
        value={showTabBar ? tabBarHeight : 0}
      >
      <Stack
        screenOptions={{
          headerShown: false,

          // --- Upward slide between screens ----------------------
          // Every push rises up from the bottom edge.
          animation: "slide_from_bottom",

          // iOS: allow the swipe-down-to-dismiss gesture.
          gestureEnabled: true,
          gestureDirection: "vertical",
          fullScreenGestureEnabled: true,

          // Keep the incoming screen opaque from the first frame so
          // there's no white flash under the rising card.
          contentStyle: { backgroundColor: "#F5F6F8" },

          // Slightly snappier than the default 350ms so rapid tab taps
          // don't queue up.
          animationDuration: 260,

          // On Android, use the same slide. Prevents the default fade
          // from overriding our animation string.
          animationTypeForReplace: "push",
        }}
      >
        <Stack.Screen name="dashboard" />
        <Stack.Screen name="encode-violation" />
        <Stack.Screen name="create-violator" />
        <Stack.Screen name="create-vehicle" />
        <Stack.Screen name="violatorsScreen" />
        <Stack.Screen name="my-tickets" />
        <Stack.Screen name="ticket-detail" />
        <Stack.Screen name="attendance" />
        <Stack.Screen name="schedules" />
        <Stack.Screen name="location-tracking" />
        <Stack.Screen name="bluetooth-print" />
        <Stack.Screen name="offline-database" />
        <Stack.Screen name="profile" />
      </Stack>
      </BottomTabBarHeightContext.Provider>

      {showTabBar ? (
        <View
          style={[styles.tabBarWrap, { paddingBottom: insets.bottom + 6 }]}
          onLayout={(e) => {
            const h = Math.round(e.nativeEvent.layout.height);
            setTabBarHeight((prev) => (prev === h ? prev : h));
          }}
        >
          <ScrollView
            ref={scrollRef}
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.tabStrip}
            bounces={false}
          >
            {TABS.map((tab) => {
              const isActive = activeRoute === tab.name;
              return (
                <TouchableOpacity
                  key={tab.name}
                  style={styles.tabItem}
                  onPress={() => handleTabPress(tab.name)}
                  activeOpacity={0.7}
                  onLayout={(e) => {
                    const { x, width } = e.nativeEvent.layout;
                    setTabLayouts((prev) =>
                      prev[tab.name]?.x === x &&
                        prev[tab.name]?.width === width
                        ? prev
                        : { ...prev, [tab.name]: { x, width } },
                    );
                  }}
                >
                  <View
                    style={[
                      styles.tabIconWrap,
                      isActive && styles.tabIconWrapActive,
                    ]}
                  >
                    <Ionicons
                      name={isActive ? tab.iconActive : tab.icon}
                      size={20}
                      color={isActive ? NAVY : MUTED}
                    />
                  </View>
                  <Text
                    style={[
                      styles.tabLabel,
                      isActive && styles.tabLabelActive,
                    ]}
                    numberOfLines={1}
                  >
                    {tab.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </View>
      ) : null}
    </SafeAreaView>
  );
}

/* ------------------------------------------------------------------ */
/* Styles                                                              */
/* ------------------------------------------------------------------ */

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#F5F6F8" },

  tabBarWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: NAVY,
    borderTopWidth: 1,
    borderTopColor: LINE,
    paddingTop: 6,
    ...Platform.select({
      ios: {
        shadowColor: "#000",
        shadowOffset: { width: 0, height: -2 },
        shadowOpacity: 0.08,
        shadowRadius: 8,
      },
      android: { elevation: 8 },
    }),
  },

  tabStrip: {
    paddingHorizontal: 8,
    alignItems: "center",
  },

  tabItem: {
    width: 76,
    alignItems: "center",
    paddingVertical: 4,
    gap: 2,
  },

  tabIconWrap: {
    width: 40,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  tabIconWrapActive: { backgroundColor: GOLD },

  tabLabel: {
    fontSize: 10,
    color: MUTED,
    fontWeight: "600",
    letterSpacing: 0.3,
  },
  tabLabelActive: { color: TEXT },
});