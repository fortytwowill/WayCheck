import { createServer, type AddressInfo, type Server } from "node:net";

import { afterEach, expect, it } from "vitest";

import { createLogger } from "@/server/log";
import { MailFailedError } from "@/server/mail/mailer";
import { SmtpMailer } from "@/server/mail/smtp-mailer";

/** A mail server on this machine that never offers STARTTLS, as one looks when somebody on the path removes the offer. */
let server: Server | undefined;
let received = "";

async function plainTextServer(): Promise<number> {
  received = "";
  let inData = false;
  server = createServer((socket) => {
    socket.on("error", () => undefined);
    socket.write("220 plain.example ESMTP\r\n");
    socket.on("data", (chunk) => {
      const text = chunk.toString();
      received += text;
      if (inData) {
        if (!received.endsWith("\r\n.\r\n")) return;
        inData = false;
        socket.write("250 queued\r\n");
      } else if (text.startsWith("EHLO")) {
        socket.write("250-plain.example\r\n250 AUTH PLAIN\r\n");
      } else if (text.startsWith("AUTH")) {
        socket.write("235 ok\r\n");
      } else if (text.startsWith("DATA")) {
        inData = true;
        socket.write("354 go on\r\n");
      } else {
        socket.write("250 ok\r\n");
      }
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "0.0.0.0", resolve));
  return (server.address() as AddressInfo).port;
}

afterEach(() => {
  server?.close();
});

const send = (host: string, port: number, from = "waycheck@example.com") =>
  new SmtpMailer({
    host,
    port,
    secure: false,
    user: "resend",
    password: "smtp-password",
    from,
    log: createLogger({ level: "error", now: () => new Date(0) }),
  }).send({
    to: "admin@example.com",
    subject: "Sign in",
    text: "sign-in-link",
  });

// protects: with SMTP_SECURE false, a mail server on another machine gets neither the password nor the message unless the connection is encrypted first
// fails_when: a missing STARTTLS offer lets the login or the sign-in link out in clear text
// no_claim: 0.0.0.0 stands in for a remote address, and no certificate is checked here
it("refuses to send in clear text to a mail server that is not on this machine", async () => {
  const port = await plainTextServer();

  await expect(send("0.0.0.0", port)).rejects.toBeInstanceOf(MailFailedError);

  expect(received).not.toContain("AUTH");
  expect(received).not.toContain("sign-in-link");
});

// protects: Mailpit in development, which has no TLS, still receives mail
// fails_when: encryption is demanded on the loopback address
// no_claim: does not run Mailpit
it("still sends in clear text on the loopback address", async () => {
  const port = await plainTextServer();

  await send("127.0.0.1", port);

  expect(received).toContain("sign-in-link");
});

// protects: a Company whose From name itself holds an address, such as "ops@acme.com <alerts@acme.com>", still has its mail sent, from the address in the brackets
// fails_when: the From setting reaches the mail library as one string, which nodemailer 11 refuses as an invalid sender
// no_claim: does not check how a mail program shows the name
it("sends from the bracketed address when the name holds an address", async () => {
  const port = await plainTextServer();

  await send("127.0.0.1", port, "ops@acme.com <alerts@acme.com>");

  expect(received).toContain("MAIL FROM:<alerts@acme.com>");
  expect(received).toContain('From: "ops@acme.com" <alerts@acme.com>');
});
