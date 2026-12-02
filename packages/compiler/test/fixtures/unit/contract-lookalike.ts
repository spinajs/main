declare function defineContract<C>(id?: string): { kind: 'socket-contract'; __c?: C };

export const LOOKALIKE = defineContract<{ commands: { 'x.y': [{ id: string }, void] } }>();
