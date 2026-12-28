type Raw = Record<string, unknown>;

export class WebhookResult {
  constructor(public readonly raw: Raw) {}

  get id() { return this.raw.id as string; }
  get object() { return this.raw.object as 'webhook'; }
  get url() { return this.raw.url as string; }
  get description() { return this.raw.description as string | null; }
  get enabledEvents() { return this.raw.enabled_events as string[]; }
  get enabled_events() { return this.enabledEvents; }
  get status() { return this.raw.status as 'enabled' | 'disabled'; }
  get metadata() { return this.raw.metadata as Record<string, string>; }
  get created() { return this.raw.created as number; }
  get updated() { return this.raw.updated as number; }
  get previousSecretExpires() { return this.raw.previous_secret_expires as number | null; }
  get previous_secret_expires() { return this.previousSecretExpires; }

  /** Only returned when creating a webhook or rotating its secret. */
  get secret() { return this.raw.secret as string | undefined; }
}

export class WebhookDeleteResult {
  constructor(public readonly raw: Raw) {}

  get id() { return this.raw.id as string; }
  get object() { return this.raw.object as 'webhook'; }
  get deleted() { return this.raw.deleted as true; }
}

export interface WebhookDeliveryAttempt {
  attempt: number;
  created: number;
  response_code: number | null;
  duration?: number;
  retrying_in: number | null;
  error: string | null;
}

export type WebhookDeliveryStatus = 'pending' | 'retrying' | 'delivered' | 'failed' | 'skipped';

export class WebhookDeliveryResult {
  constructor(public readonly raw: Raw) {}

  get id() { return this.raw.id as string; }
  get object() { return this.raw.object as 'webhook_delivery'; }
  get eventId() { return this.raw.event_id as string; }
  get event_id() { return this.eventId; }
  get eventType() { return this.raw.event_type as string; }
  get event_type() { return this.eventType; }
  get webhookId() { return this.raw.webhook_id as string | null; }
  get webhook_id() { return this.webhookId; }
  get resourceId() { return this.raw.resource_id as string; }
  get resource_id() { return this.resourceId; }
  get status() { return this.raw.status as WebhookDeliveryStatus; }
  get test() { return this.raw.test as boolean; }
  get retryOf() { return this.raw.retry_of as string | null; }
  get retry_of() { return this.retryOf; }
  get attemptCount() { return this.raw.attempt_count as number; }
  get attempt_count() { return this.attemptCount; }
  get nextRetry() { return this.raw.next_retry as number | null; }
  get next_retry() { return this.nextRetry; }
  get created() { return this.raw.created as number; }
  get completed() { return this.raw.completed as number | null; }

  // Only getDelivery returns the delivery details.
  get url() { return this.raw.url as string | null | undefined; }
  get payload() { return this.raw.payload as Raw | undefined; }
  get attempts() { return this.raw.attempts as WebhookDeliveryAttempt[] | undefined; }
}

class WebhookPage<T> {
  readonly items: T[];

  constructor(public readonly raw: Raw, Result: new (data: Raw) => T) {
    this.items = (raw.items as Raw[]).map(item => new Result(item));
  }

  get hasMore() { return this.raw.has_more as boolean; }
  get has_more() { return this.hasMore; }
  get cursor() { return this.raw.cursor as string | null; }

  [Symbol.iterator]() {
    return this.items[Symbol.iterator]();
  }
}

export class WebhookListResult extends WebhookPage<WebhookResult> {
  constructor(data: Raw) {
    super(data, WebhookResult);
  }
}

export class WebhookDeliveryListResult extends WebhookPage<WebhookDeliveryResult> {
  constructor(data: Raw) {
    super(data, WebhookDeliveryResult);
  }
}
