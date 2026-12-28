import {randomUUID} from 'node:crypto';
import {OlostepResource} from './base.js';
import {normalizeToCamel, type FlexibleInput} from '../casing.js';
import type {MetadataInput, MetadataUpdateInput} from '../types.js';
import {
  WebhookResult,
  WebhookListResult,
  WebhookDeleteResult,
  WebhookDeliveryResult,
  WebhookDeliveryListResult,
  type WebhookDeliveryStatus
} from '../client_state/WebhookResult.js';

export type WebhookMutationOptions = FlexibleInput<{idempotencyKey?: string}>;

interface WebhookFields extends WebhookMutationOptions {
  status?: 'enabled' | 'disabled';
  description?: string | null;
}

export type WebhookCreateOptions = WebhookFields & {
  url: string;
  metadata?: MetadataInput;
} & ({enabledEvents: string[]} | {enabled_events: string[]});

export type WebhookUpdateOptions = WebhookFields & FlexibleInput<{
  url?: string;
  enabledEvents?: string[];
  metadata?: MetadataUpdateInput;
}>;

export type WebhookRotateSecretOptions = WebhookMutationOptions & FlexibleInput<{
  /** Seconds to keep the previous secret valid (0–86400). */
  expirePreviousAfter?: number;
}>;

export type WebhookTestOptions = WebhookMutationOptions & ({eventType: string} | {event_type: string});

export interface WebhookListOptions {
  limit?: number;
  cursor?: string;
}

export type WebhookDeliveryListOptions = WebhookListOptions & FlexibleInput<{
  webhookId?: string;
  eventType?: string;
  eventId?: string;
  resourceId?: string;
  status?: WebhookDeliveryStatus;
  createdGte?: number;
  createdLte?: number;
  'created[gte]'?: number;
  'created[lte]'?: number;
}>;

function defined<T>(fields: Record<string, T | undefined>): Record<string, T> {
  const result: Record<string, T> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) result[key] = value;
  }
  return result;
}

const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';

function headers(options?: WebhookMutationOptions) {
  const key = options?.idempotencyKey ?? options?.idempotency_key ?? randomUUID();
  return {[IDEMPOTENCY_KEY_HEADER]: key};
}

function encodeSegment(id: string): string {
  return encodeURIComponent(id);
}

function webhookBody(options: WebhookUpdateOptions) {
  return defined<unknown>({
    url: options.url,
    enabled_events: options.enabledEvents ?? options.enabled_events,
    status: options.status,
    description: options.description,
    metadata: options.metadata
  });
}

export class WebhookNamespace extends OlostepResource {
  async create(options: WebhookCreateOptions) {
    const {data} = await this.transport.request<Record<string, unknown>>({
      method: 'POST',
      path: '/webhooks',
      headers: headers(options),
      body: webhookBody(options)
    });
    return new WebhookResult(data);
  }

  async list(options: WebhookListOptions = {}) {
    const {data} = await this.transport.request<Record<string, unknown>>({
      method: 'GET',
      path: '/webhooks',
      query: defined<string | number>({limit: options.limit, cursor: options.cursor})
    });
    return new WebhookListResult(data);
  }

  async get(webhookId: string) {
    const {data} = await this.transport.request<Record<string, unknown>>({
      method: 'GET',
      path: `/webhooks/${encodeSegment(webhookId)}`
    });
    return new WebhookResult(data);
  }

  async update(webhookId: string, options: WebhookUpdateOptions) {
    const {data} = await this.transport.request<Record<string, unknown>>({
      method: 'POST',
      path: `/webhooks/${encodeSegment(webhookId)}`,
      headers: headers(options),
      body: webhookBody(options)
    });
    return new WebhookResult(data);
  }

  async delete(webhookId: string, options?: WebhookMutationOptions) {
    const {data} = await this.transport.request<Record<string, unknown>>({
      method: 'DELETE',
      path: `/webhooks/${encodeSegment(webhookId)}`,
      headers: headers(options)
    });
    return new WebhookDeleteResult(data);
  }

  async rotateSecret(webhookId: string, options: WebhookRotateSecretOptions = {}) {
    const {data} = await this.transport.request<Record<string, unknown>>({
      method: 'POST',
      path: `/webhooks/${encodeSegment(webhookId)}/rotate-secret`,
      headers: headers(options),
      body: defined({expire_previous_after: options.expirePreviousAfter ?? options.expire_previous_after})
    });
    return new WebhookResult(data);
  }

  async expirePreviousSecret(webhookId: string, options?: WebhookMutationOptions) {
    const {data} = await this.transport.request<Record<string, unknown>>({
      method: 'POST',
      path: `/webhooks/${encodeSegment(webhookId)}/expire-previous-secret`,
      headers: headers(options)
    });
    return new WebhookResult(data);
  }

  async test(webhookId: string, options: WebhookTestOptions) {
    const {data} = await this.transport.request<Record<string, unknown>>({
      method: 'POST',
      path: `/webhooks/${encodeSegment(webhookId)}/test`,
      headers: headers(options),
      body: {event_type: 'eventType' in options ? options.eventType : options.event_type}
    });
    return new WebhookDeliveryResult(data);
  }

  async listDeliveries(options: WebhookDeliveryListOptions = {}) {
    const filters = normalizeToCamel(options);
    const {data} = await this.transport.request<Record<string, unknown>>({
      method: 'GET',
      path: '/webhooks/deliveries',
      query: defined<string | number>({
        limit: filters.limit,
        cursor: filters.cursor,
        webhook_id: filters.webhookId,
        event_type: filters.eventType,
        event_id: filters.eventId,
        resource_id: filters.resourceId,
        status: filters.status,
        'created[gte]': filters.createdGte ?? filters['created[gte]'],
        'created[lte]': filters.createdLte ?? filters['created[lte]']
      })
    });
    return new WebhookDeliveryListResult(data);
  }

  async getDelivery(deliveryId: string) {
    const {data} = await this.transport.request<Record<string, unknown>>({
      method: 'GET',
      path: `/webhooks/deliveries/${encodeSegment(deliveryId)}`
    });
    return new WebhookDeliveryResult(data);
  }

  async retryDelivery(deliveryId: string, options?: WebhookMutationOptions) {
    const {data} = await this.transport.request<Record<string, unknown>>({
      method: 'POST',
      path: `/webhooks/deliveries/${encodeSegment(deliveryId)}/retry`,
      headers: headers(options)
    });
    return new WebhookDeliveryResult(data);
  }
}
