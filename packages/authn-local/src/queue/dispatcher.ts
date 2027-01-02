import { authnAppEnv } from '@spinajs/authn/env';
import { Config, Configuration, isDevOrTestEnv } from '@spinajs/configuration';
import { Autoinject, DI, Injectable, PerChildInstance } from '@spinajs/di';
import { InvalidOption } from '@spinajs/exceptions';
import { QueueService } from '@spinajs/queue';
import type { IMessageRoutingOption } from '@spinajs/queue';

import { AuthnMailDispatcher } from '../mail/contracts.js';
import type { AuthnMailRequest } from '../mail/contracts.js';
import { AuthnMailJob } from './job.js';

const ROUTE = 'queue.routing.AuthnMailJob';

type Route = string | IMessageRoutingOption;

/**
 * Emits an `AuthnMailJob` per request; a queue consumer delivers it. Outside development and test it refuses to start when
 * the job goes to a connection that delivers nothing: every reset and invite mail would be lost.
 */
@Injectable(AuthnMailDispatcher)
@PerChildInstance()
export class QueueAuthnMailDispatcher extends AuthnMailDispatcher {
  @Autoinject(Configuration)
  protected Configuration: Configuration;

  @Config('queue.default')
  protected DefaultConnection: string | undefined;

  @Config(ROUTE)
  protected Route: Route | Route[] | undefined;

  @Config('queue.connections')
  protected Connections: { name?: string; service?: string }[] | undefined;

  private readonly pending = new Set<Promise<void>>();

  /** Without `queue`, the container's `QueueService`. */
  constructor(protected readonly Queue?: Pick<QueueService, 'emit'>) {
    super();
  }

  public resolve(): void {
    if (!isDevOrTestEnv(authnAppEnv(this.Configuration))) this.checkRoute();
    super.resolve();
  }

  public async dispatch(request: AuthnMailRequest): Promise<void> {
    const emitted = this.emit(AuthnMailJob.of(request));
    this.pending.add(emitted);
    try {
      await emitted;
    } finally {
      this.pending.delete(emitted);
    }
  }

  public async drain(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.allSettled([...this.pending]);
    }
  }

  /** Reads the route the way `QueueService` does: a route without a connection goes to the default one. */
  protected checkRoute(): void {
    const remedy = "configure a queue connection that delivers, or set authn.local.mail.delivery to 'InlineAuthnMailDispatcher'";
    for (const route of [this.Route].flat()) {
      const name = (typeof route === 'object' ? route?.connection : undefined) ?? this.DefaultConnection;
      // QueueService keeps the last connection of a name.
      const connection = this.Connections?.findLast((c) => c?.name === name);
      if (!connection) {
        throw new InvalidOption(`${ROUTE}: AuthnMailJob goes to the queue connection ${JSON.stringify(name ?? null)}, which queue.connections does not define, so no reset or invite mail would be sent; ${remedy}`);
      }
      if (connection.service === 'BlackHoleQueueClient') {
        throw new InvalidOption(`${ROUTE}: AuthnMailJob goes to the queue connection ${JSON.stringify(name)}, a BlackHoleQueueClient that drops every reset and invite mail; ${remedy}`);
      }
    }
  }

  private async emit(job: AuthnMailJob): Promise<void> {
    const queue = this.Queue ?? (await DI.resolve(QueueService));
    await queue.emit(job);
  }
}
