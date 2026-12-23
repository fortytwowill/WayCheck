import {
  CLIENT_ERROR_MESSAGE_MAX,
  CLIENT_ERROR_STACK_MAX,
} from "@/server/config";

/**
 * Sends a crash that happened in the browser to the server's log. A crash that
 * started on the server carries a `digest` and `instrumentation.ts` has already
 * reported it.
 */
export function reportCrash(error: unknown, scope: "page" | "app"): void {
  if (typeof error === "object" && error !== null && "digest" in error) return;

  const message = error instanceof Error ? error.message : String(error);
  const stack = error instanceof Error ? error.stack : undefined;
  void fetch("/api/client-errors", {
    method: "POST",
    keepalive: true,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message: message.slice(0, CLIENT_ERROR_MESSAGE_MAX) || "unknown error",
      ...(stack ? { stack: stack.slice(0, CLIENT_ERROR_STACK_MAX) } : {}),
      scope,
    }),
    // The crash page is already on screen; a report that cannot be sent has
    // nowhere else to go.
  }).catch(() => undefined);
}
