import { Model, ModelBase, Primary } from '@spinajs/orm';

// An application's own functions under the names of authz-orm's: its registry never sees what they register.
function registerAccessResource(_model: unknown, _type: string, _options?: object): void {}
function AccessResource(_type: string, _options?: object): ClassDecorator {
  return () => undefined;
}

@Model('own')
export class Own extends ModelBase<Own> {
  @Primary() public Id: number;
}

registerAccessResource(Own, 'own', { owner: 'OwnerId' });
registerAccessResource(Own, 'own', { owner: 'AuthorId' });

@AccessResource('own-decorated', { rls: true })
@Model('own-decorated')
export class OwnDecorated extends ModelBase<OwnDecorated> {
  @Primary() public Id: number;
}

registerAccessResource(OwnDecorated, 'own-decorated');

@Model('mixed')
export class Mixed extends ModelBase<Mixed> {
  @Primary() public Id: number;
}

registerAccessResource(Mixed, 'mixed', { owner: 'AuthorId' });
