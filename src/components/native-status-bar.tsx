'use client';

import { useComputedColorScheme } from '@mantine/core';
import { useEffect } from 'react';

/** What the Capacitor bridge puts on `window` inside the mobile shell (mobile/). */
interface CapacitorBridge {
  isNativePlatform?: () => boolean;
  Plugins?: {
    StatusBar?: { setStyle: (options: { style: 'DARK' | 'LIGHT' }) => Promise<void> };
  };
}

/**
 * Asks the native status bar for glyphs that match the page. A browser has no
 * bridge, so nothing happens there. `Style.Dark` is light text on a dark
 * background; `Style.Light` is dark text on a light background.
 */
export function applyNativeStatusBar(host: Window, scheme: 'light' | 'dark'): void {
  const bridge = (host as Window & { Capacitor?: CapacitorBridge }).Capacitor;
  const statusBar = bridge?.Plugins?.StatusBar;
  if (!bridge?.isNativePlatform?.() || !statusBar) {
    return;
  }
  try {
    void statusBar.setStyle({ style: scheme === 'dark' ? 'DARK' : 'LIGHT' }).catch(() => {});
  } catch {
    // A shell built without the status-bar plugin keeps the system default.
  }
}

/**
 * iOS draws the status bar glyphs in the *system* appearance. This app can be
 * light on a dark phone, which leaves white glyphs on a white page.
 */
export function NativeStatusBar() {
  const scheme = useComputedColorScheme('light');

  useEffect(() => {
    applyNativeStatusBar(window, scheme);
  }, [scheme]);

  return null;
}
