import { io } from 'socket.io-client';
import type { Socket as ClientSocket } from 'socket.io-client';
import { DI } from '@spinajs/di';
import { BaseSocketController, Command, Connection, PROTOCOL_VERSION, SYSTEM_EVENTS, SocketConnection, SocketController, SocketServer, WIRE_EVENTS } from '@spinajs/http-socket';
import type { CommandReply, CommandRequest, EventFrame, SocketError } from '@spinajs/http-socket';
import { sleep } from '@spinajs/util';

import { appOrigin, config, cookieName, fakeTokenOf, seedUser } from '../v3-app/app.js';

/** Answers who the server takes the caller for. */
@SocketController('probe')
export class SocketProbe extends BaseSocketController {
  @Command('who')
  public async who(@Connection() conn: SocketConnection) {
    return { type: conn.principal.type, id: conn.principal.id, source: conn.auth.source, roles: conn.principal.ceiling?.roles ?? null };
  }
}

export const UNATTENDED_WHO = { type: 'unattended', id: 'unattended', source: null, roles: null };

/**
 * Attaches a SocketServer to the running v3 app's http server ( HttpServerHost ), which stopApp() closes with the app;
 * `revalidateMs` short enough to wait out.
 */
export async function startSockets(revalidateMs: number): Promise<void> {
  const cfg = config();
  if (cfg.get('http.socket.path') === undefined) {
    throw new Error('http.socket is not configured: build packages/http-socket, whose lib/config holds its defaults');
  }
  cfg.set(['http', 'socket', 'auth', 'revalidateMs'], revalidateMs);
  // the probe answers any caller; the policies under test sit on the other commands
  cfg.set(['http', 'socket', 'access', 'default'], 'allow');
  await DI.resolve(SocketServer);
}

export interface SocketOptions {
  /** the signed session cookie value, as `Client.cookie` holds it */
  cookie?: string | null;
  /** sent as `auth.token`, as a browser client sends a bearer token */
  token?: string;
  origin?: string;
  /** sent as repeated `Authorization` header lines */
  repeatedAuthorization?: string[];
  headers?: Record<string, string>;
}

const sockets: ClientSocket[] = [];
let clients = 0;
let ids = 0;

export function socketTo(o: SocketOptions = {}): ClientSocket {
  const headers: Record<string, string> = { ...o.headers };
  if (o.cookie) headers.cookie = `${cookieName()}=${encodeURIComponent(o.cookie)}`;
  if (o.origin) headers.origin = o.origin;
  // an array value makes Node write one header line per element
  if (o.repeatedAuthorization) headers.authorization = o.repeatedAuthorization as unknown as string;

  const socket = io(appOrigin(), {
    path: config().get<string>('http.socket.path'),
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
    auth: { protocol: PROTOCOL_VERSION, clientId: `v3-socket-${++clients}`, ...(o.token ? { token: o.token } : {}) },
    extraHeaders: headers,
  });
  sockets.push(socket);
  return socket;
}

export function closeSockets(): void {
  sockets.splice(0).forEach((s) => s.close());
}

export function connected(socket: ClientSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', (err) => reject(err));
  });
}

export async function opened(o: SocketOptions = {}): Promise<ClientSocket> {
  const socket = socketTo(o);
  await connected(socket);
  return socket;
}

/** A new user and a bearer token of theirs. */
export async function bearerFor(): Promise<{ id: string; token: string }> {
  const { ref } = await seedUser();
  return { id: ref.id, token: fakeTokenOf(ref) };
}

/** The SocketError of a refused handshake; fails when the handshake is accepted. */
export function refusalOf(socket: ClientSocket): Promise<SocketError> {
  return connected(socket).then(
    () => {
      throw new Error('the handshake was accepted');
    },
    (err: { data: SocketError }) => err.data,
  );
}

export function command<R = unknown>(socket: ClientSocket, name: string, payload: unknown = null): Promise<CommandReply<R>> {
  const request: CommandRequest = { id: `v3-socket-cmd-${++ids}`, name, payload };
  return socket.timeout(5000).emitWithAck(WIRE_EVENTS.command, request) as Promise<CommandReply<R>>;
}

export function resultOf<R>(reply: CommandReply<R>): R {
  if (!reply.ok || !('result' in reply)) {
    throw new Error(`expected a result reply, got ${JSON.stringify(reply)}`);
  }
  return reply.result;
}

export const whoIs = async (socket: ClientSocket): Promise<unknown> => resultOf(await command(socket, 'probe.who'));

export function errorOf(reply: CommandReply): SocketError {
  if (reply.ok) {
    throw new Error(`expected an error reply, got ${JSON.stringify(reply)}`);
  }
  return reply.error;
}

export async function until(condition: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`${what}: not within ${timeoutMs} ms`);
    await sleep(10);
  }
}

/** The payload of the `sys.disconnect` notice the server sends before it closes the socket. */
export function disconnectNotice(socket: ClientSocket, timeoutMs = 5000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${SYSTEM_EVENTS.disconnect} within ${timeoutMs} ms`)), timeoutMs);
    socket.on(WIRE_EVENTS.event, (frame: EventFrame) => {
      if (frame.name === SYSTEM_EVENTS.disconnect) {
        clearTimeout(timer);
        resolve(frame.payload);
      }
    });
  });
}
