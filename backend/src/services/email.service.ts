import { config } from "../config";
import { logger } from "../logger";

/**
 * Transactional email. With RESEND_API_KEY set, sends through the Resend API;
 * otherwise falls back to a DEV transport that logs the full message (links
 * included) so flows remain testable locally.
 *
 * NEVER throws to the caller — an email failure must not break the action that
 * triggered it. Callers get `{ sent: boolean }` and decide what (if anything)
 * to do about a miss.
 */
export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
}

export async function sendEmail({ to, subject, html }: SendEmailInput): Promise<{ sent: boolean }> {
  if (!config.RESEND_API_KEY) {
    logger.info({ to, subject, html }, "[dev] email transport (RESEND_API_KEY not set) — logged, not sent");
    return { sent: false };
  }

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from: config.EMAIL_FROM, to: [to], subject, html }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      logger.error({ to, subject, status: res.status, body }, "resend: email send failed");
      return { sent: false };
    }
    logger.info({ to, subject }, "email sent via resend");
    return { sent: true };
  } catch (err) {
    logger.error({ err, to, subject }, "resend: email send failed");
    return { sent: false };
  }
}
