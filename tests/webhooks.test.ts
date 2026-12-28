import assert from 'node:assert/strict';
import {
  Olostep, WebhookNamespace, WebhookResult, WebhookDeleteResult, WebhookListResult,
  WebhookDeliveryResult, WebhookDeliveryListResult
} from '../src/index.js';
import type {HttpRequest} from '../src/http/transport.js';

const metadata = {team_id: 'team_1'};
const url = 'https://example.com/events';
const webhook = {
  id: 'webhook_1', object: 'webhook', url, enabled_events: ['batch.completed'],
  status: 'enabled', description: null, metadata, created: 1, updated: 2, previous_secret_expires: null
};
const delivery = {
  id: 'delivery_1', object: 'webhook_delivery', webhook_id: webhook.id, event_id: 'event_1',
  event_type: 'batch.completed', resource_id: 'batch_1', status: 'pending', test: true,
  retry_of: null, attempt_count: 0, next_retry: null, created: 3, completed: null
};

function offlineClient(...responses: unknown[]) {
  const client = new Olostep({apiKey: 'offline'});
  const calls: HttpRequest[] = [];
  Object.assign(client['transport'], {
    async request(request: HttpRequest) {
      calls.push(request);
      return {data: responses.shift()};
    }
  });
  return {client, calls};
}

test('webhook CRUD preserves metadata keys, nulls and pagination', async () => {
  const created = {...webhook, secret: 'example'};
  const list = {object: 'list', items: [webhook], cursor: 'next', has_more: true};
  const removed = {id: webhook.id, object: 'webhook', deleted: true};
  const {client, calls} = offlineClient(created, list, webhook, webhook, removed);
  const api = client.webhooks;
  assert.ok(api instanceof WebhookNamespace);
  const result = await api.create({
    url, enabledEvents: webhook.enabled_events, metadata, idempotencyKey: 'create'
  });
  assert.ok(result instanceof WebhookResult);
  assert.equal(result.raw, created);
  assert.equal(result.secret, created.secret);
  assert.deepEqual(result.enabledEvents, webhook.enabled_events);
  assert.equal(result.metadata, metadata);
  const page = await api.list({limit: 5, cursor: 'start'});
  assert.ok(page instanceof WebhookListResult);
  assert.ok(page.items[0] instanceof WebhookResult);
  assert.equal(page.hasMore, true);
  assert.equal(page.cursor, 'next');
  assert.equal(page.raw, list);
  assert.equal((await api.get(webhook.id)).secret, undefined);
  await api.update(webhook.id, {
    description: null, enabled_events: ['*'], status: 'disabled', idempotency_key: 'update'
  });
  const deleted = await api.delete(webhook.id, {idempotencyKey: 'delete'});
  assert.ok(deleted instanceof WebhookDeleteResult);
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.raw, removed);
  assert.deepEqual(calls, [
    {method: 'POST', path: '/webhooks', headers: {'Idempotency-Key': 'create'},
      body: {url, enabled_events: webhook.enabled_events, metadata}},
    {method: 'GET', path: '/webhooks', query: {limit: 5, cursor: 'start'}},
    {method: 'GET', path: '/webhooks/webhook_1'},
    {method: 'POST', path: '/webhooks/webhook_1', headers: {'Idempotency-Key': 'update'},
      body: {description: null, enabled_events: ['*'], status: 'disabled'}},
    {method: 'DELETE', path: '/webhooks/webhook_1', headers: {'Idempotency-Key': 'delete'}}
  ]);
});

test('secret rotation preserves zero and allows the server default', async () => {
  const {client, calls} = offlineClient(
    {...webhook, secret: 'rotated', previous_secret_expires: 4}, webhook, webhook
  );
  const rotated = await client.webhooks.rotateSecret(webhook.id, {
    expire_previous_after: 0, idempotencyKey: 'rotate'
  });
  assert.equal(rotated.secret, 'rotated');
  assert.equal(rotated.previousSecretExpires, 4);
  assert.equal(rotated.previous_secret_expires, 4);
  await client.webhooks.rotateSecret(webhook.id);
  const expired = await client.webhooks.expirePreviousSecret(webhook.id, {idempotencyKey: 'expire'});
  assert.equal(expired.previousSecretExpires, null);
  assert.deepEqual(calls[0], {method: 'POST', path: '/webhooks/webhook_1/rotate-secret',
    headers: {'Idempotency-Key': 'rotate'}, body: {expire_previous_after: 0}});
  assert.deepEqual(calls[1].body, {});
  assert.equal(typeof (calls[1].headers as Record<string, string>)['Idempotency-Key'], 'string');
  assert.ok((calls[1].headers as Record<string, string>)['Idempotency-Key'].length > 0);
  assert.deepEqual(calls[2], {method: 'POST', path: '/webhooks/webhook_1/expire-previous-secret',
    headers: {'Idempotency-Key': 'expire'}});
});

test('path parameters are URL-encoded and metadata supports null, undefined, and empty-string clearing', async () => {
  const maybeString: string | undefined = undefined;
  const {client, calls} = offlineClient(
    webhook,
    {id: 'scrape_0', metadata: {}},
    {id: 'scrape_1', metadata: {}},
    {id: 'batch_1', metadata: {}}
  );
  await client.webhooks.get('a/b?c=1');
  await client.scrapes.create({url, metadata: {a: maybeString, b: null}});
  await client.scrapes.updateMetadata('s/1', {key: null});
  await client.batches.updateMetadata('b/1', '');
  assert.equal(calls[0].path, '/webhooks/a%2Fb%3Fc%3D1');
  assert.deepEqual((calls[1].body as Record<string, unknown>).metadata, {a: undefined, b: null});
  assert.deepEqual(calls[2], {method: 'POST', path: '/scrapes/s%2F1', body: {metadata: {key: null}}});
  assert.deepEqual(calls[3], {method: 'POST', path: '/batches/b%2F1', body: {metadata: ''}});
});

test('delivery filters, summaries, details and retry', async () => {
  const details = {...delivery, url, payload: {user_id: 'abc'}, attempts: []};
  const {client, calls} = offlineClient(delivery,
    {items: [delivery], cursor: null, has_more: false}, details, {...delivery, retry_of: delivery.id});
  const api = client.webhooks;
  const sent = await api.test(webhook.id, {event_type: delivery.event_type, idempotencyKey: 'test'});
  assert.ok(sent instanceof WebhookDeliveryResult);
  assert.equal(sent.test, true);
  assert.equal(sent.attemptCount, 0);
  assert.equal(sent.payload, undefined);
  const page = await api.listDeliveries({
    webhookId: webhook.id, event_type: delivery.event_type, eventId: delivery.event_id,
    resource_id: delivery.resource_id, status: 'pending', createdGte: 0, created_lte: 10, limit: 3
  });
  assert.ok(page instanceof WebhookDeliveryListResult);
  assert.ok(page.items[0] instanceof WebhookDeliveryResult);
  assert.equal(page.hasMore, false);
  assert.equal(page.cursor, null);
  const full = await api.getDelivery(delivery.id);
  assert.equal(full.raw, details);
  assert.equal(full.payload, details.payload);
  assert.equal(full.attempts, details.attempts);
  assert.equal(full.eventId, delivery.event_id);
  assert.equal(full.event_id, delivery.event_id);
  assert.equal(full.event_type, delivery.event_type);
  assert.equal(full.webhook_id, delivery.webhook_id);
  assert.equal(full.resource_id, delivery.resource_id);
  assert.equal(full.retry_of, delivery.retry_of);
  assert.equal(full.attempt_count, delivery.attempt_count);
  assert.equal(full.next_retry, delivery.next_retry);
  const retried = await api.retryDelivery(delivery.id, {idempotencyKey: 'retry'});
  assert.equal(retried.retryOf, delivery.id);
  assert.equal(retried.retry_of, delivery.id);
  assert.deepEqual(calls, [
    {method: 'POST', path: '/webhooks/webhook_1/test', headers: {'Idempotency-Key': 'test'},
      body: {event_type: delivery.event_type}},
    {method: 'GET', path: '/webhooks/deliveries', query: {
      webhook_id: webhook.id, event_type: delivery.event_type, event_id: delivery.event_id,
      resource_id: delivery.resource_id, status: 'pending', 'created[gte]': 0, 'created[lte]': 10, limit: 3
    }},
    {method: 'GET', path: '/webhooks/deliveries/delivery_1'},
    {method: 'POST', path: '/webhooks/deliveries/delivery_1/retry', headers: {'Idempotency-Key': 'retry'}}
  ]);
});

test('all six resources send create metadata and return the updated resource', async () => {
  const resources = ['scrapes', 'batches', 'crawls', 'maps', 'answers', 'searches'] as const;
  const response = {id: 'item_1', metadata};
  const {client, calls} = offlineClient(...Array(12).fill(response));
  const created = [
    await client.scrapes.create({url, metadata}),
    await client.batches.create([url], {metadata}),
    await client.crawls.create({url, metadata}),
    await client.maps.create({url, metadata}),
    await client.answers.create({task: 'Find links', metadata}),
    await client.searches.create({query: 'links', metadata})
  ];
  for (const [i, name] of resources.entries()) {
    assert.equal(calls[i].method, 'POST');
    assert.equal(calls[i].path, `/${name}`);
    assert.deepEqual((calls[i].body as Record<string, unknown>).metadata, metadata);
    const updated = await client[name].updateMetadata(response.id, metadata);
    assert.equal(updated.constructor, created[i].constructor);
    assert.deepEqual(updated.metadata, metadata);
    assert.deepEqual(calls[resources.length + i], {
      method: 'POST', path: `/${name}/item_1`, body: {metadata}
    });
  }
});

test('search supports category alongside metadata', async () => {
  const {client, calls} = offlineClient({
    id: 'search_1',
    created: 1,
    query: '',
    metadata,
    result: {people: [{name: 'Ada'}], parameters: {name: 'Ada'}}
  });
  const result = await client.searches.create({
    category: {type: 'people', parameters: {name: 'Ada', jobTitle: 'Engineer'}},
    metadata
  });
  assert.deepEqual(result.people, [{name: 'Ada'}]);
  assert.deepEqual(result.parameters, {name: 'Ada'});
  assert.deepEqual(calls[0], {
    method: 'POST',
    path: '/searches',
    body: {
      metadata,
      category: {type: 'people', parameters: {name: 'Ada', job_title: 'Engineer'}}
    }
  });
});
