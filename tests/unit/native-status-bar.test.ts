import { describe, expect, it, vi } from "vitest";

import {
  applyNativeStatusBar,
  toHexColour,
} from "@/components/native-status-bar";

/** A window with whatever bridge the test wants on it. */
function hostWith(bridge: unknown): Window {
  return { Capacitor: bridge } as unknown as Window;
}

function androidBridge() {
  return {
    isNativePlatform: () => true,
    getPlatform: () => "android",
    Plugins: {
      StatusBar: {
        setStyle: vi.fn().mockResolvedValue(undefined),
        setBackgroundColor: vi.fn().mockResolvedValue(undefined),
        setOverlaysWebView: vi.fn().mockResolvedValue(undefined),
      },
    },
  };
}

describe("applyNativeStatusBar", () => {
  it("sets light glyphs and the page colour on a dark Android page", () => {
    const bridge = androidBridge();
    applyNativeStatusBar(hostWith(bridge), "dark", "#141414");
    const statusBar = bridge.Plugins.StatusBar;
    expect(statusBar.setStyle).toHaveBeenCalledWith({ style: "DARK" });
    expect(statusBar.setOverlaysWebView).toHaveBeenCalledWith({
      overlay: false,
    });
    expect(statusBar.setBackgroundColor).toHaveBeenCalledWith({
      color: "#141414",
    });
  });

  it("sets dark glyphs on a light page", () => {
    const bridge = androidBridge();
    applyNativeStatusBar(hostWith(bridge), "light", "#ffffff");
    expect(bridge.Plugins.StatusBar.setStyle).toHaveBeenCalledWith({
      style: "LIGHT",
    });
  });

  it("leaves the iOS status bar background alone", () => {
    const bridge = androidBridge();
    bridge.getPlatform = () => "ios";
    applyNativeStatusBar(hostWith(bridge), "dark", "#141414");
    expect(bridge.Plugins.StatusBar.setStyle).toHaveBeenCalled();
    expect(bridge.Plugins.StatusBar.setOverlaysWebView).not.toHaveBeenCalled();
    expect(bridge.Plugins.StatusBar.setBackgroundColor).not.toHaveBeenCalled();
  });

  it("does nothing in a browser", () => {
    const bridge = androidBridge();
    bridge.isNativePlatform = () => false;
    applyNativeStatusBar(hostWith(bridge), "dark", "#141414");
    applyNativeStatusBar(hostWith(undefined), "light", null);
    expect(bridge.Plugins.StatusBar.setStyle).not.toHaveBeenCalled();
  });

  it("survives a shell built without the status-bar plugin", () => {
    expect(() =>
      applyNativeStatusBar(
        hostWith({ isNativePlatform: () => true, Plugins: {} }),
        "dark",
        "#000000",
      ),
    ).not.toThrow();
  });
});

describe("toHexColour", () => {
  it("converts what getComputedStyle returns", () => {
    expect(toHexColour("rgb(20, 20, 20)")).toBe("#141414");
    expect(toHexColour("rgba(255, 255, 255, 1)")).toBe("#ffffff");
    expect(toHexColour("rgb(0, 113, 194)")).toBe("#0071c2");
    expect(toHexColour("#242424")).toBe("#242424");
    expect(toHexColour("#FFF")).toBe("#ffffff");
  });

  it("returns null for a transparent colour", () => {
    expect(toHexColour("")).toBeNull();
    expect(toHexColour("transparent")).toBeNull();
    expect(toHexColour("rgba(0, 0, 0, 0)")).toBeNull();
    expect(toHexColour("rgba(20, 20, 20, 0.5)")).toBeNull();
  });
});
