import { SocketException, WIRE_EVENTS, isCommandRequest, type CommandReply, type CommandRequest, type SocketError } from '@spinajs/http-socket-common';
import type { Connection } from './connection.js';
import { rethrowAsync } from './emitter.js';

/** Answers one request of the server; what it returns is the result, `null` when it returns nothing. */
export type RequestHandler<P = unknown, R = unknown> = (payload: P) => R | Promise<R>;

const HANDLER_FAILED: SocketError = { code: 'internal', message: 'the request handler failed', retryable: false };

/** Answers what the server asks with `SocketHub.request()`. */
export class RequestResponder {
  private readonly handlers = new Map<string, RequestHandler<any>>();

  constructor(private readonly connection: Connection, private readonly onListenerError: (error: unknown) => void = rethrowAsync) {
    connection.listen(WIRE_EVENTS.ask, (request: unknown, ack: unknown) => {
      if (isCommandRequest(request) && typeof ack === 'function') void this.answer(request, ack as (reply: CommandReply) => void);
    });
  }

  public handle<P>(name: string, handler: RequestHandler<P>): () => void {
    if (this.handlers.has(name)) throw new Error(`the request ${name} already has a handler`);
    this.handlers.set(name, handler);
    return () => {
      if (this.handlers.get(name) === handler) this.handlers.delete(name);
    };
  }

  private async answer(request: CommandRequest, ack: (reply: CommandReply) => void): Promise<void> {
    const { epoch } = this.connection;
    const reply = await this.run(request);
    // socket.io writes an ack also while it reconnects; ahead of the handshake it makes the server drop the connection,
    // and later its id, which a restarted server counts from 0 again, can answer another request
    if (!this.connection.connected || this.connection.epoch !== epoch) return;
    try {
      ack(reply);
    } catch (error) {
      this.report(error);
    }
  }

  private async run({ id, name, payload }: CommandRequest): Promise<CommandReply> {
    const handler = this.handlers.get(name);
    if (!handler) return { id, ok: false, error: { code: 'unimplemented', message: `no handler for ${name}`, retryable: false } };
    try {
      return { id, ok: true, result: (await handler(payload)) ?? null };
    } catch (error) {
      if (error instanceof SocketException) return { id, ok: false, error: error.toWire() };
      this.report(error);
      return { id, ok: false, error: HANDLER_FAILED };
    }
  }

  private report(error: unknown): void {
    try {
      this.onListenerError(error);
    } catch {
      // a faulty error handler must not keep the server without an answer
    }
  }
}
