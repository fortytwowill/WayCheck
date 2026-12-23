import type { CapacitorConfig } from "@capacitor/cli";

function mobileServer(): CapacitorConfig["server"] | undefined {
  const raw = process.env.WAYCHECK_MOBILE_SERVER_URL?.trim();
  if (!raw) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("WAYCHECK_MOBILE_SERVER_URL must be an HTTPS origin.");
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    url.pathname !== "/"
  ) {
    throw new Error("WAYCHECK_MOBILE_SERVER_URL must be an HTTPS origin.");
  }
  return {
    url: url.origin,
    allowNavigation: [url.hostname],
    errorPath: "error.html",
  };
}

const server = mobileServer();

const config: CapacitorConfig = {
  appId: "ca.fortytwowill.waycheck",
  appName: "Waycheck",
  webDir: "www",
  ...(server ? { server } : {}),
};

export default config;
