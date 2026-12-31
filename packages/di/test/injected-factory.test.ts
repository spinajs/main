import 'mocha';
import { expect } from 'chai';

import { AddDependencyForProperty, Autoinject, Container, IContainer, Inject } from '../src/index.js';

describe('an injected factory', () => {
  abstract class Clock {
    public Source: IContainer;
  }

  class Consumer {
    @Autoinject(Clock)
    public Clock: Clock;
  }

  it('gets the container that builds the consumer', () => {
    @Inject(Clock)
    class ConstructorConsumer {
      constructor(public Clock: Clock) {}
    }

    const root = new Container();
    root.register((c: IContainer) => ({ Source: c })).as(Clock);
    const child = root.child();
    const grandchild = child.child();

    expect(child.resolve(Consumer).Clock.Source).to.equal(child);
    expect(grandchild.resolve(ConstructorConsumer).Clock.Source).to.equal(grandchild);
  });

  it('gets the container that owns a singleton consumer', () => {
    const root = new Container();
    root.register((c: IContainer) => ({ Source: c })).as(Clock);
    root.register(Consumer).asSelf();

    expect(root.child().resolve(Consumer).Clock.Source).to.equal(root);
  });

  it('keeps two factories apart in an isolating child', () => {
    abstract class Region {
      public Name: string;
    }

    class Report {
      @Autoinject(Clock)
      public Clock: Clock;

      @Autoinject(Region)
      public Region: Region;
    }

    const root = new Container();
    root.register((c: IContainer) => ({ Source: c })).as(Clock);
    root.register(() => ({ Name: 'eu' })).as(Region);

    const report = root.child({ isolateSingletons: true }).resolve(Report);
    expect(report.Clock).to.have.property('Source');
    expect(report.Region).to.deep.equal({ Name: 'eu' });
  });

  it('gets the container for every service a serviceFunc lists', () => {
    class Client {}
    class Stomp extends Client {}
    class Memory extends Client {}

    class Queue {
      @AddDependencyForProperty((descriptor, _target, propertyKey) => {
        const serviceFunc = () => [
          { service: 'Stomp', options: 'orders' },
          { service: 'Memory', options: undefined },
          { service: 'Stomp', options: 'mails' },
        ];
        descriptor.inject.push({ autoinject: true, autoinjectKey: propertyKey, inject: Client, serviceFunc });
      })
      public Clients: unknown[];
    }

    const root = new Container();
    root.register(Stomp).as(Client);
    root.register(Memory).as(Client);
    root.register((c: IContainer, topic: string) => ({ Source: c, topic })).as(Stomp);

    const child = root.child({ isolateSingletons: true });
    const [orders, memory, mails] = child.resolve(Queue).Clients;
    expect(orders).to.deep.equal({ Source: child, topic: 'orders' });
    expect(memory).to.be.instanceOf(Memory);
    expect(mails).to.deep.equal({ Source: child, topic: 'mails' });
  });

  it('injects a string key that an ancestor registered', () => {
    // @Inject is typed for classes, the container takes any key.
    @Inject('mailer' as never)
    class Newsletter {
      constructor(public Mailer: unknown) {}
    }

    class Mailer {}

    const root = new Container();
    root.register(Mailer).as('mailer');

    expect(root.child().resolve(Newsletter).Mailer).to.be.instanceOf(Mailer);
  });
});
