export interface UnreadableTrail {
  readonly trail: string;
  readonly reason: string;
}

export interface EventRef {
  readonly trail: string;
  readonly seq: number;
  readonly at: string;
  readonly action: string;
  readonly actor: string;
  readonly subject?: { readonly type: string; readonly id: string };
  readonly outcome: string;
}
