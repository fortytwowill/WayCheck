"use client";

import { useEffect } from "react";

import { reportCrash } from "@/components/crash-report";
import { CRASH_MESSAGE, CRASH_TITLE } from "@/components/crash-view";
import { WaycheckLogo } from "@/components/waycheck-logo";

/**
 * The page for a crash of the root layout itself. It replaces the whole
 * document, so it brings its own styles and depends on nothing the layout loads.
 */

// shortcut: follows the device's light or dark setting, not the in-app theme
// choice; read localStorage "mantine-color-scheme-value" here if that mismatch
// is ever reported.
const STYLES = `
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; min-height: 100dvh; padding: 24px;
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 16px;
    text-align: center; font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
    background: #ffffff; color: #000000;
  }
  h1 { margin: 0; font-size: 1.5rem; }
  p { margin: 0; max-width: 26rem; color: #6c757d; }
  .actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 12px; }
  .action {
    display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 0 18px;
    border: 1px solid #1971c2; border-radius: 4px; background: #1971c2; color: #ffffff;
    font: inherit; font-weight: 600; text-decoration: none; cursor: pointer;
  }
  .action.secondary { background: transparent; border-color: currentColor; color: inherit; }
  @media (prefers-color-scheme: dark) {
    body { background: #242424; color: #c9c9c9; }
    p { color: #b8b8b8; }
  }
`;

interface GlobalErrorProps {
  readonly error: unknown;
  readonly retry: () => void;
}

export default function GlobalError({ error, retry }: GlobalErrorProps) {
  useEffect(() => {
    reportCrash(error, "app");
  }, [error]);

  return (
    <html lang="en-CA">
      <head>
        <title>Waycheck - Something went wrong</title>
        <style>{STYLES}</style>
      </head>
      <body>
        <WaycheckLogo state="missing" size={120} />
        <h1>{CRASH_TITLE}</h1>
        <p>{CRASH_MESSAGE}</p>
        <div className="actions">
          <button className="action" onClick={() => retry()}>
            Try again
          </button>
          {/* A full page load on purpose: the root layout is what broke, so
              everything is fetched again, and `replace` keeps the crashed page
              out of the history. */}
          <button
            className="action secondary"
            onClick={() => window.location.replace("/")}
          >
            Back to home
          </button>
        </div>
      </body>
    </html>
  );
}
