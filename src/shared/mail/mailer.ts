import nodemailer, { type Transporter } from 'nodemailer';

// Outgoing mail behind one small interface, like FileStorage for pictures:
//   SmtpMailer     production (Gmail by default: SMTP_USER + an app password in SMTP_PASS)
//   ConsoleMailer  a dev server without SMTP: prints the mail, links included
//   MemoryMailer   tests: keeps the mails, sends nothing
// A production server without SMTP has no mailer at all (mail features answer 503), so links and
// tokens never end up in its logs.

export interface MailMessage {
  to: string;
  subject: string;
  // Both parts of the same message (shared/mail/templates.ts). The text part is not only a
  // fallback: a mail without one is far more likely to be filed as spam.
  text: string;
  html?: string;
}

export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

export class SmtpMailer implements Mailer {
  private transport: Transporter;
  private from: string;

  constructor({ host, port, user, pass, from }: { host: string; port: number; user: string; pass: string; from: string }) {
    // 465 is SMTP over TLS; 587 upgrades with STARTTLS. (Port 25 is blocked on EC2.)
    this.transport = nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass } });
    this.from = from;
  }

  async send({ to, subject, text, html }: MailMessage) {
    await this.transport.sendMail({ from: this.from, to, subject, text, ...(html ? { html } : {}) });
  }
}

export class ConsoleMailer implements Mailer {
  // The text part only: it carries the same link, and the HTML would bury it in markup.
  async send({ to, subject, text }: MailMessage) {
    console.log(`[mail] (not sent: SMTP is not configured) to=${to} subject="${subject}"\n${text}`);
  }
}

export class MemoryMailer implements Mailer {
  sent: MailMessage[] = [];
  private waiting: ((m: MailMessage) => void)[] = [];

  async send(message: MailMessage) {
    this.sent.push(message);
    this.waiting.shift()?.(message);
  }

  // The next mail sent after this call (mails go out in the background, after the response).
  next(): Promise<MailMessage> {
    return new Promise((resolve) => this.waiting.push(resolve));
  }
}

function fromEnv(): Mailer | null {
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.trim();
  if (user && pass) {
    return new SmtpMailer({
      host: process.env.SMTP_HOST?.trim() || 'smtp.gmail.com',
      port: Number.parseInt(process.env.SMTP_PORT ?? '', 10) || 465,
      user,
      pass,
      from: process.env.MAIL_FROM?.trim() || user,
    });
  }
  return process.env.NODE_ENV === 'production' ? null : new ConsoleMailer();
}

let mailer: Mailer | null | undefined;

// The mailer, or null when mail is off. Chosen from the environment on first use.
export function getMailer(): Mailer | null {
  if (mailer === undefined) mailer = fromEnv();
  return mailer;
}

// Tests install a MemoryMailer; `undefined` goes back to the environment's choice.
export function setMailer(next: Mailer | null | undefined) {
  mailer = next;
}
