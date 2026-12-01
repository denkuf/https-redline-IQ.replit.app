import nodemailer from "nodemailer";
import { getSmtpConfig } from "./config";
import { resolvePublicSmtpDestination, type SmtpLookup } from "./smtpDestination";

const isDev = process.env.NODE_ENV !== "production";

type EmailTransport = { sendMail: (message: any) => Promise<unknown> };
type TransportCreator = (options: any) => EmailTransport;

export async function createValidatedSmtpTransport(
  { host, port, user, pass }: { host: string; port: number; user: string; pass: string },
  dependencies: {
    lookup?: SmtpLookup;
    createTransport?: TransportCreator;
  } = {},
): Promise<EmailTransport> {
  const destination = await resolvePublicSmtpDestination(host, port, dependencies.lookup);
  const options = {
    host: destination.connectHost,
    port,
    secure: port === 465,
    requireTLS: port !== 465,
    auth: { user, pass },
    ...(destination.servername ? { tls: { servername: destination.servername } } : {}),
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  };
  if (dependencies.createTransport) return dependencies.createTransport(options);
  return nodemailer.createTransport(options);
}

// A manual SMTP test is intentionally limited to one attempt per administrator per minute.
export const TEST_EMAIL_COOLDOWN_MS = 60_000;

let testTransportFactory: ((options: any) => { sendMail: (message: any) => Promise<unknown> }) | undefined;
let testSmtpLookup: SmtpLookup | undefined;

/** Replace the SMTP transport in tests so no real messages can be delivered. */
export function setEmailTransportFactoryForTests(
  factory: ((options: any) => { sendMail: (message: any) => Promise<unknown> }) | null,
  lookup?: SmtpLookup,
) {
  testTransportFactory = factory || undefined;
  testSmtpLookup = factory ? lookup : undefined;
}

export async function isEmailConfigured(): Promise<boolean> {
  const config = await getSmtpConfig();
  return !!((config.SMTP_HOST || process.env.SMTP_HOST)
    && (config.SMTP_USER || process.env.SMTP_USER)
    && (config.SMTP_PASS || process.env.SMTP_PASS));
}

/**
 * Send a transactional email.
 * DB config (saved via Settings) takes precedence over environment variables.
 * In development: logs to console when SMTP is not configured.
 * In production: throws if email delivery fails so callers can surface the error.
 */
export async function sendEmail({
  to,
  subject,
  text,
  html,
  requireDelivery = false,
}: {
  to: string;
  subject: string;
  text: string;
  html?: string;
  requireDelivery?: boolean;
}): Promise<void> {
  // DB config overrides env vars
  const dbConfig = await getSmtpConfig();
  const host = dbConfig.SMTP_HOST || process.env.SMTP_HOST;
  const user = dbConfig.SMTP_USER || process.env.SMTP_USER;
  const pass = dbConfig.SMTP_PASS || process.env.SMTP_PASS;
  const from = dbConfig.EMAIL_FROM || process.env.EMAIL_FROM || user || "noreply@redlineiq.com";
  const port = parseInt(dbConfig.SMTP_PORT || process.env.SMTP_PORT || "587", 10);

  // Dev fallback: log to console when SMTP is not configured
  if (!host || !user || !pass) {
    if (isDev && !requireDelivery) {
      console.log(`[Email — dev fallback] To: ${to} | Subject: ${subject}\n${text}`);
      return;
    }
    throw new Error("Email service is not configured. Please set SMTP_HOST, SMTP_USER, and SMTP_PASS.");
  }

  const transporter = await createValidatedSmtpTransport({
    host,
    port,
    user,
    pass,
  }, {
    lookup: testSmtpLookup,
    createTransport: testTransportFactory,
  });

  await transporter.sendMail({
    from: `"RedlineIQ" <${from}>`,
    to,
    subject,
    text,
    html: html || text.replace(/\n/g, "<br>"),
  });
}

/** Send an email verification code. */
export async function sendVerificationEmail(to: string | null, code: string): Promise<void> {
  if (!to) throw new Error("A recipient email address is required to send a verification code.");
  await sendEmail({
    to,
    subject: "Your RedlineIQ verification code",
    text: [
      `Your RedlineIQ verification code is: ${code}`,
      "",
      "This code expires in 10 minutes.",
      "",
      "If you didn't create a RedlineIQ account, you can safely ignore this email.",
    ].join("\n"),
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:24px">
        <h2 style="color:#1a1a1a;margin-bottom:8px">Verify your email</h2>
        <p style="color:#555;margin-bottom:24px">Enter this code to activate your RedlineIQ account:</p>
        <div style="background:#f4f4f5;border-radius:8px;padding:20px;text-align:center;margin-bottom:24px">
          <span style="font-size:32px;font-weight:700;letter-spacing:0.4em;color:#1a1a1a">${code}</span>
        </div>
        <p style="color:#888;font-size:13px">This code expires in 10 minutes. If you didn't create a RedlineIQ account, you can safely ignore this email.</p>
      </div>
    `,
  });
}
