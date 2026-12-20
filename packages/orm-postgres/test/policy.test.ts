import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { CreatePolicyQueryBuilder, SchemaQueryBuilder, Wrapper, outer } from '@spinajs/orm';
import type { PolicyCommand, PolicyKind } from '@spinajs/orm';

import { PostgresOrmDriver } from '../src/index.js';

describe('postgres row level security policies', function () {
  this.timeout(15000);

  let driver: PostgresOrmDriver;

  beforeEach(async () => {
    driver = await DI.resolve(PostgresOrmDriver, [{ Name: 'postgres-policy-test', Driver: 'orm-driver-postgres' } as any]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  const schema = () => driver.Container.resolve(SchemaQueryBuilder, [driver]);
  const policy = (build: (p: CreatePolicyQueryBuilder) => void) => schema().createPolicy('docs_read', 'docs', build).toDB();

  it('writes the where conditions as the USING clause, values as literals', () => {
    const out = policy((p) => {
      p.for('SELECT').where('owner', `it's`).where('level', '>', 2);
    });
    expect(out.expression).to.eq(`CREATE POLICY "docs_read" ON "docs" FOR SELECT USING ("owner" = 'it''s' AND "level" > 2)`);
    expect(out.bindings).to.deep.eq([]);
  });

  it('writes roles, WITH CHECK and a policy without USING', () => {
    expect(
      policy((p) => {
        p.for('ALL').to('app_system').whereSessionSetting('spina.bypass', 'on').withCheck(true);
      }).expression,
    ).to.eq(`CREATE POLICY "docs_read" ON "docs" FOR ALL TO "app_system" USING (current_setting('spina.bypass', true) = 'on') WITH CHECK (true)`);
    expect(
      policy((p) => {
        p.for('INSERT').withCheck(true);
      }).expression,
    ).to.eq(`CREATE POLICY "docs_read" ON "docs" FOR INSERT WITH CHECK (true)`);
  });

  it('correlates a sub-query with the policy table through outer()', () => {
    const out = policy((p) => {
      p.for('SELECT').whereExist(
        driver
          .select()
          .from('grants', 's')
          .whereColumn('scope_id', '=', outer(Wrapper.Text('id')))
          .whereIn('role', ['editor', 'viewer'])
          .whereInSessionList('subject_key', 'spina.subject_keys'),
      );
    });
    expect(out.expression).to.include('FROM "grants" as "s"');
    expect(out.expression).to.match(/"s"\."scope_id" = (CAST\("docs"\."id" AS TEXT\)|"docs"\."id"::text)/);
    expect(out.expression).to.match(/"role" IN \('editor', ?'viewer'\)/);
    expect(out.expression).to.not.include('?');
    expect(out.bindings).to.deep.eq([]);
  });

  it('refuses conditions that compile to nothing instead of writing a policy without USING', () => {
    expect(() =>
      policy((p) => {
        p.for('SELECT').where(() => undefined);
      }),
    ).to.throw(InvalidArgument, /no USING/);
  });

  it('refuses a where call that adds no condition, which would write a policy without USING', () => {
    expect(() =>
      policy((p) => {
        p.for('SELECT').whereAll(() => {});
      }),
    ).to.throw(InvalidArgument, /policy docs_read on docs.*no USING/);
  });

  it('refuses a policy other than INSERT without any condition', () => {
    expect(() =>
      policy((p) => {
        p.for('SELECT');
      }),
    ).to.throw(InvalidArgument, /policy docs_read on docs.*no USING/);
  });

  it('writes WITH CHECK (false)', () => {
    expect(
      policy((p) => {
        p.for('INSERT').withCheck(false);
      }).expression,
    ).to.eq(`CREATE POLICY "docs_read" ON "docs" FOR INSERT WITH CHECK (false)`);
  });

  it('writes a list longer than SqlInStatement.listThreshold as one untyped array literal', () => {
    const many = Array.from({ length: 2000 }, (_, i) => `v${i}`);
    const array = `'{${many.map((v) => `"${v}"`).join(',')}}'`;

    const allowed = policy((p) => {
      p.for('SELECT').whereIn('role', many);
    });
    expect(allowed.expression).to.eq(`CREATE POLICY "docs_read" ON "docs" FOR SELECT USING ("role" = ANY(${array}))`);
    expect(allowed.bindings).to.deep.eq([]);

    expect(
      policy((p) => {
        p.for('SELECT').whereNotIn('role', many);
      }).expression,
    ).to.eq(`CREATE POLICY "docs_read" ON "docs" FOR SELECT USING ("role" <> ALL(${array}))`);
  });

  it('refuses a command postgres has no policy for', () => {
    expect(() =>
      policy((p) => {
        p.for('TRUNCATE' as never);
      }),
    ).to.throw(InvalidArgument);
  });

  it('drops a policy', () => {
    expect(schema().dropPolicy('docs_read', 'docs').ifExists().toDB().expression).to.eq('DROP POLICY IF EXISTS "docs_read" ON "docs"');
    expect(schema().dropPolicy('docs_read', 'docs').toDB().expression).to.eq('DROP POLICY "docs_read" ON "docs"');
  });

  it('writes AS RESTRICTIVE or AS PERMISSIVE, and no AS clause when unset', () => {
    expect(
      policy((p) => {
        p.restrictive().for('ALL').where('owner', 'a');
      }).expression,
    ).to.eq(`CREATE POLICY "docs_read" ON "docs" AS RESTRICTIVE FOR ALL USING ("owner" = 'a')`);
    expect(
      policy((p) => {
        p.restrictive().permissive().for('SELECT').where('owner', 'a');
      }).expression,
    ).to.eq(`CREATE POLICY "docs_read" ON "docs" AS PERMISSIVE FOR SELECT USING ("owner" = 'a')`);
    expect(
      policy((p) => {
        p.for('SELECT').where('owner', 'a');
      }).expression,
    ).to.not.include(' AS ');
  });

  it('refuses a restrictive INSERT policy without WITH CHECK, which would restrict nothing', () => {
    expect(() =>
      policy((p) => {
        p.restrictive().for('INSERT');
      }),
    ).to.throw(InvalidArgument, /policy docs_read on docs.*RESTRICTIVE FOR INSERT.*no WITH CHECK/);
  });

  it('writes a restrictive INSERT policy with WITH CHECK (false)', () => {
    expect(
      policy((p) => {
        p.restrictive().for('INSERT').withCheck(false);
      }).expression,
    ).to.eq(`CREATE POLICY "docs_read" ON "docs" AS RESTRICTIVE FOR INSERT WITH CHECK (false)`);
  });

  it('writes WITH CHECK from conditions, values as literals', () => {
    const out = policy((p) => {
      p.for('ALL')
        .where('owner', 'a')
        .withCheck(function () {
          this.where('owner', `it's`).orWhere('level', '>', 2);
        });
    });
    expect(out.expression).to.eq(`CREATE POLICY "docs_read" ON "docs" FOR ALL USING ("owner" = 'a') WITH CHECK ("owner" = 'it''s' OR "level" > 2)`);
    expect(out.bindings).to.deep.eq([]);
  });

  it('correlates a sub-query of WITH CHECK with the policy table', () => {
    const out = policy((p) => {
      p.for('UPDATE')
        .where(true)
        .withCheck(function () {
          this.whereExist(driver.select().from('grants', 's').whereColumn('scope_id', '=', outer(Wrapper.Text('id'))));
        });
    });
    expect(out.expression).to.match(/WITH CHECK \(EXISTS \( SELECT .* FROM "grants" as "s" WHERE "s"\."scope_id" = (CAST\("docs"\."id" AS TEXT\)|"docs"\."id"::text) \)\)$/);
  });

  it('refuses WITH CHECK conditions that compile to nothing', () => {
    expect(() =>
      policy((p) => {
        p.for('ALL')
          .where('a', 1)
          .withCheck(function () {
            this.where(() => undefined);
          });
      }),
    ).to.throw(InvalidArgument, /WITH CHECK/);
  });

  it('keeps the last withCheck call', () => {
    expect(
      policy((p) => {
        p.for('UPDATE')
          .where(true)
          .withCheck(function () {
            this.where('a', 1);
          })
          .withCheck(true);
      }).expression,
    ).to.match(/WITH CHECK \(true\)$/);
  });

  it('refuses a policy kind assigned outside the two values', () => {
    // a JavaScript caller can assign any string to the public field
    expect(() => policy((p) => { p.for('ALL').where('a', 1).Kind = 'RESTRICTIVE FOR ALL USING (true) --' as PolicyKind; })).to.throw(InvalidArgument, /policy kind/);
  });

  it('refuses a policy command assigned outside the for() values', () => {
    // a JavaScript caller can assign any string to the public field
    expect(() => policy((p) => { p.where('a', 1).Command = 'ALL USING (true) --' as PolicyCommand; })).to.throw(InvalidArgument, /policy command/);
  });

  it('refuses WITH CHECK on a SELECT or DELETE policy', () => {
    for (const command of ['SELECT', 'DELETE'] as const) {
      expect(() => policy((p) => { p.for(command).where('a', 1).withCheck(true); })).to.throw(InvalidArgument, `policy docs_read on docs: a FOR ${command} policy has no WITH CHECK`);
      expect(() =>
        policy((p) => {
          p.for(command)
            .where('a', 1)
            .withCheck(function () {
              this.where('b', 2);
            });
        }),
      ).to.throw(InvalidArgument, /no WITH CHECK/);
    }
  });

  it('refuses USING conditions on an INSERT policy', () => {
    expect(() => policy((p) => { p.for('INSERT').where('a', 1).withCheck(true); })).to.throw(InvalidArgument, /policy docs_read on docs: a FOR INSERT policy has no USING clause/);
  });
});
