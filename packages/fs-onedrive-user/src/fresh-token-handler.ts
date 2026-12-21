import type { Context, Middleware } from '@microsoft/microsoft-graph-client';
import { InvalidOperation } from '@spinajs/exceptions';
import type { UserCall } from './user-call.js';

/**
 * Sends a request that Graph answered 401 once more with a fresh token, as the client of `@spinajs/msgraph` does. Graph has
 * not processed such a request, so this is safe for every method.
 */
export class FreshTokenHandler implements Middleware {
  protected next: Middleware | undefined;

  constructor(protected readonly call: () => UserCall) {}

  public setNext(next: Middleware): void {
    this.next = next;
  }

  public async execute(context: Context): Promise<void> {
    if (!this.next) throw new InvalidOperation('fs-onedrive-user: FreshTokenHandler is the last middleware');
    const { request } = context;
    // Copied before the first try adds its token. The client passes a plain object and looks names up as they are written.
    const options = { ...context.options, headers: { ...context.options?.headers } };
    // A redirect replaces the request, and the pre-authenticated URL it leads to gets no token.
    const refused = () => context.response?.status === 401 && context.request === request;

    await this.next.execute(context);
    if (!refused()) return;

    const call = this.call();
    await context.response?.body?.cancel();
    await call.forget();
    context.options = options;
    await this.next.execute(context);
    if (refused()) throw await call.refuse();
  }
}
