import {OlostepTransport} from '../http/transport.js';
import {MetadataUpdateInput, SearchCategory, SearchRequest, SearchScrapeOptions} from '../types.js';
import {OlostepResource} from './base.js';
import {SearchResult} from '../client_state/SearchResult.js';
import {normalizeToCamel} from '../casing.js';

const toArray = <T>(value?: T | T[]): T[] | undefined => {
  if (value === undefined) {
    return undefined;
  }
  return Array.isArray(value) ? value : [value];
};

const stripUndefined = <T extends Record<string, unknown>>(obj: T): Partial<T> => {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      (out as Record<string, unknown>)[k] = v;
    }
  }
  return out;
};

const toScrapeOptionsPayload = (options?: SearchScrapeOptions) => {
  if (!options) {
    return undefined;
  }
  const payload = stripUndefined({
    formats: toArray(options.formats),
    remove_css_selectors: options.removeCssSelectors,
    timeout: options.timeout
  });
  return Object.keys(payload).length > 0 ? payload : undefined;
};

const normalizeSearchInput = (input: string | SearchRequest): SearchRequest =>
  typeof input === 'string' ? {query: input} : input;

const searchText = (field: string, value?: string) => {
  if (value !== undefined && (typeof value !== 'string' || value.length === 0)) {
    throw new TypeError(`category.parameters.${field} must be a non-empty string`);
  }
  return value;
};

const searchInteger = (field: string, minimum: number, value?: number) => {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < minimum)) {
    throw new RangeError(`category.parameters.${field} must be a safe integer greater than or equal to ${minimum}`);
  }
  return value;
};

const validateCategoryParameters = (parameters: unknown) => {
  if (parameters !== undefined && (parameters === null || typeof parameters !== 'object' || Array.isArray(parameters))) {
    throw new TypeError('category.parameters must be an object');
  }
};

const toCategoryPayload = (category?: SearchCategory) => {
  if (category === undefined) {
    return undefined;
  }

  switch (category.type) {
    case 'any':
      return {type: category.type};
    case 'people': {
      const params = category.parameters;
      validateCategoryParameters(params);
      const parameters = params && stripUndefined({
        name: searchText('name', params.name),
        job_title: searchText('job_title', params.jobTitle),
        location: searchText('location', params.location),
        years_of_experience: searchInteger('years_of_experience', 0, params.yearsOfExperience),
        current_employer: searchText('current_employer', params.currentEmployer)
      });
      return stripUndefined({type: category.type, parameters});
    }
    case 'companies': {
      const params = category.parameters;
      validateCategoryParameters(params);
      const parameters = params && stripUndefined({
        name: searchText('name', params.name),
        location: searchText('location', params.location),
        size: searchInteger('size', 1, params.size),
        revenue_usd: searchInteger('revenue_usd', 0, params.revenueUsd)
      });
      return stripUndefined({type: category.type, parameters});
    }
    default:
      throw new TypeError('category.type must be any, people, or companies');
  }
};

const buildSearchPayload = (input: SearchRequest) =>
  stripUndefined({
    metadata: input.metadata,
    query: input.query,
    category: toCategoryPayload(input.category),
    limit: input.limit,
    include_domains: input.includeDomains,
    exclude_domains: input.excludeDomains,
    scrape_options: toScrapeOptionsPayload(input.scrapeOptions)
  });

export class SearchNamespace extends OlostepResource {
  constructor(transport: OlostepTransport) {
    super(transport);
  }

  async create(input: string | SearchRequest) {
    const normalized = normalizeToCamel(normalizeSearchInput(input));
    const payload = buildSearchPayload(normalized);
    const {data} = await this.transport.request<Record<string, unknown>>({
      method: 'POST',
      path: '/searches',
      body: payload
    });
    return new SearchResult(data);
  }

  async updateMetadata(id: string, metadata: MetadataUpdateInput) {
    const {data} = await this.transport.request<Record<string, unknown>>({
      method: 'POST',
      path: `/searches/${encodeURIComponent(id)}`,
      body: {metadata}
    });
    return new SearchResult(data);
  }

  async get(searchId: string) {
    const {data} = await this.transport.request<Record<string, unknown>>({
      method: 'GET',
      path: `/searches/${searchId}`
    });
    return new SearchResult(data);
  }

  // Shorthand callable
  public async call(input: string | SearchRequest) {
    return this.create(input);
  }
}
