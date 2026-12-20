export interface UnreadableTrail {
  readonly trail: string;
  readonly reason: string;
}

export interface EventRef {
  readonly trail: string;
  /** The connection the event was read on, when it is not the trail's own; `seq` is a position there. */
  readonly connection?: string;
  readonly seq: number;
  readonly at: string;
  readonly action: string;
  readonly actor: string;
  readonly subject?: { readonly type: string; readonly id: string };
  readonly outcome: string;
}
