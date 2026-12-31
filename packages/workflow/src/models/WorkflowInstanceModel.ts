import { Bool, Connection, Int64, Json, Model, ModelBase, Primary } from '@spinajs/orm';
import type { SerializedError, WorkflowStatus } from '../contract.js';
import { WORKFLOW_CONNECTION } from '../workflow-config.js';

@Connection(WORKFLOW_CONNECTION)
@Model('__workflow')
export class WorkflowInstanceModel extends ModelBase {
  @Primary()
  public Id: string;

  public Workflow: string;

  public Version: number;

  public Status: WorkflowStatus;

  public Reason: string | null;

  @Json()
  public Input: unknown;

  @Json()
  public Result: unknown;

  @Json()
  public Error: SerializedError | null;

  @Int64('number')
  public WakeAt: number | null;

  public WaitingFor: string | null;

  public Attempt: number;

  public ClaimedBy: string | null;

  @Int64('number')
  public ClaimedUntil: number | null;

  public ClaimEpoch: number;

  @Bool()
  public CancelRequested: boolean;

  @Int64('number')
  public CreatedAt: number;

  @Int64('number')
  public UpdatedAt: number;

  @Int64('number')
  public FinishedAt: number | null;

  public TraceParent: string | null;

  /** The tenant the instance was started in; null for an instance of no tenant. */
  public Tenant: string | null;
}
