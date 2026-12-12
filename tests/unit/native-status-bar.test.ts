import { describe, expect, it, vi } from 'vitest';

import { applyNativeStatusBar } from '@/components/native-status-bar';

/** A window with whatever bridge the test wants on it. */
function hostWith(bridge: unknown): Window {
  return { Capacitor: bridge } as unknown as Window;
}

describe('applyNativeStatusBar', () => {
  it('sets light glyphs on a dark page', () => {
    const setStyle = vi.fn().mockResolvedValue(undefined);
    applyNativeStatusBar(
      hostWith({ isNativePlatform: () => true, Plugins: { StatusBar: { setStyle } } }),
      'dark',
    );
    expect(setStyle).toHaveBeenCalledWith({ style: 'DARK' });
  });

  it('sets dark glyphs on a light page', () => {
    const setStyle = vi.fn().mockResolvedValue(undefined);
    applyNativeStatusBar(
      hostWith({ isNativePlatform: () => true, Plugins: { StatusBar: { setStyle } } }),
      'light',
    );
    expect(setStyle).toHaveBeenCalledWith({ style: 'LIGHT' });
  });

  it('does nothing in a browser', () => {
    const setStyle = vi.fn().mockResolvedValue(undefined);
    // A Capacitor bridge object exists on the web build too, but it is not native.
    applyNativeStatusBar(
      hostWith({ isNativePlatform: () => false, Plugins: { StatusBar: { setStyle } } }),
      'dark',
    );
    applyNativeStatusBar(hostWith(undefined), 'light');
    expect(setStyle).not.toHaveBeenCalled();
  });

  it('survives a shell built without the status-bar plugin', () => {
    expect(() =>
      applyNativeStatusBar(hostWith({ isNativePlatform: () => true, Plugins: {} }), 'dark'),
    ).not.toThrow();
  });
});
