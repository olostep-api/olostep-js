// Error handling, retries and the User-Agent, against a local stub of the API. No API key or credits needed.
import {createServer, Server} from 'node:http';
import {AddressInfo} from 'node:net';
import {readFileSync} from 'node:fs';

import Olostep from '../src/index.js';
import {SDK_VERSION} from '../src/config.js';
import {
  OlostepAPIConnectionError,
  OlostepServerAuthFailed,
  OlostepServerBlacklistedDomain,
  OlostepServerConflictError,
  OlostepServerCreditsExhausted,
  OlostepServerGoneError,
  OlostepServerInvalidEndpointCalled,
  OlostepServerRateLimitError,
  OlostepServerResourceNotFound,
  OlostepServerTemporaryIssue,
  OlostepServerUnprocessableEntity
} from '../src/errors.js';

const KEY = 'olostep_test_key_abcdefghijklmnop1234';

type Reply = {status: number; body: unknown; headers?: Record<string, string>};
let server: Server;
let baseUrl: string;
let replies: Reply[];
let requests: {path: string; userAgent?: string}[];

beforeAll(async () => {
  server = createServer((req, res) => {
    requests.push({path: req.url ?? '', userAgent: req.headers['user-agent']});
    req.resume();
    req.on('end', () => {
      const reply = replies.length > 1 ? replies.shift()! : replies[0];
      res.writeHead(reply.status, {'content-type': 'application/json', ...reply.headers});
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

const client = (options: Record<string, unknown> = {}) =>
  new Olostep({apiKey: KEY, apiBaseUrl: baseUrl, retry: {maxRetries: 3, initialDelayMs: 1}, ...options});

// API errors stay wrapped in OlostepAPIConnectionError with the specific error in details.cause, as in 1.2.2,
// so existing catch blocks keep working.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const causeOf = (error: unknown): any => (error as OlostepAPIConnectionError).details?.cause;

describe('error handling', () => {
  test('an invalid key is reported as an auth failure, without leaking the key', async () => {
    replies = [{status: 401, body: {invalid_api_key: true, message: 'Your API key is invalid.'}}];
    const error = await client().scrapes.create({url: 'https://example.com'}).catch((err) => err);

    expect(error).toBeInstanceOf(OlostepAPIConnectionError);
    expect(causeOf(error)).toBeInstanceOf(OlostepServerAuthFailed);
    expect(error.message).toMatch(/^Olostep API request failed \(POST \/scrapes\): The Olostep API rejected API key/);
    expect(error.message).not.toMatch(/blacklisted|Failed to reach/i);
    expect(error.message).toContain('1234');
    expect(error.message).not.toContain('olostep_test_key');
    expect(JSON.stringify(causeOf(error).details)).not.toContain('olostep_test_key');
  });

  test('an invalid key in the newer error format is also an auth failure', async () => {
    replies = [{status: 401, body: {object: 'error', code: 'invalid_api_key', status: 401}}];
    const error = await client().batches.info('batch_1').catch((err) => err);

    expect(causeOf(error)).toBeInstanceOf(OlostepServerAuthFailed);
  });

  test('any other 401 is still reported as a blacklisted domain', async () => {
    replies = [{status: 401, body: {message: 'This domain is not allowed.'}}];
    const error = await client().scrapes.create({url: 'https://blocked.example'}).catch((err) => err);

    expect(causeOf(error)).toBeInstanceOf(OlostepServerBlacklistedDomain);
  });

  test('an unknown route is reported as an invalid endpoint, not a missing resource', async () => {
    replies = [{status: 404, body: {object: 'error', code: 'not_found', status: 404, title: 'route not found', metadata: {}}}];
    const error = await client().scrapes.create({url: 'https://example.com'}).catch((err) => err);

    expect(causeOf(error)).toBeInstanceOf(OlostepServerInvalidEndpointCalled);
    expect(requests).toHaveLength(1);
  });

  test('a missing batch is still a missing resource', async () => {
    replies = [{status: 404, body: {object: 'error', code: 'not_found', status: 404, title: 'batch not found', metadata: {resource: 'batch', id: 'batch_1'}}}];
    const error = await client().batches.info('batch_1').catch((err) => err);

    expect(causeOf(error)).toBeInstanceOf(OlostepServerResourceNotFound);
  });

  test('a missing resource is not retried', async () => {
    replies = [{status: 404, body: {error_code: 'not_found'}}];
    const started = Date.now();
    const error = await client({retry: {maxRetries: 3, initialDelayMs: 1000}})
      .batches.info('batch_missing')
      .catch((err) => err);

    expect(error).toBeInstanceOf(OlostepAPIConnectionError);
    expect(causeOf(error)).toBeInstanceOf(OlostepServerResourceNotFound);
    expect(requests).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(900);
  });

  test('temporary server errors are retried, then reported with the real reason', async () => {
    replies = [{status: 503, body: {message: 'busy'}}];
    const error = await client().scrapes.create({url: 'https://example.com'}).catch((err) => err);

    expect(error).toBeInstanceOf(OlostepAPIConnectionError);
    expect(causeOf(error)).toBeInstanceOf(OlostepServerTemporaryIssue);
    expect(requests).toHaveLength(4);
  });

  test('sporadic unprocessable (400) and rate-limit (429) responses are retried', async () => {
    replies = [
      {status: 400, body: {message: 'sporadic validation error'}},
      {status: 429, body: {message: 'slow down'}},
      {status: 200, body: {id: 'scrape_1', result: {markdown_content: 'ok'}}}
    ];
    const result = await client().scrapes.create({url: 'https://example.com'});

    expect(result.id).toBe('scrape_1');
    expect(requests).toHaveLength(3);
  });

  test('exhausted credits are not retried', async () => {
    replies = [{status: 402, body: {usage_limit_reached: true, message: 'You have consumed all available credits.'}}];
    const error = await client().scrapes.create({url: 'https://example.com'}).catch((err) => err);

    expect(causeOf(error)).toBeInstanceOf(OlostepServerCreditsExhausted);
    expect(error.message).toContain('consumed all available credits');
    expect(requests).toHaveLength(1);
  });

  test('a server error followed by success returns the result', async () => {
    replies = [
      {status: 502, body: {}},
      {status: 200, body: {id: 'scrape_1', result: {markdown_content: 'ok'}}}
    ];
    const result = await client().scrapes.create({url: 'https://example.com'});

    expect(result.id).toBe('scrape_1');
    expect(requests).toHaveLength(2);
  });

  test('an unreachable API is still reported as a connection error', async () => {
    const error = await client({apiBaseUrl: 'http://127.0.0.1:9/v1', retry: {maxRetries: 1, initialDelayMs: 1}})
      .scrapes.create({url: 'https://example.com'})
      .catch((err) => err);

    expect(error).toBeInstanceOf(OlostepAPIConnectionError);
    expect(error.message).toMatch(/^Failed to reach Olostep API/);
  });

  test('402 with code credits_exhausted or usage_limit_reached maps to credits exhausted with ErrorResponse', async () => {
    for (const code of ['credits_exhausted', 'usage_limit_reached']) {
      requests = [];
      replies = [
        {
          status: 402,
          body: {
            object: 'error',
            id: 'err_402',
            code,
            type: 'billing_error',
            status: 402,
            title: 'Credits exhausted',
            detail: 'Upgrade your plan to continue.'
          }
        }
      ];
      const error = await client().scrapes.create({url: 'https://example.com'}).catch((err) => err);

      expect(causeOf(error)).toBeInstanceOf(OlostepServerCreditsExhausted);
      expect(causeOf(error).code).toBe(code);
      expect(causeOf(error).errorId).toBe('err_402');
      expect(causeOf(error).detail).toBe('Upgrade your plan to continue.');
      expect(error.details?.errorResponse?.code).toBe(code);
      expect(requests).toHaveLength(1);
    }
  });

  test('404 with code route_not_found maps to invalid endpoint', async () => {
    replies = [
      {
        status: 404,
        body: {
          object: 'error',
          id: 'err_404',
          code: 'route_not_found',
          type: 'invalid_request_error',
          status: 404,
          title: 'Not found'
        }
      }
    ];
    const error = await client().scrapes.create({url: 'https://example.com'}).catch((err) => err);

    expect(causeOf(error)).toBeInstanceOf(OlostepServerInvalidEndpointCalled);
    expect(causeOf(error).code).toBe('route_not_found');
    expect(requests).toHaveLength(1);
  });

  test('409 maps to OlostepServerConflictError and is not retried', async () => {
    replies = [
      {
        status: 409,
        body: {
          object: 'error',
          id: 'err_409',
          code: 'idempotency_conflict',
          type: 'conflict_error',
          status: 409,
          title: 'Idempotency conflict',
          detail: 'A request with this Idempotency-Key is still in flight.'
        }
      }
    ];
    const error = await client().scrapes.create({url: 'https://example.com'}).catch((err) => err);

    expect(causeOf(error)).toBeInstanceOf(OlostepServerConflictError);
    expect(causeOf(error).code).toBe('idempotency_conflict');
    expect(causeOf(error).statusCode).toBe(409);
    expect(error.details?.errorResponse?.id).toBe('err_409');
    expect(requests).toHaveLength(1);
  });

  test('410 maps to OlostepServerGoneError and is not retried', async () => {
    replies = [
      {
        status: 410,
        body: {
          object: 'error',
          id: 'err_410',
          code: 'resource_expired',
          type: 'invalid_request_error',
          status: 410,
          title: 'Resource expired',
          detail: 'This scrape result has expired.'
        }
      }
    ];
    const error = await client().scrapes.get('scrape_old').catch((err) => err);

    expect(causeOf(error)).toBeInstanceOf(OlostepServerGoneError);
    expect(causeOf(error).code).toBe('resource_expired');
    expect(causeOf(error).statusCode).toBe(410);
    expect(requests).toHaveLength(1);
  });

  test('422 maps to OlostepServerUnprocessableEntity with field errors and is not retried', async () => {
    replies = [
      {
        status: 422,
        body: {
          object: 'error',
          id: 'err_422',
          code: 'idempotency_key_reuse',
          type: 'validation_error',
          status: 422,
          title: 'Idempotency key reused',
          detail: 'The key was already used with a different request payload.',
          errors: [{field: 'url', message: 'must match original request'}]
        }
      }
    ];
    const error = await client().scrapes.create({url: 'https://example.com'}).catch((err) => err);

    expect(causeOf(error)).toBeInstanceOf(OlostepServerUnprocessableEntity);
    expect(causeOf(error).code).toBe('idempotency_key_reuse');
    expect(causeOf(error).errorResponse?.errors).toEqual([{field: 'url', message: 'must match original request'}]);
    expect(requests).toHaveLength(1);
  });

  test('429 maps to OlostepServerRateLimitError, honors retry_after, and retries', async () => {
    replies = [
      {
        status: 429,
        headers: {'retry-after': '0.01'},
        body: {
          object: 'error',
          id: 'err_429',
          code: 'rate_limit_exceeded',
          type: 'rate_limit_error',
          status: 429,
          title: 'Rate limit exceeded',
          detail: 'Too many requests.',
          retry_after: 0.01
        }
      }
    ];
    const error = await client({retry: {maxRetries: 1, initialDelayMs: 5}}).scrapes.create({url: 'https://example.com'}).catch((err) => err);

    expect(causeOf(error)).toBeInstanceOf(OlostepServerRateLimitError);
    expect(causeOf(error)).toBeInstanceOf(OlostepServerTemporaryIssue);
    expect(causeOf(error).code).toBe('rate_limit_exceeded');
    expect(causeOf(error).retryAfter).toBe(0.01);
    expect(requests).toHaveLength(2);
  });

  test('429 ignores invalid retry_after body and header values and falls back to backoff', async () => {
    for (const reply of [
      {status: 429, body: {object: 'error', code: 'rate_limit_exceeded', status: 429, retry_after: null}},
      {status: 429, body: {object: 'error', code: 'rate_limit_exceeded', status: 429, retry_after: -5}},
      {status: 429, headers: {'retry-after': '-5'}, body: {message: 'slow down'}},
      {status: 429, headers: {'retry-after': 'soon 12'}, body: {message: 'slow down'}}
    ]) {
      requests = [];
      replies = [reply];
      const error = await client({retry: {maxRetries: 1, initialDelayMs: 5}})
        .scrapes.create({url: 'https://example.com'})
        .catch((err) => err);

      expect(causeOf(error)).toBeInstanceOf(OlostepServerRateLimitError);
      expect(causeOf(error).retryAfter).toBeUndefined();
      expect(requests).toHaveLength(2);
    }
  });

  test('non-string detail does not break error mapping', async () => {
    replies = [{status: 400, body: {object: 'error', code: 'bad_request', status: 400, detail: {a: 1}}}];
    const error = await client({retry: {maxRetries: 0, initialDelayMs: 1}})
      .scrapes.create({url: 'https://example.com'})
      .catch((err) => err);

    expect(error).toBeInstanceOf(OlostepAPIConnectionError);
    expect(causeOf(error)).not.toBeInstanceOf(TypeError);
  });
});

describe('User-Agent', () => {
  test('carries the SDK version from its own package.json', async () => {
    const {version} = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    replies = [{status: 200, body: {id: 'scrape_1', result: {markdown_content: 'ok'}}}];
    await client().scrapes.create({url: 'https://example.com'});

    expect(SDK_VERSION).toBe(version);
    expect(requests[0].userAgent).toBe(`olostep-sdk/${version}`);
  });
});
