import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import type { IController, IPolicyGroup, IRoute, Request } from '@spinajs/http';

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
