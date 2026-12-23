// Run by Capacitor after it copies www/ into a platform. error.html must carry
// the server address itself: on Android that page can load no second file,
// and neither platform tells it the address.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const PLACEHOLDER = "__WAYCHECK_SERVER_URL__";
const PUBLIC_DIR = { ios: "ios/App/App/public", android: "android/app/src/main/assets/public" };

const url = JSON.parse(process.env.CAPACITOR_CONFIG ?? "{}").server?.url;
const dir = PUBLIC_DIR[process.env.CAPACITOR_PLATFORM_NAME ?? ""];
// No server address means no errorPath either: the page is never shown.
if (url && dir) {
  const file = join(dir, "error.html");
  const html = readFileSync(file, "utf8");
  if (!html.includes(PLACEHOLDER)) throw new Error(`${file} has no ${PLACEHOLDER} to replace`);
  writeFileSync(file, html.replaceAll(PLACEHOLDER, url));
}
