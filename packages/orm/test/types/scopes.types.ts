import type { ISelectQueryBuilder, IWhereBuilder } from '@spinajs/orm';
import { Team, Upload, UploadScopes, User } from './models.js';

class ChildUploadScopes extends UploadScopes {
  public mine<B extends IWhereBuilder<Upload> & ChildUploadScopes>(this: B): B {
    return this.where('id', 'me');
  }
}

class ChildUpload extends Upload {
  public static readonly _queryScopes: ChildUploadScopes = new ChildUploadScopes();
}

export function groups(): void {
  Upload.where(function () { this.ofSession('a'); });
  Upload.query().where(function () { this.ofSession('a').orWhere('id', 'x'); });
  Upload.query().orWhere(function () { this.ofSession('a'); });
  Upload.query().andWhere(function () { this.ofSession('a'); });
  Upload.query().whereNot(function () { this.ofSession('a'); });
  Upload.query().orWhereNot(function () { this.ofSession('a'); });
  Upload.query().whereAny(function () { this.ofSession('a'); }, { id: 'x' });
  Upload.query().whereAll(function () { this.ofSession('a'); });
  Upload.query().whereNone(function () { this.ofSession('a'); });
  Upload.query().when(true, function () { this.ofSession('a'); });
  Upload.query().whereOnJoin(function () { this.ofSession('a'); });
  Upload.query().selectCondition('mine', function () { this.ofSession('a'); });
  Upload.update({ session_id: 'b' }).where(function () { this.ofSession('a'); });
  Upload.destroy().where(function () { this.ofSession('a'); });
}

export function nested(): void {
  Upload.query().where(function () {
    this.where(function () { this.ofSession('a'); }).whereAny(function () { this.ofSession('b'); });
  });
}

export function inherited(): void {
  ChildUpload.query().ofSession('a').mine();
  ChildUpload.query().where(function () { this.ofSession('a').mine(); });
}

export function groupIsNoQuery(): void {
  Upload.query().where(function () {
    // @ts-expect-error a group has the scopes, not the members of the query it is in
    void this.populate;
  });
  Upload.destroy().where(function () {
    // @ts-expect-error the same on a delete
    void this.take;
  });
  User.query().where(function () {
    // @ts-expect-error a scope typed on a select builder does not run on a group
    this.whereEmail('a');
  });
}

export function withoutScopes(query: ISelectQueryBuilder<{ Id: number }[]>): void {
  query.where(function () {
    this.where('Id', 1);
    // @ts-expect-error a builder without scopes gives its groups none
    void this.ofSession;
  });
}

export function afterNarrowing(): void {
  Upload.query().select('id').where(function () { this.ofSession('a'); });
  User.query().populate('Team').where(function () { this.where('Email', 'a'); });
}

export function plainBuilderOfModelWithoutScopes(query: ISelectQueryBuilder<Team[]>): ReturnType<typeof Team.query<typeof Team>> {
  return query;
}
