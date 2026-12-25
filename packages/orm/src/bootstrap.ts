import { DI } from '@spinajs/di';
import type { Constructor, Container } from '@spinajs/di';
import { ManyToManyRelationList, OneToManyRelationList } from './relation-objects.js';
import { ORM_RELATION_HAS_MANY_FACTORY, ORM_RELATION_HAS_MANY_TO_MANY_FACTORY } from './tokens.js';

/**
 * Register default relation type factory
 * for hasMany & hasManyToMany
 *
 * It can be overriden program-wide
 * by registering new factory that return other type.
 *
 * To change relation type for single use - set relation option
 * `type` property in decorators
 */
DI.register((_: Container, type: Constructor<unknown>) => (type.name.toLowerCase() === 'relation' ? OneToManyRelationList : type)).asToken(ORM_RELATION_HAS_MANY_FACTORY);
DI.register((_: Container, type: Constructor<unknown>) => (type.name.toLowerCase() === 'relation' ? ManyToManyRelationList : type)).asToken(ORM_RELATION_HAS_MANY_TO_MANY_FACTORY);
