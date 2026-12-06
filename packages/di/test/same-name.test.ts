import 'mocha';
import { expect } from 'chai';
import { Container } from '../src/index.js';

abstract class Billing {}

// Each call declares a new class object named Invoice, as two modules of one process would.
const invoiceClass = () =>
  class Invoice extends Billing {
    public readonly made = Symbol('instance');
  };

const sameNameWarnings = async (run: () => void): Promise<Error[]> => {
  const seen: Error[] = [];
  const listener = (warning: Error & { code?: string }) => {
    if (warning.code === 'SPINAJS_DI_SAME_NAME') seen.push(warning);
  };
  process.on('warning', listener);
  try {
    run();
    // process.emitWarning delivers on a later tick
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    process.off('warning', listener);
  }
  return seen;
};

describe('two classes of one name', () => {
  it('warns when a second class of an existing name is registered under the same key, naming the key and the class', async () => {
    const c = new Container();
    const seen = await sameNameWarnings(() => {
      c.register(invoiceClass()).as(Billing);
      c.register(invoiceClass()).as(Billing);
    });

    expect(seen).to.have.length(1);
    expect(seen[0].message).to.contain('Billing').and.to.contain('Invoice');
  });

  it('warns once per name, however often it happens', async () => {
    const c = new Container();
    const seen = await sameNameWarnings(() => {
      c.register(invoiceClass()).as(Billing);
      c.register(invoiceClass()).as(Billing);
      c.register(invoiceClass()).as(Billing);
    });

    expect(seen).to.have.length(1);
  });

  it('warns when a class resolves to the cached instance of another class of its name', async () => {
    const c = new Container();
    const first = invoiceClass();
    const second = invoiceClass();
    const seen = await sameNameWarnings(() => {
      c.resolve(first);
      c.resolve(second);
      c.resolve(second);
    });

    expect(seen).to.have.length(1);
    expect(seen[0].message).to.contain('Invoice');
  });

  it('does not warn for the same class registered or resolved twice', async () => {
    const c = new Container();
    const Invoice = invoiceClass();
    const seen = await sameNameWarnings(() => {
      c.register(Invoice).as(Billing);
      c.register(Invoice).as(Billing);
      c.resolve(Invoice);
      c.resolve(Invoice);
    });

    expect(seen).to.deep.eq([]);
  });

  it('does not warn when a value bound under the class name is an object of another class', async () => {
    const c = new Container();
    const Invoice = invoiceClass();
    const seen = await sameNameWarnings(() => {
      c.register({ fake: true }).asValue('Invoice');
      c.resolve(Invoice);
      c.resolve(Invoice);
    });

    expect(seen).to.deep.eq([]);
  });

  it('does not warn for a replacement asked for with replace', async () => {
    const c = new Container();
    const seen = await sameNameWarnings(() => {
      c.register(invoiceClass()).as(Billing);
      c.register(invoiceClass()).as(Billing, { replace: true });
    });

    expect(seen).to.deep.eq([]);
  });

  it('does not warn for the documented replacement of an ancestor class by name in a child container', async () => {
    const parent = new Container();
    const child = parent.child();
    const seen = await sameNameWarnings(() => {
      parent.register(invoiceClass()).as(Billing);
      child.register(invoiceClass()).as(Billing);
      child.resolve(Array.chainOf(Billing));
    });

    expect(seen).to.deep.eq([]);
  });
});
