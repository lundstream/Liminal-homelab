// A mail transport for tests: records what would have been sent, and can be told
// to fail the next sends like an SMTP server would.
import { SmtpError, type MailTransport, type OutgoingMail, type SentMail, type SmtpSettings } from '../lib/smtp';

export class RecordingMailer implements MailTransport {
  readonly sent: Array<OutgoingMail & { smtp: SmtpSettings }> = [];
  /** While > 0, sends fail with this error and the counter goes down. */
  failNext = 0;
  failure = new SmtpError('The SMTP server at mail.test:587 rejected the user name or password.', 'EAUTH', '535 5.7.8 Authentication failed');

  async send(smtp: SmtpSettings, mail: OutgoingMail): Promise<SentMail> {
    if (this.failNext > 0) {
      this.failNext--;
      throw this.failure;
    }
    this.sent.push({ ...mail, smtp });
    return { messageId: `<test-${this.sent.length}@mail.test>`, response: '250 2.0.0 Ok: queued' };
  }

  clear() {
    this.sent.length = 0;
    this.failNext = 0;
  }
}
