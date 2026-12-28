import { once } from 'events';
import { AddressInfo, createServer, Server, Socket } from 'net';
import { posix } from 'path';

/** An FTP server in this process, for tests that need the real basic-ftp client. Keeps files and folders in memory. */
export class FtpServer {
  public readonly files = new Map<string, Buffer>();
  public readonly dirs = new Set<string>(['/']);
  /** Command lines of every connection, without the login. */
  public readonly commands: string[] = [];
  public connections = 0;

  protected readonly server: Server = createServer((socket) => this.serve(socket));
  protected readonly sockets = new Set<Socket>();

  public get port(): number {
    return (this.server.address() as AddressInfo).port;
  }

  public async start(port = 0): Promise<this> {
    this.server.listen(port, '127.0.0.1');
    await once(this.server, 'listening');
    return this;
  }

  public async stop(): Promise<void> {
    this.drop();
    this.server.close();
    await once(this.server, 'close');
  }

  /** Closes every open connection, as a server does after an idle period. */
  public drop(): void {
    this.sockets.forEach((socket) => socket.destroy());
  }

  protected track(socket: Socket): Socket {
    this.sockets.add(socket);
    return socket.on('error', () => undefined).on('close', () => this.sockets.delete(socket));
  }

  protected serve(control: Socket): void {
    this.connections++;
    this.track(control);

    let cwd = '/';
    let renamed = '';
    let data: Promise<Socket>;
    const abs = (p: string) => posix.resolve(cwd, p);
    const reply = (line: string) => control.write(`${line}\r\n`);

    const send = async (body: Buffer) => {
      reply('150 Opening data connection');
      const socket = await data;
      socket.end(body);
      await once(socket, 'close');
      reply(socket.bytesWritten === body.length ? '226 Transfer complete' : '426 Transfer aborted');
    };
    const receive = async (path: string, before: Buffer) => {
      reply('150 Opening data connection');
      const chunks = [before];
      for await (const chunk of await data) chunks.push(chunk as Buffer);
      this.files.set(path, Buffer.concat(chunks));
      reply('226 Transfer complete');
    };
    const listing = (dir: string) =>
      [
        ...[...this.dirs].filter((d) => d !== '/' && posix.dirname(d) === dir).map((d) => `type=dir;modify=20260101000000; ${posix.basename(d)}`),
        ...[...this.files].filter(([f]) => posix.dirname(f) === dir).map(([f, body]) => `type=file;size=${body.length};modify=20260101000000; ${posix.basename(f)}`),
      ].join('\r\n');
    const missing = (p: string) => reply(`550 ${p}: No such file or directory`);

    const run = async (command: string, arg: string): Promise<unknown> => {
      const path = abs(arg);
      switch (command) {
        case 'USER':
          return reply('331 Password required');
        case 'PASS':
          return reply('230 Logged in');
        case 'FEAT':
          return reply('211-Features:\r\n MLST type*;size*;modify*;\r\n211 End');
        case 'PWD':
          return reply(`257 "${cwd}" is the current directory`);
        case 'CWD':
          if (!this.dirs.has(path)) return missing(arg);
          cwd = path;
          return reply('250 OK');
        case 'CDUP':
          cwd = posix.dirname(cwd);
          return reply('250 OK');
        case 'MKD':
          if (this.dirs.has(path)) return reply('550 Exists');
          this.dirs.add(path);
          return reply('257 Created');
        case 'EPSV': {
          // the client may close before it connects here
          const passive = createServer().listen(0, '127.0.0.1').unref();
          await once(passive, 'listening');
          data = once(passive, 'connection').then(([socket]) => {
            passive.close();
            return this.track(socket as Socket);
          });
          return reply(`229 Entering Extended Passive Mode (|||${(passive.address() as AddressInfo).port}|)`);
        }
        case 'MLSD':
          return this.dirs.has(path) ? send(Buffer.from(listing(path))) : missing(arg);
        case 'RETR': {
          const body = this.files.get(path);
          return body ? send(body) : missing(arg);
        }
        case 'STOR':
          return receive(path, Buffer.alloc(0));
        case 'APPE':
          return receive(path, this.files.get(path) ?? Buffer.alloc(0));
        case 'DELE':
          return this.files.delete(path) ? reply('250 Deleted') : missing(arg);
        case 'RMD':
          return this.dirs.delete(path) ? reply('250 Deleted') : missing(arg);
        case 'RNFR':
          renamed = path;
          return this.files.has(path) ? reply('350 Ready') : missing(arg);
        case 'RNTO':
          this.files.set(path, this.files.get(renamed) ?? Buffer.alloc(0));
          this.files.delete(renamed);
          return reply('250 Renamed');
        default:
          return reply('200 OK');
      }
    };

    let pending = '';
    control.setEncoding('utf8').on('data', (chunk: string) => {
      const lines = (pending + chunk).split('\r\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        const [command, ...rest] = line.split(' ');
        if (command !== 'USER' && command !== 'PASS') this.commands.push(line);
        void run(command, rest.join(' '));
      }
    });
    reply('220 Ready');
  }
}
