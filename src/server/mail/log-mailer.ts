import type { Logger } from "../log";
import type { Mailer, SendMailInput } from "./mailer";

/**
 * The mailer for a deployment with no SMTP settings, and the recorder tests use.
 *
 * It does not pretend to succeed quietly. Every message is written at `warn`,
 * because an email that goes nowhere has to be visible in the log (invariant 1).
 *
 * The text can hold a sign-in link, an Enrolment link or a Traveller's name and
 * number, so it is written only with `showText`, which a development process
 * turns on to sign in without Mailpit.
 */
export class LogMailer implements Mailer {
  readonly #log: Logger;
  readonly #showText: boolean;
  readonly #sent: SendMailInput[] = [];

  constructor(options: { readonly log: Logger; readonly showText?: boolean }) {
    this.#log = options.log;
    this.#showText = options.showText ?? false;
  }

  /** Every message handed to it, oldest first. Read by tests. */
  get sent(): readonly SendMailInput[] {
    return this.#sent;
  }

  async send(input: SendMailInput): Promise<void> {
    this.#sent.push(input);
    this.#log.warn(
      "email not sent: no SMTP is configured, so this went nowhere",
      {
        to: input.to,
        subject: input.subject,
        textLength: input.text.length,
        ...(this.#showText ? { text: input.text } : {}),
      },
    );
  }
}
