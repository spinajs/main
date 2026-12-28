import type { ServerResponse } from 'node:http';
import { BasePath, Body, Get, Header, HTTP_STATUS_CODE, Ok, Param, Post, Res, SseResponse } from '@spinajs/http';
import type { ISseEvent } from '@spinajs/http';
import { Access } from '@spinajs/authz-http';
import { isTerminalStatus, parseSseEventId } from '@spinajs/scheduler';

import { SchedulerControllerBase } from '../scheduler-controller.js';
import { SCHEDULER_MANAGE, SCHEDULER_READ, SCHEDULER_RUN } from '../permissions.js';
import { PLATFORM, REQUEST_SCOPE } from '../access.js';
import { LAST_EVENT_ID_SCHEMA, PauseDto, RetryFailedDto, RunNowDto } from '../dto/requests.js';
import { streamScheduleEvents } from '../sse/run-events.js';
import type { IEventSink } from '../sse/run-events.js';
// The controller scan imports this file, and an app may never import the package entry: these register the 409 mapping and the response schema.
import '../errors.js';
import '../dto/responses.js';

/** Holds what a subscription delivers until its stream opens. */
class PendingSink implements IEventSink {
  private stream: IEventSink | undefined;
  private closed = false;
  private readonly held: ISseEvent[] = [];
  private readonly closers: (() => void)[] = [];

  public get Closed(): boolean {
    return this.stream?.Closed ?? this.closed;
  }

  public send(event: ISseEvent): void {
    if (this.stream) this.stream.send(event);
    else this.held.push(event);
  }

  public close(): void {
    if (this.stream) {
      this.stream.close();
      return;
    }
    if (this.closed) return;
    this.closed = true;
    this.held.length = 0;
    for (const callback of this.closers.splice(0)) callback();
  }

  public onClose(callback: () => void): void {
    if (this.stream) this.stream.onClose(callback);
    else if (this.closed) callback();
    else this.closers.push(callback);
  }

  public attach(stream: IEventSink): void {
    this.stream = stream;
    for (const callback of this.closers.splice(0)) stream.onClose(callback);
    for (const event of this.held.splice(0)) stream.send(event);
    if (this.closed) stream.close();
  }
}

/**
 * Scheduler schedules: definitions, health, manual runs, pause control and live events.
 * @tags Scheduler
 */
@BasePath('scheduler/schedules')
export class SchedulesController extends SchedulerControllerBase {
  /**
   * List schedules
   * Every schedule with its spec, next run, pause state, health and last run.
   * @security cookieAuth
   * @returns {ScheduleInfo[]} Schedules
   * @response 401 Unauthorized — authenticated caller required
   * @response 403 Forbidden — scheduler:read required
   */
  @Get('/')
  @Access(SCHEDULER_READ, REQUEST_SCOPE)
  public async list() {
    return new Ok(await this.Scheduler.listSchedules());
  }

  /**
   * Show a schedule
   * Definition, health, recent runs and open error groups of one schedule.
   * @security cookieAuth
   * @param name Schedule name
   * @returns {ScheduleDetail} Schedule details
   * @response 401 Unauthorized — authenticated caller required
   * @response 403 Forbidden — scheduler:read required
   * @response 404 Schedule not found
   */
  @Get(':name')
  @Access(SCHEDULER_READ, REQUEST_SCOPE)
  public async show(@Param() name: string) {
    return new Ok(await this.Scheduler.getSchedule(name));
  }

  /**
   * Run a schedule now
   * Validates `params` against the schedule's parameter schema and queues a manual run that records the
   * caller as `triggeredBy`. A run in progress answers 409 with its id; with `force` the run is queued
   * behind it instead. With `wait` the request is held until the run ends, at most
   * `scheduler.http.runWaitTimeout` ms ( 30 s by default ); the loop that runs it may be on another replica. A run
   * that ended answers 200 with the run in a final status. When the time runs out first the answer is 202 with
   * the run not finished yet ( `queued`, `running`, `retrying` or `emitted`, `finishedAt` null ).
   * @security cookieAuth
   * @param name Schedule name
   * @returns {ISchedulerRunAccepted} Run id and the run, when the request waited
   * @response 200 {ISchedulerRunAccepted} With `wait`: the run ended; `run` is in a final status
   * @response 202 {ISchedulerRunAccepted} Run queued; with `wait`, the wait timed out and `run` is not finished yet
   * @response 400 Invalid body, or params rejected by the schedule's schema
   * @response 401 Unauthorized — authenticated caller required
   * @response 403 Forbidden — scheduler:run required
   * @response 404 Schedule not found
   * @response 409 A run is in progress ( body carries its runId ), or the schedule is hard-paused
   */
  @Post(':name/runs')
  @Access(SCHEDULER_RUN, REQUEST_SCOPE)
  public async runNow(@Param() name: string, @Body() body: RunNowDto) {
    const dto = body ?? new RunNowDto();
    const result = await this.Scheduler.runNow(name, {
      params: dto.params,
      force: dto.force ?? false,
      // bounded: the service refuses an unbounded wait in a process whose own loop is not started
      wait: dto.wait ? { timeoutMs: this.RunWaitTimeoutMs } : false,
      triggeredBy: this.triggeredBy(),
    });

    return result.run && isTerminalStatus(result.run.status) ? new Ok(result) : new Ok(result, { StatusCode: HTTP_STATUS_CODE.ACCEPTED });
  }

  /**
   * Retry all failed runs
   * Queues one retry per failed or dead run of the schedule that finished at or after `since` and has no retry yet,
   * oldest first, executed one at a time.
   * @security cookieAuth
   * @param name Schedule name
   * @response 202 Retries queued; the body lists their run ids
   * @response 400 Missing or invalid since
   * @response 401 Unauthorized — authenticated caller required
   * @response 403 Forbidden — scheduler:run required
   * @response 404 Schedule not found
   */
  @Post(':name/retry-failed')
  @Access(SCHEDULER_RUN, REQUEST_SCOPE)
  public async retryFailed(@Param() name: string, @Body({ required: true }) body: RetryFailedDto) {
    const result = await this.Scheduler.retryFailed(name, body.since, { triggeredBy: this.triggeredBy() });
    return new Ok(result, { StatusCode: HTTP_STATUS_CODE.ACCEPTED });
  }

  /**
   * Pause a schedule
   * Stops new scheduled runs. Manual runs still work unless `hard` is set.
   * @security cookieAuth
   * @param name Schedule name
   * @returns {ScheduleInfo} The paused schedule
   * @response 400 Invalid body
   * @response 401 Unauthorized — authenticated caller required
   * @response 403 Forbidden — scheduler:manage required
   * @response 404 Schedule not found
   */
  @Post(':name/pause')
  @Access(SCHEDULER_MANAGE, REQUEST_SCOPE)
  public async pause(@Param() name: string, @Body() body: PauseDto) {
    return new Ok(await this.Scheduler.pause(name, { hard: body?.hard ?? false, triggeredBy: this.triggeredBy() }));
  }

  /**
   * Resume a schedule
   * Clears a manual or failure-triggered pause and resets the consecutive-failure count.
   * @security cookieAuth
   * @param name Schedule name
   * @returns {ScheduleInfo} The resumed schedule
   * @response 401 Unauthorized — authenticated caller required
   * @response 403 Forbidden — scheduler:manage required
   * @response 404 Schedule not found
   */
  @Post(':name/resume')
  @Access(SCHEDULER_MANAGE, REQUEST_SCOPE)
  public async resume(@Param() name: string) {
    return new Ok(await this.Scheduler.resume(name, { triggeredBy: this.triggeredBy() }));
  }

  /**
   * Live events of a schedule
   * Server-Sent Events stream of every run of the schedule; event ids are the global event ids. Without
   * `Last-Event-ID` only new events are sent; with it, the events of all runs of the schedule after that
   * id are replayed first. The stream stays open until the client disconnects.
   * @security cookieAuth
   * @param name Schedule name
   * @param lastEventId Global id of the last event the client received
   * @returns {SseResponse} Schedule event stream
   * @response 400 Malformed Last-Event-ID, or the tenant scope of the request cannot stream this schedule
   * @response 401 Unauthorized — authenticated caller required
   * @response 403 Forbidden — scheduler:read required
   * @response 404 Schedule not found
   */
  @Get(':name/events')
  @Access(SCHEDULER_READ, PLATFORM)
  public async events(@Param() name: string, @Res() res: ServerResponse, @Header('last-event-id', LAST_EVENT_ID_SCHEMA) lastEventId?: string) {
    // Subscribed before the response: the service may refuse the stream (an unknown schedule, inside a tenant scope), and
    // once the stream is open the refusal could only be a 200 that closes at once.
    const pending = new PendingSink();
    // the response may go out without this stream (a deadline answer, a reply an onAfter hook replaced)
    if (res.destroyed || res.writableEnded) pending.close();
    else res.once('close', () => pending.close());
    await streamScheduleEvents(pending, this.Scheduler, name, parseSseEventId(lastEventId));
    return new SseResponse((stream) => pending.attach(stream), { HeartbeatMs: this.HeartbeatMs });
  }
}
