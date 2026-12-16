/** One placement's outcome, for the report `migrate-up` prints. */
export interface IPlacementMigrationOutcome {
  /** What the placement belongs to, as the report names it: a tenant id for tenancy. */
  readonly placement: string;
  readonly status: 'migrated' | 'current' | 'skipped' | 'failed';
  /** Class names, in the order they ran. */
  readonly executed: readonly string[];
  readonly error?: string;
}

export interface IPlacementMigrationReport {
  readonly outcomes: readonly IPlacementMigrationOutcome[];
  /** Set when the run stopped before it migrated any placement. */
  readonly aborted?: string;
}

/**
 * Runs the `PerPlacement` migrations the current unit of work asks for, after `migrate-up` applied the unmarked ones.
 * A package that owns placements registers one; with none registered `migrate-up` migrates no placement.
 */
export abstract class PlacementMigrations {
  /** Whether the unit of work asks for placements to be migrated. */
  public abstract requested(): boolean;

  public abstract run(): Promise<IPlacementMigrationReport>;
}
