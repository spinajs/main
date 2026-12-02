import { FakeSmtpServer } from './fake-smtp-server.js';

/** What a server that quotes the client's AUTH line sends back: the password, and its base64 as AUTH LOGIN and AUTH PLAIN send it. */
export function credentialForms(user: string, password: string): string[] {
  return [password, Buffer.from(password).toString('base64'), Buffer.from(`\u0000${user}\u0000${password}`).toString('base64')];
}

/** Accepts the first `Accepted` logins, then refuses each with `Code`, quoting the client's AUTH line when `Echo` is set. */
export class EchoingSmtpServer extends FakeSmtpServer {
  public Echo = true;

  public Code = 535;

  public Accepted = 0;

  protected refusal(line: string): string {
    if (this.Accepted > 0) {
      this.Accepted -= 1;
      return '235 2.7.0 Authentication successful\r\n';
    }
    return this.Echo ? `${this.Code} rejected: ${line}\r\n` : super.refusal(line);
  }
}
