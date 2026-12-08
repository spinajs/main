import type { IRelation } from '@spinajs/orm';
import { forEachTenant, runAcrossTenants, runInTenant } from '@spinajs/tenancy';
import { Country, Invoice } from './models.js';

export class InvoiceService {
  public async open() {
    return Invoice.where('Id', 1);
  }

  public async countries() {
    return Country.where('Id', 1);
  }

  public async inTenant() {
    return runInTenant('acme', () => this.open());
  }

  public async everywhere() {
    return Invoice.where('Id', 2).acrossTenants('nightly report');
  }

  public async rollup() {
    await runAcrossTenants('usage rollup', async () => {
      await Invoice.where('Id', 3);
    });
  }

  public async each() {
    await forEachTenant(async () => {
      await this.open();
    });
  }

  public async relink(lines: IRelation<Invoice, Invoice>) {
    await lines.sync(function () {
      this.acrossTenants('relinks the lines of every tenant');
    });
  }
}
