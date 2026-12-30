import { Configuration } from '@spinajs/configuration';
import { Autoinject, Bootstrapper, Container, Injectable } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { MessageBus } from './bus.js';

/**
 * Creates the bus with the Configuration: a wrong `messageBus.transport` fails the start, and the container, which disposes
 * the latest service first, ends the bus after every server. It opens no connection.
 */
@Injectable(Bootstrapper)
export class MessageBusBootstrapper extends Bootstrapper {
  @Autoinject(Container)
  protected Container: IContainer;

  public bootstrap(): void {
    const create = (): unknown => this.Container.resolve(MessageBus);
    // Bootstrappers run before Configuration resolves. Not the one of a parent: an application in a child container has its own.
    if (this.Container.isResolved(Configuration, false)) create();
    else this.Container.once('di.resolved.Configuration', create);
  }
}
