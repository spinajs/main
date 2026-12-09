import type { ChangeKind, ResourceRef, ResourceType } from '@spinajs/authz';
import type {
  AttributeHistoryContributor,
  AttributeLeafImage,
  CaveatDef,
  CurrentItem,
  HistoryContributor,
  HistoryEdge,
  KeyState,
  ObjectRef,
  OpaqueRef,
  PolicyIR,
  RelationDef,
  RelationName,
  ReplayChange,
  Rewrite,
  StoredEdge,
  StoredPlaceholder,
  StoredPolicySplicer,
  TupleSubjectRef,
  TypeName,
} from '@spinajs/authz-ir';

import type { KindLayout } from './layout.js';

/** DI token of the row contributors: the merged `HistoryContributor` over row images, and where its rows are. Not lane L's token. */
export abstract class RowContributors implements HistoryContributor {
  abstract readonly kind: ChangeKind;
  abstract readonly layout: KindLayout;
  abstract serves(source: RelationDef['source']): boolean;
  abstract coverageType(object: ObjectRef): ResourceType | undefined;
  abstract current(object: ObjectRef, relation: RelationName, source: RelationDef['source']): Promise<CurrentItem<TupleSubjectRef>[]>;
  abstract currentReverse(subject: TupleSubjectRef, relation: RelationName, objectType: TypeName, source: RelationDef['source']): Promise<CurrentItem<ObjectRef>[]>;
  abstract edges(change: ReplayChange): readonly HistoryEdge[];
  abstract subjectAt(image: unknown, at: Date): TupleSubjectRef | undefined;
}

/** DI token of the stored-policy splicers over row images. */
export abstract class RowSplicers implements StoredPolicySplicer {
  abstract readonly kind: 'rule' | 'policy';
  abstract readonly layout: KindLayout;
  abstract locate(opaqueName: string, type: TypeName, relation: RelationName, ir: PolicyIR): StoredPlaceholder | undefined;
  abstract current(store: string): Promise<Array<{ key: string; image: unknown }>>;
  abstract edge(change: ReplayChange): StoredEdge | undefined;
  abstract splice(at: StoredPlaceholder, items: ReadonlyArray<{ key: string; state: KeyState }>, ir: PolicyIR): { term: Rewrite; caveats?: Record<string, CaveatDef>; opaque?: OpaqueRef[] };
}

/** DI token of the scope attribute contributor over row images; at most one part of the kind is registered. */
export abstract class RowAttributeContributors implements AttributeHistoryContributor {
  abstract readonly kind: 'attribute';
  abstract readonly layout: KindLayout;
  abstract key(scope: ResourceRef, path: string): string;
  abstract current(scope: ResourceRef): Promise<AttributeLeafImage[]>;
}
