import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { ResourceNotFound } from '@spinajs/exceptions';
import { Ok } from '@spinajs/http';
import type { IController, IMiddlewareContext, IPolicyGroup, IRoute, Request } from '@spinajs/http';

import { SwitchedOffGroups } from '../../src/middleware/switched-off-groups.js';
import { GroupGate } from '../../src/policies/v3/groups.js';

class BrokenGate extends GroupGate {
  public execute(): Promise<void> {
    return Promise.reject(new Error('gate store down'));
  }
}

class GateProbe extends SwitchedOffGroups {
  public offFor(group: IPolicyGroup): Promise<boolean> {
    return this.holdsGateOff(group, {} as Request, {} as IRoute, {} as IController);
  }
}

describe('SwitchedOffGroups and a gate that fails', () => {
  it('lets an error other than the gate 404 through instead of hiding the route', async () => {
    const probe = new GateProbe();
    Object.assign(probe, { Container: DI.RootContainer });
    let caught: unknown;
    try {
      await probe.offFor([{ Type: BrokenGate, Options: [] }]);
    } catch (err) {
      caught = err;
    }
    expect((caught as Error | undefined)?.message).to.eq('gate store down');
  });
});

describe('SwitchedOffGroups and a replaced NotFoundMiddleware', () => {
  class OffGate extends GroupGate {
    public execute(): Promise<void> {
      return Promise.reject(new ResourceNotFound('off'));
    }
  }

  it("answers a switched-off route with the app's NotFoundMiddleware answer", async () => {
    const mine = new Ok({ mine: true });
    const probe = new SwitchedOffGroups();
    Object.assign(probe, { Container: DI.RootContainer, NotFound: { reply: () => mine } });
    const route = { Policies: [] } as unknown as IRoute;
    const controller = { Descriptor: { Policies: [[{ Type: OffGate, Options: [] }]] } } as unknown as IController;

    expect(await probe.onBefore({ req: {}, route, controller } as unknown as IMiddlewareContext)).to.eq(mine);
  });
});
