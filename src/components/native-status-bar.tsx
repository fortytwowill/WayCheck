"use client";

import { useComputedColorScheme } from "@mantine/core";
import { useEffect } from "react";

/** What the Capacitor bridge puts on `window` inside the mobile shell (mobile/). */
interface CapacitorBridge {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  Plugins?: {
    StatusBar?: {
      setStyle: (options: { style: "DARK" | "LIGHT" }) => Promise<void>;
      setBackgroundColor: (options: { color: string }) => Promise<void>;
      setOverlaysWebView: (options: { overlay: boolean }) => Promise<void>;
    };
  };
}

/**
 * `#242424`, `rgb(20, 20, 20)` or `rgba(20, 20, 20, 1)` to `#141414`; null for
 * anything else, transparency included.
 */
export function toHexColour(value: string): string | null {
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(value.trim());
  if (hex?.[1]) {
    const digits = hex[1].length === 3 ? hex[1].replace(/./g, "$&$&") : hex[1];
    return `#${digits.toLowerCase()}`;
  }
  const match = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(
    value.trim(),
  );
  if (!match) {
    return null;
  }
  if (match[4] !== undefined && Number(match[4]) < 1) {
    return null;
  }
  return `#${match
    .slice(1, 4)
    .map((part) => Number(part).toString(16).padStart(2, "0"))
    .join("")}`;
}

/**
 * Asks the native status bar for glyphs and a background that match the page.
 * A browser has no bridge, so nothing happens there. `Style.Dark` is light text
 * on a dark background; `Style.Light` is dark text on a light background.
 */
export function applyNativeStatusBar(
  host: Window,
  scheme: "light" | "dark",
  background: string | null,
): void {
  const bridge = (host as Window & { Capacitor?: CapacitorBridge }).Capacitor;
  const statusBar = bridge?.Plugins?.StatusBar;
  if (!bridge?.isNativePlatform?.() || !statusBar) {
    return;
  }
  try {
    void statusBar
      .setStyle({ style: scheme === "dark" ? "DARK" : "LIGHT" })
      .catch(() => {});
    // iOS has no status bar background. Android paints one only when the WebView
    // does not sit under the bar, so stop the overlay first.
    if (bridge.getPlatform?.() === "android") {
      void statusBar.setOverlaysWebView({ overlay: false }).catch(() => {});
      if (background) {
        void statusBar
          .setBackgroundColor({ color: background })
          .catch(() => {});
      }
    }
  } catch {
    // A shell built without the status-bar plugin keeps the system default.
  }
}

/**
 * iOS draws the status bar glyphs in the *system* appearance. This app can be
 * light on a dark phone, which leaves white glyphs on a white page.
 */
export function NativeStatusBar() {
  const scheme = useComputedColorScheme("light");

  useEffect(() => {
    // Mantine keeps the page colour in --mantine-color-body; the body's own
    // background can still be transparent at this point.
    const root = getComputedStyle(document.documentElement);
    const background =
      toHexColour(root.getPropertyValue("--mantine-color-body")) ??
      toHexColour(getComputedStyle(document.body).backgroundColor);
    applyNativeStatusBar(window, scheme, background);
  }, [scheme]);

  return null;
}
