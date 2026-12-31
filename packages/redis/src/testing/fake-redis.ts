import { createServer } from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';

/** A RESP reply (an empty one leaves the command waiting), or one written just before the server drops the connection. */
export type Reply = string | { close: string };

/** Answers one command, its name in lower case; undefined falls back to the handshake defaults. */
export type Rule = (name: string, args: string[]) => Reply | undefined;

export const ok = '+OK\r\n';
export const nil = '$-1\r\n';
export const int = (n: number): string => `:${n}\r\n`;
export const error = (text: string): string => `-${text}\r\n`;
export const bulk = (text: string): string => `$${Buffer.byteLength(text)}\r\n${text}\r\n`;
export const array = (items: string[]): string => `*${items.length}\r\n${items.join('')}`;

function lineAt(buffer: Buffer, from: number): [string, number] | undefined {
  const end = buffer.indexOf('\r\n', from);
  return end < 0 ? undefined : [buffer.toString('utf8', from, end), end + 2];
}

function commandAt(buffer: Buffer, start: number): [string[], number] | undefined {
  const head = lineAt(buffer, start);
  if (!head) return undefined;
  const count = Number(head[0].slice(1));
  const parts: string[] = [];
  let at = head[1];
  for (let i = 0; i < count; i++) {
    const length = lineAt(buffer, at);
    if (!length) return undefined;
    const size = Number(length[0].slice(1));
    if (buffer.length < length[1] + size + 2) return undefined;
    parts.push(buffer.toString('utf8', length[1], length[1] + size));
    at = length[1] + size + 2;
  }
  return [parts, at];
}

/** Splits complete RESP command arrays off the front of `buffer`. */
function commandsIn(buffer: Buffer): [string[][], Buffer] {
  const commands: string[][] = [];
  let at = 0;
  for (let parsed = commandAt(buffer, 0); parsed; parsed = commandAt(buffer, at)) {
    commands.push(parsed[0]);
    at = parsed[1];
  }
  return [commands, buffer.subarray(at)];
}

/** INFO answers the ready check of ioredis; AUTH, CLIENT SETINFO, SELECT, QUIT and the rest get +OK. */
const handshake = (name: string): string => (name === 'info' ? bulk('# Server\r\nloading:0\r\n') : ok);

/**
 * A Redis stand-in on 127.0.0.1 that stores nothing: `rule` decides each reply, so real ioredis connects, waits and
 * builds its errors as it would against a server.
 */
export class FakeRedis {
  public rule: Rule = () => undefined;

  /** Every command received, its name in lower case first. */
  public readonly seen: string[][] = [];

  private server: Server | undefined;

  private readonly sockets = new Set<Socket>();

  public get port(): number {
    return (this.server?.address() as AddressInfo).port;
  }

  public async open(): Promise<void> {
    const server = createServer((socket) => this.serve(socket));
    this.server = server;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  }

  public async close(): Promise<void> {
    this.sockets.forEach((s) => s.destroy());
    const server = this.server;
    this.server = undefined;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private serve(socket: Socket): void {
    this.sockets.add(socket);
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('error', () => undefined);
    let pending: Buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      const [commands, rest] = commandsIn(Buffer.concat([pending, chunk]));
      pending = rest;
      let out = '';
      for (const [name, ...args] of commands) {
        const lower = name.toLowerCase();
        this.seen.push([lower, ...args]);
        const reply = this.rule(lower, args) ?? handshake(lower);
        if (typeof reply !== 'string') {
          socket.end(out + reply.close, () => socket.destroy());
          return;
        }
        out += reply;
      }
      socket.write(out);
    });
  }
}
