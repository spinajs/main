import 'mocha';
import { expect } from 'chai';
import { RouteMiddleware } from '@spinajs/http';
import type { MiddlewareStage } from '@spinajs/http';
import { ResponseCacheRules } from '../src/rules.js';

class Own extends RouteMiddleware {}

class WithoutHook extends RouteMiddleware {}

class Before extends RouteMiddleware {
  public onBefore(): void {}
}

class After extends RouteMiddleware {
  public onAfter(): void {}
}

class Finish extends RouteMiddleware {
  public onFinish(): void {}
}

class Around extends RouteMiddleware {
  public onAround(_invocation: unknown, proceed: () => Promise<unknown>): Promise<void> {
    return proceed().then(() => undefined);
  }
}

class Staged extends Before {
  constructor(public override readonly Stage: MiddlewareStage) {
    super();
  }
}

describe('ResponseCacheRules.refusalToServe', () => {
  const rules = new ResponseCacheRules();
  const own = new Own();

  it('lets a stored reply answer only where no middleware mounted after the cache would be skipped', () => {
    const skipped: [RouteMiddleware, boolean][] = [
      [new Before(), true],
      [new After(), true],
      [new Finish(), true],
      [new Around(), true],
      [new Staged('inner'), true],
      [new Staged('outer'), false],
      [new Staged('beforePolicy'), false],
      [new WithoutHook(), false],
    ];
    for (const [other, refused] of skipped) {
      const name = `${other.constructor.name} ${other.Stage ?? ''}`;
      const after = rules.refusalToServe(own, [own, other], 'principal');
      if (refused) expect(String(after), name).to.contain(`${other.constructor.name} is mounted after @ResponseCache`);
      else expect(after, name).to.eq(undefined);
      expect(rules.refusalToServe(own, [other, own], 'principal'), `${name}, mounted before`).to.eq(undefined);
    }
  });

  it('answers nothing from the store when it cannot find itself among the middlewares of the route', () => {
    for (const mounted of [[], [new WithoutHook()]]) expect(rules.refusalToServe(own, mounted, 'principal')).to.eq('the middlewares mounted on the route cannot be read');
  });
});
