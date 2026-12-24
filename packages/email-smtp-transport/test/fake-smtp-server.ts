import { createServer, Server, Socket } from 'net';

/** Greets, answers EHLO with AUTH and refuses every login with 535; keeps the lines each client sent and counts the messages it accepted. */
export class FakeSmtpServer {
  public Sessions: string[][] = [];

  public Mails = 0;

  /** Answers a MAIL FROM before a successful AUTH with 530, as a server that requires a login does. */
  public RequireLogin = false;

  /** Addresses whose RCPT TO is answered with 550. */
  public RefusedRecipients: string[] = [];

  public Port = 0;

  public Address = '';

  private Server: Server = createServer((socket) => this.serve(socket));

  public async listen(host: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.Server.once('error', reject);
      this.Server.listen(0, host, resolve);
    });
    const address = this.Server.address();
    this.Port = typeof address === 'object' && address !== null ? address.port : 0;
    this.Address = typeof address === 'object' && address !== null ? address.address : '';
  }

  public close(): Promise<void> {
    return new Promise((resolve) => this.Server.close(() => resolve()));
  }

  protected refusal(_line: string): string {
    return '535 5.7.8 Authentication credentials invalid\r\n';
  }

  private serve(socket: Socket): void {
    const lines: string[] = [];
    this.Sessions.push(lines);
    let pending = '';
    let login = 0;
    let message = false;
    let authenticated = false;
    socket.on('error', () => undefined);
    socket.write('220 fake.invalid ESMTP\r\n');
    socket.on('data', (chunk) => {
      pending += chunk.toString('utf8');
      for (let end = pending.indexOf('\r\n'); end >= 0; end = pending.indexOf('\r\n')) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 2);
        if (message) {
          message = line !== '.';
          if (!message) {
            this.Mails += 1;
            socket.write('250 2.0.0 queued\r\n');
          }
          continue;
        }
        lines.push(line);
        message = /^DATA/i.test(line);
        const answer = this.RequireLogin && !authenticated && /^MAIL FROM/i.test(line) ? '530 5.7.0 Authentication required\r\n' : this.reply(line, login);
        authenticated ||= answer.startsWith('235');
        socket.write(answer);
        login = /^AUTH LOGIN/i.test(line) || login === 1 ? login + 1 : 0;
        if (/^QUIT/i.test(line)) socket.end();
      }
    });
  }

  private reply(line: string, login: number): string {
    if (/^EHLO/i.test(line)) return '250-fake.invalid\r\n250 AUTH PLAIN LOGIN\r\n';
    if (/^AUTH LOGIN/i.test(line)) return '334 VXNlcm5hbWU6\r\n';
    if (login === 1) return '334 UGFzc3dvcmQ6\r\n';
    if (/^AUTH (PLAIN|XOAUTH2)/i.test(line) || login === 2) return this.refusal(line);
    if (/^QUIT/i.test(line)) return '221 bye\r\n';
    if (/^RCPT TO/i.test(line) && this.RefusedRecipients.some((address) => line.includes(`<${address}>`))) return '550 5.1.1 User unknown\r\n';
    if (/^DATA/i.test(line)) return '354 go ahead\r\n';
    return '250 OK\r\n';
  }
}
