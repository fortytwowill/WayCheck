import { describe, expect, it } from "vitest";

import { loadConfig, type Config } from "@/server/config";
import type { Database } from "@/server/db/client";
import { createGateway } from "@/server/gateway/create-gateway";
import { createLogger } from "@/server/log";
import { createMailer } from "@/server/mail/create-mailer";

/**
 * card:
 *   protects: message text stays out of the log. The fake gateway and the
 *     mailer without SMTP leave a record of each message, and write its words
 *     only in development
 *   fails_when: a Traveller's name, number or a sign-in link is written outside
 *     development, or a developer can no longer read the conversation
 *   no_claim: does not read a container's log; the logger's sink is captured
 */

const BODY = "Taylor Traveller missed a Check-in. Call 403 555 0101";
const LINK = "http://localhost:3000/api/auth/magic-link/verify?token=abc";

function configFor(nodeEnv: "development" | "test" | "production"): Config {
  return loadConfig({
    NODE_ENV: nodeEnv,
    DATABASE_URL: "postgres://waycheck_app@localhost/unused",
    BUG_REPORT_PROXY_SECRET: "x".repeat(32),
    WAYCHECK_CREDENTIALS_KEY: "k".repeat(32),
  });
}

async function logOf(nodeEnv: "development" | "test" | "production") {
  const lines: string[] = [];
  const log = createLogger({
    level: "debug",
    now: () => new Date("2026-07-15T16:00:00.000Z"),
    sink: (line) => lines.push(line),
  });
  const config = configFor(nodeEnv);
  const gateway = createGateway(config, log, {} as Database);
  await gateway.sendSms({
    companyId: "c",
    from: "+14035550100",
    to: "+14035550102",
    body: BODY,
  });
  await createMailer(config, log).send({
    to: "morgan@example.com",
    subject: "Waycheck sign-in link",
    text: LINK,
  });
  return lines;
}

describe("message text in the log", () => {
  it.each(["production", "test"] as const)(
    "records the send without its words in %s",
    async (nodeEnv) => {
      const lines = await logOf(nodeEnv);

      expect(lines).toHaveLength(2);
      expect(lines.join("\n")).not.toContain("Taylor");
      expect(lines.join("\n")).not.toContain("token=abc");
      expect(JSON.parse(lines[0]!)).toMatchObject({
        msg: "FakeGateway sent",
        bodyLength: BODY.length,
      });
      expect(JSON.parse(lines[1]!)).toMatchObject({
        level: "warn",
        subject: "Waycheck sign-in link",
        textLength: LINK.length,
      });
    },
  );

  it("shows the words in development", async () => {
    const text = (await logOf("development")).join("\n");
    expect(text).toContain("Taylor Traveller missed a Check-in");
    expect(text).toContain("token=abc");
  });
});
