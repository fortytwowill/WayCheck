import { runWithCompanyContext } from "../db/client";
import {
  companyIdByApprovalId,
  companyIdByCheckInId,
  companyIdByJourneyId,
  companyIdByMessageId,
  companyIdByMonitorAlertId,
} from "../db/repo/company-scope";
import type { Deps } from "../deps";
import { withSpan } from "../tracing";
import type { FetchLike } from "../sources/http";
import type { HandlerRegistry } from "./boss";
import { QUEUE_PAYLOADS, type QueueName } from "./queues";
import { runApprovalTimeout } from "./handlers/approval-timeout";
import { runArrivalAlert } from "./handlers/arrival-alert";
import { runArrivalPrompt } from "./handlers/arrival-prompt";
import { runCheckInPrompt } from "./handlers/checkin-prompt";
import { runCheckInVoiceWindow } from "./handlers/checkin-voice-window";
import { runCheckInWindow } from "./handlers/checkin-window";
import { runConditionsPurge } from "./handlers/conditions-purge";
import { runDeclarationExpire } from "./handlers/declaration-expire";
import { runMessageConfirm } from "./handlers/message-confirm";
import { runMessageSend } from "./handlers/message-send";
import { runMessageSweep } from "./handlers/message-sweep";
import { runMessagingCheck } from "./handlers/messaging-check";
import {
  runMonitorAlertAckTimeout,
  runMonitorAlertNotifyExhausted,
} from "./handlers/monitor-alert";
import { runReadyExpire } from "./handlers/ready-expire";
import { runRoutesOffer } from "./handlers/routes-offer";
import { runSourceCheck } from "./handlers/source-check";

/**
 * Every queue's handler, bound to one set of `Deps`.
 *
 * `HandlerRegistry` is a total record over `QueueName`, so a queue declared in
 * `queues.ts` with no handler here fails `bun run typecheck` rather than waiting
 * silently in the database for a worker that never listens to it.
 */
async function jobCompanyId(
  deps: Deps,
  queue: QueueName,
  payload: unknown,
): Promise<string | undefined> {
  switch (queue) {
    case "message.sweep":
    case "conditions.purge":
    case "messaging.check":
      return undefined;
    case "message.send":
    case "message.confirm": {
      const { messageId } = QUEUE_PAYLOADS[queue].parse(payload);
      return companyIdByMessageId(deps.db, messageId);
    }
    case "declaration.expire":
    case "ready.expire":
    case "arrival.prompt":
    case "arrival.alert":
    case "sources.check":
    case "routes.offer": {
      const { journeyId } = QUEUE_PAYLOADS[queue].parse(payload);
      return companyIdByJourneyId(deps.db, journeyId);
    }
    case "checkin.prompt":
    case "checkin.window":
    case "checkin.voice.window": {
      const { checkInId } = QUEUE_PAYLOADS[queue].parse(payload);
      return companyIdByCheckInId(deps.db, checkInId);
    }
    case "approval.timeout": {
      const { approvalId } = QUEUE_PAYLOADS["approval.timeout"].parse(payload);
      return companyIdByApprovalId(deps.db, approvalId);
    }
    case "alert.ack-timeout": {
      const { alertId } = QUEUE_PAYLOADS["alert.ack-timeout"].parse(payload);
      return companyIdByMonitorAlertId(deps.db, alertId);
    }
    case "alert.notify-exhausted": {
      const { alertId } =
        QUEUE_PAYLOADS["alert.notify-exhausted"].parse(payload);
      return companyIdByMonitorAlertId(deps.db, alertId);
    }
  }
}

function scoped(
  deps: Deps,
  queue: QueueName,
  run: (payload: unknown) => Promise<void>,
): (payload: unknown) => Promise<void> {
  return async (payload) => {
    const companyId = await jobCompanyId(deps, queue, payload);
    if (companyId === undefined) {
      await run(payload);
      return;
    }
    await runWithCompanyContext(companyId, () => run(payload));
  };
}

export function createRegistry(
  deps: Deps,
  fetchImpl: FetchLike = fetch,
): HandlerRegistry {
  // One span per job run: when tracing is on, a slow or failing handler shows
  // up as exactly the queue that owns it.
  return {
    "message.send": scoped(deps, "message.send", (payload) =>
      withSpan("job message.send", () => runMessageSend(deps, payload)),
    ),
    "message.sweep": () =>
      withSpan("job message.sweep", () => runMessageSweep(deps)),
    "conditions.purge": () =>
      withSpan("job conditions.purge", () => runConditionsPurge(deps)),
    "message.confirm": scoped(deps, "message.confirm", (payload) =>
      withSpan("job message.confirm", () => runMessageConfirm(deps, payload)),
    ),
    "declaration.expire": scoped(deps, "declaration.expire", (payload) =>
      withSpan("job declaration.expire", () =>
        runDeclarationExpire(deps, payload),
      ),
    ),
    "ready.expire": scoped(deps, "ready.expire", (payload) =>
      withSpan("job ready.expire", () => runReadyExpire(deps, payload)),
    ),
    "checkin.prompt": scoped(deps, "checkin.prompt", (payload) =>
      withSpan("job checkin.prompt", () => runCheckInPrompt(deps, payload)),
    ),
    "checkin.window": scoped(deps, "checkin.window", (payload) =>
      withSpan("job checkin.window", () => runCheckInWindow(deps, payload)),
    ),
    "checkin.voice.window": scoped(deps, "checkin.voice.window", (payload) =>
      withSpan("job checkin.voice.window", () =>
        runCheckInVoiceWindow(deps, payload),
      ),
    ),
    "arrival.prompt": scoped(deps, "arrival.prompt", (payload) =>
      withSpan("job arrival.prompt", () => runArrivalPrompt(deps, payload)),
    ),
    "arrival.alert": scoped(deps, "arrival.alert", (payload) =>
      withSpan("job arrival.alert", () => runArrivalAlert(deps, payload)),
    ),
    "approval.timeout": scoped(deps, "approval.timeout", (payload) =>
      withSpan("job approval.timeout", () => runApprovalTimeout(deps, payload)),
    ),
    "sources.check": scoped(deps, "sources.check", (payload) =>
      withSpan("job sources.check", () =>
        runSourceCheck(deps, payload, fetchImpl),
      ),
    ),
    "routes.offer": scoped(deps, "routes.offer", (payload) =>
      withSpan("job routes.offer", () =>
        runRoutesOffer(deps, payload, fetchImpl),
      ),
    ),
    "messaging.check": (payload) =>
      withSpan("job messaging.check", () => runMessagingCheck(deps, payload)),
    "alert.ack-timeout": scoped(deps, "alert.ack-timeout", (payload) =>
      withSpan("job alert.ack-timeout", () =>
        runMonitorAlertAckTimeout(deps, payload),
      ),
    ),
    "alert.notify-exhausted": scoped(
      deps,
      "alert.notify-exhausted",
      (payload) =>
        withSpan("job alert.notify-exhausted", () =>
          runMonitorAlertNotifyExhausted(deps, payload),
        ),
    ),
  };
}
