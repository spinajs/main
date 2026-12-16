import type { Constructor } from '@spinajs/di';
import type { ModelBase } from '@spinajs/orm';

export interface PersonalDataOptions { readonly category: string; readonly erasedValue?: string | number | boolean | null; readonly retention?: string; readonly retentionFrom?: string; readonly purpose?: string }
export interface PersonalModelOptions { readonly erase?: 'blank' | 'delete'; readonly retention?: string; readonly retentionFrom?: string; readonly purpose?: string }
export declare function PersonalData(options: PersonalDataOptions): PropertyDecorator;
export declare namespace PersonalData {
  function Model(options: PersonalModelOptions): ClassDecorator;
}
export declare function DataSubject(options?: { readonly type?: string }): ClassDecorator;
export declare function registerPersonalData(model: Constructor<ModelBase>, column: string, options: PersonalDataOptions): void;
export declare function registerDataSubject(model: Constructor<ModelBase>, options?: { readonly type?: string }): void;
