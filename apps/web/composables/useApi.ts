import type { AsyncData, UseFetchOptions } from '#app';

export interface ApiError {
  statusCode: number;
  code?: string;
  message?: string;
  /** Strings for auth/setup errors; clinical errors send objects here (cast where used). */
  problems?: string[];
  missing?: string[];
  /** Any other fields the API sent with the error (candidates, matches, sections…). */
  [extra: string]: unknown;
}

/** Routes that work without a session (sign-in, self sign-up, platform operations). */
export const PUBLIC_PREFIXES = ['/auth/', '/signup', '/platform/'];
export const isPublicPath = (path: string) => PUBLIC_PREFIXES.some((p) => path === p.replace(/\/$/, '') || path.startsWith(p));

const CSRF_HEADER = { 'x-requested-with': 'UCMS' };

/** Shared fetch options: cookie session + CSRF header + normalised error shape. */
function baseOptions() {
  const config = useRuntimeConfig();
  return {
    baseURL: config.public.apiBase as string,
    credentials: 'include' as const,
    headers: CSRF_HEADER,
    onResponseError({ response }: { response: { status: number; _data: unknown } }) {
      const body = (response._data ?? {}) as Partial<ApiError>;
      response._data = { ...body, statusCode: response.status } satisfies ApiError;
      if (response.status === 401) useAuth().onUnauthenticated();
    },
  };
}

type ApiFetchOptions<T> = Omit<UseFetchOptions<T>, 'headers'> & { headers?: Record<string, string> };

/**
 * Reactive fetch for page data (useFetch). Typed as AsyncData<T> explicitly: Nuxt's own
 * generic inference turns `data` into PickFrom<…> when options are spread through a wrapper.
 */
export function useApi<T>(path: string | (() => string), opts: ApiFetchOptions<T> = {}): AsyncData<T | undefined, ApiError | undefined> {
  const base = baseOptions();
  return useFetch(path, { ...base, ...opts, headers: { ...base.headers, ...(opts.headers ?? {}) } } as never) as unknown as AsyncData<T | undefined, ApiError | undefined>;
}

/** Imperative call for actions (login, create, update…). Throws ApiError. */
export async function apiCall<T>(path: string, opts: { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown; query?: Record<string, unknown>; headers?: Record<string, string> } = {}): Promise<T> {
  const base = baseOptions();
  try {
    return (await $fetch(path, { ...base, headers: { ...base.headers, ...(opts.headers ?? {}) }, method: opts.method ?? 'GET', body: opts.body as Record<string, unknown> | undefined, query: opts.query } as never)) as T;
  } catch (e) {
    const err = e as { data?: ApiError; status?: number };
    throw (err.data ?? { statusCode: err.status ?? 0, code: 'NETWORK' }) as ApiError;
  }
}
