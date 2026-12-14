// Small HTTP helpers shared by the route handlers: typed errors and query-parameter parsing.

export class HttpError extends Error {
  readonly status: number;
  readonly detail: string | undefined;

  constructor(status: number, message: string, detail?: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.detail = detail;
  }

  toResponse(): Response {
    const body: { error: string; detail?: string } = { error: this.message };
    if (this.detail !== undefined) body.detail = this.detail;
    return json(body, this.status);
  }
}

export function badRequest(message: string, detail?: string): HttpError {
  return new HttpError(400, message, detail);
}

export function notFound(message = 'Not found'): HttpError {
  return new HttpError(404, message);
}

export function json(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extraHeaders },
  });
}

export interface IntOptions {
  min?: number;
  max?: number;
  /** when the value exceeds max: 'clamp' (default) or 'reject' */
  overflow?: 'clamp' | 'reject';
}

/** Parses an optional integer query param; absent/empty → undefined; garbage → 400. */
export function optionalInt(params: URLSearchParams, name: string, opts: IntOptions = {}): number | undefined {
  const raw = params.get(name);
  if (raw === null || raw.trim() === '') return undefined;
  if (!/^-?\d+$/.test(raw.trim())) throw badRequest(`Invalid "${name}" parameter`, `expected an integer, got "${raw}"`);
  let value = Number(raw);
  if (!Number.isSafeInteger(value)) throw badRequest(`Invalid "${name}" parameter`, 'integer out of range');
  if (opts.min !== undefined && value < opts.min) {
    throw badRequest(`Invalid "${name}" parameter`, `must be at least ${opts.min}`);
  }
  if (opts.max !== undefined && value > opts.max) {
    if (opts.overflow === 'reject') throw badRequest(`Invalid "${name}" parameter`, `must be at most ${opts.max}`);
    value = opts.max;
  }
  return value;
}

export function intWithDefault(params: URLSearchParams, name: string, fallback: number, opts: IntOptions = {}): number {
  return optionalInt(params, name, opts) ?? fallback;
}

/** Parses an enum-valued query param; absent/empty → fallback; other values → 400. */
export function enumParam<T extends string>(
  params: URLSearchParams,
  name: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const raw = params.get(name);
  if (raw === null || raw === '') return fallback;
  const match = allowed.find((v) => v === raw);
  if (match === undefined) {
    throw badRequest(`Invalid "${name}" parameter`, `expected one of ${allowed.join(', ')}, got "${raw}"`);
  }
  return match;
}

export function boolParam(params: URLSearchParams, name: string, fallback: boolean): boolean {
  const raw = params.get(name);
  if (raw === null || raw === '') return fallback;
  if (raw === '1' || raw === 'true') return true;
  if (raw === '0' || raw === 'false') return false;
  throw badRequest(`Invalid "${name}" parameter`, `expected 0 or 1, got "${raw}"`);
}
