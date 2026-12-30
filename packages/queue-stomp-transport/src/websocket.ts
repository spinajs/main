import { DI, IContainer, token } from '@spinajs/di';
import { errorMessage } from '@spinajs/exceptions';
import Stomp from '@stomp/stompjs';
import WebSocket from 'ws';

/**
 * Renders a websocket error for the log. The event stompjs hands to `onWebSocketError`
 * comes straight from the socket implementation and can reference the underlying
 * TLSSocket / HTTPParser ( a circular graph ), so it must NEVER be JSON.stringified.
 * Prefer the real error ( `ws` wraps it in `ErrorEvent.error` ), then any message,
 * then the event type.
 */
export function describeWebSocketError(err: unknown): string {
  if (!err) {
    return 'unknown error';
  }

  const e = err as { error?: unknown; message?: unknown; type?: unknown; code?: unknown };
  const failure = e.error ?? err;
  const message = failure instanceof Error ? errorMessage(failure) : e.message;
  const code = (failure as { code?: unknown }).code ?? e.code;

  if (typeof message === 'string' && message.length > 0) {
    // `ws` reports a socket that stompjs closed on `connectionTimeout` with this exact
    // message - the TCP / TLS / HTTP upgrade never completed, which is almost always
    // network ( security groups, routing, wrong port / scheme ) rather than the broker.
    if (message.includes('closed before the connection was established')) {
      return `${message} ( connection timeout - the websocket handshake never completed, check url / network path to the broker )`;
    }

    return code ? `${message} ( ${String(code)} )` : message;
  }

  if (typeof e.type === 'string') {
    return `event '${e.type}'`;
  }

  return errorMessage(err);
}

/**
 * The cause a failed connect carries instead of the event `ws` hands to stompjs: its target is the socket, whose URL and
 * upgrade request hold the broker URL with its userinfo and query.
 */
export function socketFailure(event: unknown, reason: string): Error {
  const inner = typeof event === 'object' && event !== null && 'error' in event && event.error instanceof Error ? event.error : event;
  const failure = new Error(reason);
  if (!(inner instanceof Error)) return failure;
  failure.name = inner.name;
  return 'code' in inner && typeof inner.code === 'string' ? Object.assign(failure, { code: inner.code }) : failure;
}

/** Opens the socket of one STOMP connect attempt; stompjs sets `binaryType`, the on* handlers and closes it itself. */
export type StompWebSocketFactory = (container: IContainer, host: string) => Stomp.IStompSocket;

/**
 * The factory every STOMP connection opens its sockets with, resolved once per connect attempt from the container that
 * built the client. Replace it with `DI.register(myFactory).asToken(STOMP_WEBSOCKET)`;
 * `options.webSocketFactory` still replaces it for one connection.
 */
export const STOMP_WEBSOCKET = token<Stomp.IStompSocket>('__stomp_websocket__', 'opens the websocket of one STOMP connect attempt');

// An arrow function: @spinajs/di constructs any function it can `new` as a class.
export const createStompWebSocket: StompWebSocketFactory = (_container, host) => new WebSocket(host, Stomp.Versions.default.protocolVersions()) as unknown as Stomp.IStompSocket;

DI.register(createStompWebSocket).asToken(STOMP_WEBSOCKET);

const WEBSOCKET_PROTOCOLS = new Set(['ws:', 'wss:', 'http:', 'https:', 'ws+unix:']);

/** What makes `new WebSocket(host)` of `ws` throw before it dials, or `undefined` when it would dial. */
export function unopenableHost(host: string): string | undefined {
  if (!URL.canParse(host)) return 'its host is not a URL';
  const url = new URL(host);
  if (!WEBSOCKET_PROTOCOLS.has(url.protocol)) return 'its host is not a ws://, wss://, http://, https:// or ws+unix: URL';
  if (url.protocol === 'ws+unix:' && url.pathname === '') return 'its ws+unix: host has no socket path';
  if (url.hash !== '') return 'its host has a fragment';
  return undefined;
}

/** Why stompjs cannot drive what a websocket factory returned, or `undefined` when it can. */
function notASocket(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return 'the websocket factory returned no socket';
  if ('then' in value && typeof value.then === 'function') return 'the websocket factory returned a promise; it must return the socket itself';
  if (!('close' in value) || typeof value.close !== 'function' || !('send' in value) || typeof value.send !== 'function') return 'the websocket factory returned an object that is not a websocket';
  return undefined;
}

function isSocket(value: unknown): value is Stomp.IStompSocket {
  return notASocket(value) === undefined;
}

/** Stands in for a socket the factory could not create: stompjs sees it close, and the transport reconnects while it is active. */
function closedSocket(): Stomp.IStompSocket {
  const socket: Stomp.IStompSocket = {
    binaryType: 'arraybuffer',
    readyState: Stomp.StompSocketState.CLOSED,
    onclose: null,
    onerror: null,
    onmessage: null,
    onopen: null,
    close: () => undefined,
    send: () => undefined,
  };
  // stompjs installs its handlers after the factory returns
  setImmediate(() => {
    socket.onclose?.({ code: 1006, reason: 'the websocket could not be created' });
  });
  return socket;
}

/**
 * Runs `open` inside stompjs's connect loop, which nothing awaits: a throw there is an unhandled rejection with no socket
 * close, so the connect would never settle and no reconnect would be scheduled. A throw or a value stompjs cannot drive
 * goes to `failed`, and stompjs gets a socket that closes at once.
 */
export function guardSocket(open: () => unknown, failed: (err: unknown) => void): Stomp.IStompSocket {
  let socket: unknown;
  try {
    socket = open();
  } catch (err) {
    failed(err);
    return closedSocket();
  }
  if (isSocket(socket)) return socket;

  // an async factory: its rejection would be unhandled, and a socket it resolves to late would stay open
  if (socket instanceof Promise) {
    socket
      .then((late: unknown) => {
        if (isSocket(late)) {
          // `ws` reports closing a socket that is still connecting as an error event: unheard, it is an uncaught exception
          late.onerror = () => undefined;
          late.close();
        }
        return undefined;
      })
      .catch(() => undefined);
  }
  failed(new Error(notASocket(socket)));
  return closedSocket();
}
