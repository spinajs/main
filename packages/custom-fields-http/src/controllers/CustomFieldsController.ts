import { GLOBAL } from '@spinajs/authz';
import type { ResourceRef } from '@spinajs/authz';
import { Access } from '@spinajs/authz-http';
import { Config } from '@spinajs/configuration';
import { CustomFieldDefinitions, CustomFieldModels, CustomFieldValuesUnreadable } from '@spinajs/custom-fields';
import type { CustomFieldDefinition } from '@spinajs/custom-fields';
import { Autoinject, DI } from '@spinajs/di';
import { BaseController, BasePath, Body, CodedHttpException, Del, Get, Ok, OnError, Param, Patch, Post } from '@spinajs/http';
import { guessLanguage } from '@spinajs/intl';
import { viewOf } from '../definition-view.js';
import type { ICustomFieldDefinitionView } from '../definition-view.js';
import { CustomFieldChangeDto, CustomFieldInputDto } from '../dto.js';

// Never the type alone: that check lets a role that is held at one tenant through, in every tenant.
const DEFINITIONS_SCOPE = { resource: (): ResourceRef => DI.resolve(CustomFieldModels).definitionsScope() ?? GLOBAL };

/**
 * The custom fields of the models that take them.
 *
 * @tags Custom fields
 */
@BasePath('custom-fields')
export class CustomFieldsController extends BaseController {
  @Autoinject(CustomFieldDefinitions)
  protected Definitions: CustomFieldDefinitions;

  @Config('intl.defaultLocale')
  protected DefaultLocale: string;

  /**
   * List the custom fields of an entity
   *
   * @param entity Name of the entity, by default the table name of its model
   * @returns {ICustomFieldDefinitionView[]} The fields by position
   * @response 404 No model takes custom fields as this entity
   */
  @Get(':entity')
  @Access('custom-fields.definition:read', DEFINITIONS_SCOPE)
  public async list(@Param() entity: string) {
    const { fields } = await this.Definitions.of(entity);
    return new Ok(fields.map((field) => this.view(field)));
  }

  /**
   * Define a custom field
   *
   * @param entity Name of the entity
   * @returns {ICustomFieldDefinitionView} The new field
   * @response 404 No model takes custom fields as this entity
   * @response 409 The entity has a field with this key
   */
  @Post(':entity')
  @Access('custom-fields.definition:write', DEFINITIONS_SCOPE)
  public async define(@Param() entity: string, @Body({ required: true }) input: CustomFieldInputDto) {
    return new Ok(this.view(await this.Definitions.define(entity, input)));
  }

  /**
   * Change or rename a custom field
   *
   * @param entity Name of the entity
   * @param key Key of the field
   * @returns {ICustomFieldDefinitionView} The changed field
   * @response 404 The field does not exist
   * @response 409 The new key is taken, the new type cannot read the stored values, or another request changed the field
   */
  @Patch(':entity/:key')
  @Access('custom-fields.definition:write', DEFINITIONS_SCOPE)
  @OnError(CustomFieldValuesUnreadable, (error) => new CodedHttpException(409, 'custom-fields.values-unreadable', error.message), { stages: ['action'] })
  public async change(@Param() entity: string, @Param() key: string, @Body({ required: true }) input: CustomFieldChangeDto) {
    const { force, ...change } = input;
    return new Ok(this.view(await this.Definitions.change(entity, key, change, { force })));
  }

  /**
   * Remove a custom field and its stored values
   *
   * @param entity Name of the entity
   * @param key Key of the field
   * @returns The field is removed
   * @response 404 The field does not exist
   */
  @Del(':entity/:key')
  @Access('custom-fields.definition:write', DEFINITIONS_SCOPE)
  public async remove(@Param() entity: string, @Param() key: string) {
    await this.Definitions.remove(entity, key);
    return new Ok();
  }

  protected view(field: CustomFieldDefinition): ICustomFieldDefinitionView {
    return viewOf(field, [guessLanguage(), this.DefaultLocale]);
  }
}
