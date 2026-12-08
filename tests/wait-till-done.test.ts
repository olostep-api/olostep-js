// client.batches.waitTillDone(id) and client.crawls.waitTillDone(id), against a local stub of the API.
// No API key or credits needed. These used to throw "waitTillDone not implemented yet.";
// they now reuse the polling of the Batch/Crawl job objects, with a time limit.
import {createServer, Server} from 'node:http';
import {AddressInfo} from 'node:net';

import Olostep from '../src/index.js';

const KEY = 'olostep_test_key_abcdefghijklmnop1234';

type Reply = {status: number; body: unknown};
let server: Server;
let baseUrl: string;
let replies: Reply[];
let requests: {path: string}[];

beforeAll(async () => {
  server = createServer((req, res) => {
    requests.push({path: req.url ?? ''});
    req.resume();
    req.on('end', () => {
      const reply = replies.length > 1 ? replies.shift()! : replies[0];
      res.writeHead(reply.status, {'content-type': 'application/json'});
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(() => {
  replies = [];
  requests = [];
});

const client = () => new Olostep({apiKey: KEY, apiBaseUrl: baseUrl});

// Poll fast so the tests finish quickly.
const fast = {checkEveryNSecs: 0.01, timeoutSeconds: 2};

describe('batches.waitTillDone(batchId)', () => {
  test('polls the batch info until the batch is completed', async () => {
    replies = [
      {status: 200, body: {id: 'batch_1', status: 'in_progress', total_urls: 2, completed_urls: 0}},
      {status: 200, body: {id: 'batch_1', status: 'in_progress', total_urls: 2, completed_urls: 1}},
      {status: 200, body: {id: 'batch_1', status: 'completed', total_urls: 2, completed_urls: 2}}
    ];

    await client().batches.waitTillDone('batch_1', fast);

    expect(requests.length).toBe(3);
    expect(requests.every((r) => r.path.endsWith('/batches/batch_1'))).toBe(true);
  });

  test('returns when the batch failed instead of polling forever', async () => {
    replies = [{status: 200, body: {id: 'batch_1', status: 'failed', total_urls: 2, completed_urls: 0}}];

    await expect(client().batches.waitTillDone('batch_1', fast)).resolves.toBeUndefined();
  });

  test('throws after the configured timeout while the batch stays in progress', async () => {
    replies = [{status: 200, body: {id: 'batch_1', status: 'in_progress', total_urls: 2, completed_urls: 0}}];

    await expect(
      client().batches.waitTillDone('batch_1', {checkEveryNSecs: 0.01, timeoutSeconds: 0.05})
    ).rejects.toThrow(/timed out/);
  });

  test('accepts snake_case options', async () => {
    replies = [{status: 200, body: {id: 'batch_1', status: 'completed', total_urls: 1, completed_urls: 1}}];

    await client().batches.waitTillDone('batch_1', {check_every_n_secs: 0.01, timeout_seconds: 2});

    expect(requests.length).toBe(1);
  });
});

describe('crawls.waitTillDone(crawlId)', () => {
  test('polls the crawl info until the crawl is completed', async () => {
    replies = [
      {status: 200, body: {id: 'crawl_1', status: 'in_progress', pages_count: 1}},
      {status: 200, body: {id: 'crawl_1', status: 'completed', pages_count: 5}}
    ];

    await client().crawls.waitTillDone('crawl_1', fast);

    expect(requests.length).toBe(2);
    expect(requests.every((r) => r.path.endsWith('/crawls/crawl_1'))).toBe(true);
  });

  test('throws after the configured timeout while the crawl stays in progress', async () => {
    replies = [{status: 200, body: {id: 'crawl_1', status: 'in_progress', pages_count: 0}}];

    await expect(
      client().crawls.waitTillDone('crawl_1', {checkEveryNSecs: 0.01, timeoutSeconds: 0.05})
    ).rejects.toThrow(/timed out/);
  });
});
