// Outbound mail over SMTP (item 9). One connection per message: mail is rare (a
// few per week, plus events), so there is no pool to keep alive. Errors are turned
// into a sentence the owner can act on, with the server's own answer attached.
import net from 'node:net';
import nodemailer from 'nodemailer';
import { redactSecrets } from './redact';

/** tls = implicit TLS (port 465); starttls = plain then upgrade, required (587); none = no TLS at all. */
export type SmtpSecurity = 'tls' | 'starttls' | 'none';

export interface SmtpSettings {
  host: string;
  port: number;
  security: SmtpSecurity;
  /** Empty = no authentication (a LAN relay). */
  username: string;
  password: string | null;
  /** Verify the server certificate against the system CAs. */
  verifyTls: boolean;
}

export interface OutgoingMail {
  from: string;
  to: string[];
  subject: string;
  text: string;
}

export interface SentMail {
  messageId: string;
  response: string;
}

/** How mail leaves the app. Tests replace it with a recorder. */
export interface MailTransport {
  send(smtp: SmtpSettings, mail: OutgoingMail): Promise<SentMail>;
}

export class SmtpError extends Error {
  constructor(message: string, public readonly code: string | null, public readonly response: string | null) {
    super(message);
  }
}

interface NodemailerError extends Error {
  code?: string;
  response?: string;
  responseCode?: number;
  command?: string;
  reason?: string;
}

/** Turns a nodemailer error into a sentence with the server's answer. */
export function describeSmtpError(err: unknown, smtp: SmtpSettings): SmtpError {
  const e = err as NodemailerError;
  const where = `${smtp.host}:${smtp.port}`;
  const answer = e.response ? ` The server answered: ${e.response}` : '';
  const cmd = e.command ? ` (after ${e.command.split(' ').slice(0, 2).join(' ')})` : '';
  const text = `${e.message ?? String(err)} ${e.reason ?? ''}`;
  let message: string;
  if (e.code === 'EAUTH') {
    message = `The SMTP server at ${where} rejected the user name or password${cmd}.${answer}`;
  } else if (/ECONNREFUSED/.test(text)) {
    message = `Connection refused at ${where}: nothing listens there, or a firewall blocks it.`;
  } else if (e.code === 'ETIMEDOUT' || /timed? ?out/i.test(text)) {
    message = `No answer from ${where} in time. Check the host and port, and that outbound SMTP is not blocked.`;
  } else if (e.code === 'EDNS' || /ENOTFOUND|EAI_AGAIN/.test(text)) {
    message = `The host name ${smtp.host} could not be resolved.`;
  } else if (/self[- ]signed|unable to verify|certificate|CERT_/i.test(text)) {
    message = `The TLS certificate of ${where} could not be verified (${e.message}). If this is a relay on your LAN with its own certificate, turn off certificate verification for it.`;
  } else if (/wrong version number|packet length too long|unknown protocol/i.test(text)) {
    // OpenSSL's text carries an internal source path; keep only its reason.
    const reason = /SSL routines:[^:]*:([^:]+)/.exec(text)?.[1]?.trim() ?? 'not TLS';
    message = `TLS failed at ${where} (${reason}). The security setting probably does not match the port: 465 normally uses TLS, 587 uses STARTTLS.`;
  } else if (e.code === 'ETLS' || /STARTTLS/i.test(text)) {
    message = `${where} did not offer STARTTLS, which this setting requires.${answer}`;
  } else if (e.code === 'EENVELOPE') {
    message = `The server refused a sender or recipient address${cmd}.${answer}`;
  } else {
    message = `Sending through ${where} failed: ${e.message ?? String(err)}${e.code ? ` (${e.code})` : ''}.${answer}`;
  }
  return new SmtpError(redactSecrets(message), e.code ?? null, e.response ? redactSecrets(e.response) : null);
}

/** One line, no header injection. */
export const headerSafe = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();

export const smtpTransport: MailTransport = {
  async send(smtp, mail) {
    const transporter = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.security === 'tls',
      requireTLS: smtp.security === 'starttls',
      ignoreTLS: smtp.security === 'none',
      auth: smtp.username ? { user: smtp.username, pass: smtp.password ?? '' } : undefined,
      tls: { rejectUnauthorized: smtp.verifyTls, servername: net.isIP(smtp.host) ? undefined : smtp.host },
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 30_000,
      // Messages are plain text built by the app; nothing is read from files or URLs.
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    try {
      const info = await transporter.sendMail({
        from: headerSafe(mail.from),
        to: mail.to.map(headerSafe),
        subject: headerSafe(mail.subject),
        text: mail.text,
        headers: { 'Auto-Submitted': 'auto-generated' },
      });
      return { messageId: String(info.messageId ?? ''), response: String(info.response ?? '') };
    } catch (err) {
      throw describeSmtpError(err, smtp);
    } finally {
      transporter.close();
    }
  },
};
