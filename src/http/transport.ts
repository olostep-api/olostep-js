import fetch, {HeadersInit} from 'node-fetch';

import {RetryOptions} from '../config.js';
import {
  ErrorDetails,
  ErrorResponse,
  OlostepAPIConnectionError,
  OlostepServerAuthFailed,
  OlostepServerBlacklistedDomain,
  OlostepServerConflictError,
  OlostepServerCreditsExhausted,
  OlostepServerError,
  OlostepServerFeatureApprovalRequired,
  OlostepServerGoneError,
  OlostepServerInternalNetworkIssue,
  OlostepServerInvalidEndpointCalled,
  OlostepServerNetworkBusy,
  OlostepServerNoResultInResponse,
  OlostepServerOutOfResources,
  OlostepServerParserNotFound,
  OlostepServerRateLimitError,
  OlostepServerRequestUnprocessable,
  OlostepServerResourceNotFound,
  OlostepServerTemporaryIssue,
  OlostepServerUnknownIssue,
  OlostepServerUnprocessableEntity,
  parseErrorResponse
} from '../errors.js';

import {RequestMetadata, ResponseMetadata} from '../errors.js';

export type QueryValue = string | number | boolean | undefined | Array<string | number | boolean>;

export interface HttpRequest<TBody = unknown> {
  method: 'GET' | 'POST' | 'DELETE';
  path: string;
  query?: Record<string, QueryValue>;
  headers?: HeadersInit;
  body?: TBody;
}

export interface HttpResponse<TData = unknown> {
  status: number;
  headers: Record<string, string>;
  data: TData;
}

const ERROR_CODE_INVALID_API_KEY = 'invalid_api_key';
const ERROR_CODE_USAGE_LIMIT_REACHED = 'usage_limit_reached';
const ERROR_CODE_CREDITS_EXHAUSTED = 'credits_exhausted';
const ERROR_CODE_ROUTE_NOT_FOUND = 'route_not_found';
const ERROR_TITLE_ROUTE_NOT_FOUND = 'route not found';
const HEADER_RETRY_AFTER = 'retry-after';
const HEADER_AMZN_ERROR_TYPE = 'x-amzn-errortype';
const AMZN_INCOMPLETE_SIGNATURE = 'IncompleteSignatureException';
const MAX_RETRY_AFTER_MS = 60_000;
const HTTP_DATE_PATTERN = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),/i;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Same policy as the Python SDK: transient server problems are retried, including the API's sporadic
// "unprocessable" responses; auth, credits, blacklisted domains, 409/410/422, and missing resources fail at once.
const isRetryable = (error: unknown) =>
  (error instanceof OlostepServerRequestUnprocessable && !(error instanceof OlostepServerParserNotFound)) ||
  error instanceof OlostepServerTemporaryIssue ||
  error instanceof OlostepServerNoResultInResponse ||
  error instanceof OlostepServerNetworkBusy ||
  error instanceof OlostepServerInternalNetworkIssue;

const buildQueryString = (query?: HttpRequest['query']) => {
  if (!query) {
    return '';
  }
  const params = new URLSearchParams();
  Object.entries(query).forEach(([key, value]) => {
    if (value === undefined || value === null) {
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((entry) => {
        if (entry !== undefined && entry !== null) {
          params.append(key, String(entry));
        }
      });
    } else {
      params.append(key, String(value));
    }
  });
  const serialized = params.toString();
  return serialized.length ? `?${serialized}` : '';
};

const toRequestMetadata = (request: HttpRequest, url: string): RequestMetadata => ({
  method: request.method,
  url,
  body: request.body,
  query: request.query
});

const toResponseMetadata = (
  status: number,
  headers: Record<string, string>,
  body: unknown
): ResponseMetadata => ({
  status,
  headers,
  body
});

const parseJson = (text: string) => {
  if (!text) {
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const extractMessage = (body: unknown): string | undefined => {
  if (typeof body === 'string') {
    return body;
  }
  if (body && typeof body === 'object') {
    const record = body as Record<string, unknown>;
    if (record.error && typeof record.error === 'object' && record.error !== null) {
      const err = record.error as Record<string, unknown>;
      if (typeof err.message === 'string') {
        return err.message;
      }
    }
    if (typeof record.message === 'string') {
      return record.message;
    }
    if (typeof record.detail === 'string') {
      return record.detail;
    }
    if (typeof record.title === 'string') {
      return record.title;
    }
  }
  return undefined;
};

const parseRetryAfterSeconds = (
  errorResponse: ErrorResponse | undefined,
  headers: Record<string, string>
): number | undefined => {
  if (typeof errorResponse?.retry_after === 'number' && Number.isFinite(errorResponse.retry_after) && errorResponse.retry_after >= 0) {
    return errorResponse.retry_after;
  }
  const headerValue = headers[HEADER_RETRY_AFTER];
  if (!headerValue) {
    return undefined;
  }
  const trimmed = headerValue.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric >= 0) {
      return numeric;
    }
  }
  if (HTTP_DATE_PATTERN.test(trimmed)) {
    const parsedDate = Date.parse(trimmed);
    if (Number.isFinite(parsedDate)) {
      return Math.max((parsedDate - Date.now()) / 1000, 0);
    }
  }
  return undefined;
};

const bodyContains = (text: string | undefined, needle: string) => {
  if (!text) {
    return false;
  }
  return text.toLowerCase().includes(needle.toLowerCase());
};

// Accept any polyfillable object with .forEach
const normalizeHeaders = (headers: {forEach(cb: (value: string, key: string) => void): void}): Record<string, string> => {
  const result: Record<string, string> = {};
  headers.forEach((value, key) => {
    result[key.toLowerCase()] = value;
  });
  return result;
};

interface ErrorContext {
  status: number;
  body: unknown;
  rawBody: string | undefined;
  headers: Record<string, string>;
  request: RequestMetadata;
  apiKey: string;
}

const handleErrorResponse = (context: ErrorContext): never => {
  const {status, body, rawBody, headers, request, apiKey} = context;
  const response = toResponseMetadata(status, headers, body ?? rawBody);
  const errorResponse = parseErrorResponse(body);
  const details: ErrorDetails & {request: RequestMetadata; response: ResponseMetadata} = errorResponse
    ? {request, response, errorResponse}
    : {request, response};
  const message = extractMessage(body) || rawBody || undefined;
  const bodyRecord = body && typeof body === 'object' ? (body as Record<string, unknown>) : undefined;

  const isNotEnoughResources =
    bodyRecord?.malformed_request === false &&
    typeof bodyRecord?.message === 'string' &&
    (bodyRecord?.message as string).toLowerCase() === 'not enough resources available for the batch execution.';

  switch (status) {
    case 400:
    case 500: {
      if (message && message.toLowerCase().includes('no parser with this name')) {
        throw new OlostepServerParserNotFound(details);
      }
      throw new OlostepServerRequestUnprocessable(details);
    }
    case 401: {
      // Older endpoints send {invalid_api_key: true}; newer ones send {code: "invalid_api_key"}.
      const isInvalidKey =
        bodyRecord?.invalid_api_key === true || bodyRecord?.code === ERROR_CODE_INVALID_API_KEY;
      if (isInvalidKey) {
        throw new OlostepServerAuthFailed(apiKey, details);
      }
      throw new OlostepServerBlacklistedDomain(details);
    }
    case 402: {
      const usageLimitReached =
        bodyRecord?.usage_limit_reached === true ||
        bodyRecord?.code === ERROR_CODE_USAGE_LIMIT_REACHED ||
        bodyRecord?.code === ERROR_CODE_CREDITS_EXHAUSTED;
      if (usageLimitReached) {
        throw new OlostepServerCreditsExhausted(message, details);
      }
      throw new OlostepServerAuthFailed(apiKey, details);
    }
    case 403: {
      const errType = headers[HEADER_AMZN_ERROR_TYPE];
      if (errType === AMZN_INCOMPLETE_SIGNATURE && bodyContains(rawBody, 'Invalid key=value pair')) {
        throw new OlostepServerInvalidEndpointCalled(request, response);
      }
      throw new OlostepServerFeatureApprovalRequired(details);
    }
    case 404:
      // Unknown method/path. The API used to answer with an AWS 403 (handled above);
      // it now sends a 404 titled "route not found" or coded "route_not_found".
      if (
        bodyRecord?.code === ERROR_CODE_ROUTE_NOT_FOUND ||
        bodyRecord?.title === ERROR_TITLE_ROUTE_NOT_FOUND
      ) {
        throw new OlostepServerInvalidEndpointCalled(request, response);
      }
      if (isNotEnoughResources) {
        throw new OlostepServerOutOfResources(details);
      }
      throw new OlostepServerResourceNotFound(response);
    case 409:
      throw new OlostepServerConflictError(message, details);
    case 410:
      throw new OlostepServerGoneError(message, details);
    case 422:
      throw new OlostepServerUnprocessableEntity(message, details);
    case 429: {
      const retryAfterSeconds = parseRetryAfterSeconds(errorResponse, headers);
      throw new OlostepServerRateLimitError(message, details, retryAfterSeconds);
    }
    case 501: {
      const isCapacityReached = bodyRecord?.max_capacity_reached === true || bodyContains(rawBody, '"max_capacity_reached":true');
      if (isCapacityReached) {
        throw new OlostepServerNetworkBusy(details);
      }
      throw new OlostepServerTemporaryIssue(details);
    }
    case 502:
      throw new OlostepServerRequestUnprocessable(details);
    case 503:
      if (isNotEnoughResources) {
        throw new OlostepServerRequestUnprocessable(details);
      }
      throw new OlostepServerTemporaryIssue(details);
    case 504:
      if (bodyContains(rawBody, 'Network error communicating with endpoint')) {
        throw new OlostepServerInternalNetworkIssue(details);
      }
      throw new OlostepServerNoResultInResponse(details);
    default:
      throw new OlostepServerUnknownIssue(status, response);
  }
};

export class OlostepTransport {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
    private readonly timeoutMs: number,
    private readonly retry: RetryOptions,
    private readonly userAgent: string
  ) {}

  async request<TData>(input: HttpRequest): Promise<HttpResponse<TData>> {
    const url = `${this.baseUrl}${input.path}${buildQueryString(input.query)}`;

    for (let attempt = 0; ; attempt += 1) {
      const isLastAttempt = attempt >= this.retry.maxRetries;
      let status: number;
      let headers: Record<string, string>;
      let responseText: string;

      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
        try {
          const response = await fetch(url, {
            method: input.method,
            headers: {
              Authorization: `Bearer ${this.apiKey}`,
              'Content-Type': 'application/json',
              'User-Agent': this.userAgent,
              ...input.headers
            },
            body: input.body ? JSON.stringify(input.body) : undefined,
            signal: controller.signal
          });
          status = response.status;
          headers = normalizeHeaders(response.headers);
          responseText = await response.text();
        } finally {
          clearTimeout(timeout);
        }
      } catch (err) {
        // The request never got an answer (network failure or timeout): worth retrying.
        const error = err as Error;
        if (!isLastAttempt) {
          await this.backoff(attempt);
          continue;
        }
        if (error.name === 'AbortError') {
          throw new OlostepAPIConnectionError(`Request timed out calling ${input.method} ${input.path}`, {cause: error});
        }
        const causeDetail = error?.message ? `: ${error.message}` : '';
        throw new OlostepAPIConnectionError(
          `Failed to reach Olostep API (${input.method} ${input.path})${causeDetail}`,
          {cause: error}
        );
      }

      const parsedBody = parseJson(responseText);
      if (status >= 200 && status < 300) {
        return {status, headers, data: (parsedBody ?? ({} as TData)) as TData};
      }

      let apiError: unknown;
      try {
        handleErrorResponse({
          status,
          body: parsedBody ?? responseText,
          rawBody: responseText,
          headers,
          request: toRequestMetadata(input, url),
          apiKey: this.apiKey
        });
      } catch (err) {
        apiError = err;
      }
      if (isRetryable(apiError) && !isLastAttempt) {
        if (apiError instanceof OlostepServerRateLimitError && apiError.retryAfter !== undefined) {
          const delayMs = Math.min(Math.max(Math.round(apiError.retryAfter * 1000), 0), MAX_RETRY_AFTER_MS);
          await sleep(delayMs);
        } else {
          await this.backoff(attempt);
        }
        continue;
      }
      // Kept wrapped in OlostepAPIConnectionError (with the specific error in details.cause) so existing
      // catch blocks keep working; the message now says the API answered instead of "Failed to reach".
      const reason = apiError instanceof Error ? apiError.message : String(apiError);
      const errorResponse = apiError instanceof OlostepServerError ? apiError.errorResponse : undefined;
      throw new OlostepAPIConnectionError(`Olostep API request failed (${input.method} ${input.path}): ${reason}`, {
        cause: apiError,
        ...(errorResponse ? {errorResponse} : {})
      });
    }
  }

  private backoff(attempt: number) {
    return sleep(this.retry.initialDelayMs * Math.pow(2, attempt));
  }
}

