import { Connection, Int64, Json, Model, ModelBase, Primary } from '@spinajs/orm';
import type { EventState } from '../contract.js';
import { WORKFLOW_CONNECTION } from '../workflow-config.js';

@Connection(WORKFLOW_CONNECTION)
@Model('__workflow_event')
export class WorkflowEventModel extends ModelBase {
  @Primary()
  @Int64('number')
  public Id: number;

  public InstanceId: string;

  public Name: string;

  @Json()
  public Payload: unknown;

  public Principal: string | null;

  public DedupKey: string | null;

  public State: EventState;

  public ConsumedByKey: string | null;

  @Int64('number')
  public ReceivedAt: number;
}
