import { randomUUID } from 'node:crypto';
import { Server } from 'socket.io';
import { Autoinject, Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { MAX_TIMER_MS } from '@spinajs/util';
import { CommandRequest, DisconnectNotice, EventFrame, SYSTEM_EVENTS, SocketException, WIRE_EVENTS, isCommandReply } from '@spinajs/http-socket-common';
import { SocketConnection } from './connection.js';
import { SocketPrincipalGuard } from './principal-guard.js';
import { assertPayloadSize, payloadSize, unanswered, untilAborted } from './limits.js';
import { assertPushName } from './push-name.js';
import { ISocketServerConfig } from './interfaces.js';

export interface ISocketEmitter {
  emit<P>(name: string, payload: P): void;
}

export interface ISocketRequestOptions {
  /** How long the client may take to answer. */
  timeoutMs: number;
}

/** The client's own text stays in `cause`: a caller that rethrows must not send it to another client as the server's. */
function answerOf(request: CommandRequest, reply: unknown, maxBytes: number): unknown {
  const malformed = (cause?: unknown) => new SocketException('failed_precondition', `the client's answer to ${request.name} is malformed`, { cause });

  try {
    assertPayloadSize(reply, maxBytes);
  } catch (err) {
    // an answer nested too deep to serialize; invalid_argument would blame the caller's own arguments
    throw err instanceof SocketException && err.code === 'invalid_argument' ? malformed(err) : err;
  }

  // the id: socket.io counts acks from 0 in every process, so a late answer to another server can match this request's ack
  if (!isCommandReply(reply) || reply.id !== request.id || 'stream' in reply) {
    throw malformed();
  }

  if (!reply.ok) {
    const { code } = reply.error;
    throw new SocketException(code === 'internal' ? 'failed_precondition' : code, `the client answered ${request.name} with ${code}`, { cause: SocketException.fromWire(reply.error) });
  }

  return reply.result;
}

/**
 * Server-side push and rooms. Joining or leaving a room is a server decision; clients ask through
 * ordinary commands. Everything addressed by room or connection id also reaches connections on
 * other instances when a socket.io adapter is configured; `connection()` sees only local ones.
 * Pushes skip local connections the principal guard is closing.
 */
@Injectable()
export class SocketHub {
  @Autoinject(SocketPrincipalGuard)
  protected Guard: SocketPrincipalGuard;

  @Config('http.socket')
  protected Options: ISocketServerConfig;

  protected io: Server | null = null;
  /** Aborted by detach(): ends the requests that wait for a client of another instance. */
  protected attached = new AbortController();
  protected connections = new Map<string, SocketConnection>();

  /** @internal called by SocketServer */
  public attach(io: Server): void {
    this.io = io;
    this.attached = new AbortController();
  }

  /** @internal called by SocketServer */
  public detach(): void {
    this.io = null;
    this.connections.clear();
    this.attached.abort(new SocketException('unavailable', 'the server shut down before the client answered'));
  }

  /** @internal called by SocketServer */
  public register(connection: SocketConnection): void {
    this.connections.set(connection.id, connection);
  }

  /** @internal called by SocketServer */
  public unregister(connectionId: string): void {
    this.connections.delete(connectionId);
    this.Guard.release(connectionId);
  }

  /** A connection held by THIS instance; undefined for unknown ids or connections on other instances. */
  public connection(connectionId: string): SocketConnection | undefined {
    return this.connections.get(connectionId);
  }

  public get Connections(): ReadonlyMap<string, SocketConnection> {
    return this.connections;
  }

  /** Rooms must be non-empty: socket.io treats an empty room set as every socket. */
  public to(room: string | string[]): ISocketEmitter {
    const rooms = this.rooms(room);

    return {
      emit: <P>(name: string, payload: P) => {
        assertPushName(name);
        this.push(rooms, name, payload, false);
      },
    };
  }

  /**
   * As `to()`, but only to this instance's connections even with an adapter: for a push every instance
   * makes itself, such as one routed from a cluster-wide ChangeBus, which `to()` would deliver once per instance.
   */
  public toLocal(room: string | string[]): ISocketEmitter {
    const rooms = this.rooms(room);

    return {
      emit: <P>(name: string, payload: P) => {
        assertPushName(name);
        this.push(rooms, name, payload, true);
      },
    };
  }

  /**
   * `connectionId` is a socket id, which socket.io also uses as a room name. Without an adapter an id this
   * instance does not hold is dropped instead of being sent to a room that cannot exist.
   */
  public toConnection(connectionId: string): ISocketEmitter {
    const emitter = this.to(connectionId);

    if (!this.Options.adapter && !this.connections.has(connectionId)) {
      return { emit: (name: string) => assertPushName(name) };
    }

    return emitter;
  }

  /**
   * Asks one client and waits for the answer of its `client.handle(name)`; one attempt, nothing is stored. The answer is
   * untrusted: only its shape and size are checked. Rejects with a SocketException: `not_found` for an id no instance
   * holds, `unavailable` when the connection closes, `deadline_exceeded`, or the code the client answered with.
   * With an adapter the id is used as a room name, and a room would ask everyone in it: never take it from user input.
   */
  public async request<R = unknown>(connectionId: string, name: string, payload: unknown, options: ISocketRequestOptions): Promise<R> {
    const { timeoutMs } = options;
    assertPushName(name, 'Request name');
    if (!(timeoutMs > 0 && timeoutMs <= MAX_TIMER_MS)) {
      throw new InvalidArgument(`Request timeoutMs must be within (0, ${MAX_TIMER_MS}]`);
    }

    // a cluster adapter encodes in a promise socket.io drops: a payload that cannot be serialized has to throw here
    payloadSize(payload);

    const request: CommandRequest = { id: randomUUID(), name, payload };
    const reply = await this.ask(connectionId, request, timeoutMs);
    return answerOf(request, reply, this.Options.maxPayloadBytes) as R;
  }

  public join(connectionId: string, room: string | string[]): void {
    this.server().in(connectionId).socketsJoin(room);
  }

  public leave(connectionId: string, room: string): void {
    this.server().in(connectionId).socketsLeave(room);
  }

  public async connectionsIn(room: string): Promise<string[]> {
    const sockets = await this.server().in(room).fetchSockets();
    return sockets.map((s) => s.id);
  }

  /** Tells the client why, then closes; `connectionId` is a socket id. A server-side disconnect stops socket.io's auto-reconnect. */
  public disconnect(connectionId: string, reason: string): void {
    const io = this.server();
    const frame: EventFrame<DisconnectNotice> = { name: SYSTEM_EVENTS.disconnect, payload: { reason } };

    io.to(connectionId).emit(WIRE_EVENTS.event, frame);
    io.in(connectionId).disconnectSockets(false);
  }

  protected push<P>(rooms: string[], name: string, payload: P, local: boolean): void {
    const frame: EventFrame<P> = { name, payload };
    const io = this.server();
    const target = local ? io.local.to(rooms) : io.to(rooms);
    const closing = this.Guard.ClosingIds;

    (closing.size > 0 ? target.except([...closing]) : target).emit(WIRE_EVENTS.event, frame);
  }

  protected async ask(connectionId: string, request: CommandRequest, timeoutMs: number): Promise<unknown> {
    const io = this.server();
    const connection = this.connections.get(connectionId);

    if (connection && !this.Guard.isClosing(connection)) {
      return connection.ask(request, timeoutMs);
    }

    if (!connection && this.Options.adapter) {
      const answers = new Promise<unknown[]>((resolve, reject) => {
        // a crashed instance never reports, so the timer can run out with the answer already here
        io.in(connectionId)
          .timeout(timeoutMs)
          .emit(WIRE_EVENTS.ask, request, (timedOut: Error | null, replies: unknown[]) => (timedOut && replies.length === 0 ? reject(unanswered(request.name, timeoutMs)) : resolve(replies)));
      });
      const replies = await untilAborted(answers, this.attached.signal);
      if (replies.length > 0) {
        return replies[0];
      }
    }

    throw new SocketException('not_found', 'no open connection with this id');
  }

  protected rooms(room: string | string[]): string[] {
    this.server();

    const rooms = Array.isArray(room) ? room : [room];
    if (rooms.length === 0 || rooms.some((r) => typeof r !== 'string' || r.length === 0)) {
      throw new InvalidArgument('Push target must be a non-empty room name or a non-empty list of them');
    }

    return rooms;
  }

  protected server(): Server {
    if (!this.io) {
      throw new InvalidOperation('SocketHub is not attached; resolve SocketServer first');
    }

    return this.io;
  }
}
