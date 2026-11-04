import type { ApiError } from '~/composables/useApi';

/** Hands a file the page holds to the browser, as a download. */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Downloads a file the API sends (an export, a template): named as the API names it
 * (content-disposition), else `fallbackName`. An error arrives as a Blob too: its code is read.
 */
export async function downloadFile(path: string, query: Record<string, unknown>, fallbackName: string, opts: { method?: 'GET' | 'POST'; errorCode?: string } = {}): Promise<void> {
  const config = useRuntimeConfig();
  const errorCode = opts.errorCode ?? 'DOWNLOAD_FAILED';
  const res = await $fetch.raw<Blob>(path, {
    baseURL: config.public.apiBase as string,
    credentials: 'include',
    method: opts.method ?? 'GET',
    // A POST carries the CSRF header like every other change request.
    headers: opts.method === 'POST' ? { 'x-requested-with': 'UCMS' } : undefined,
    query,
    responseType: 'blob',
  }).catch(async (e: { data?: Blob | ApiError; status?: number }) => {
    let body: Partial<ApiError> = {};
    try {
      body = e.data instanceof Blob ? (JSON.parse(await e.data.text()) as Partial<ApiError>) : (e.data ?? {});
    } catch {
      /* not JSON */
    }
    if (e.status === 401) useAuth().onUnauthenticated();
    throw { ...body, statusCode: e.status ?? 0, code: body.code ?? errorCode } satisfies ApiError;
  });
  const disposition = res.headers.get('content-disposition') ?? '';
  saveBlob(res._data!, /filename="([^"]+)"/.exec(disposition)?.[1] ?? fallbackName);
}

interface SavePicker {
  (opts: { suggestedName: string; types?: { description: string; accept: Record<string, string[]> }[] }): Promise<{ createWritable(): Promise<WritableStream<Uint8Array>> }>;
}

/**
 * A large download (the full data export) written straight to a file the user picks, as it
 * arrives — nothing held in the page. Where the browser cannot (no File System Access API:
 * Firefox, Safari) it falls back to downloadFile(). Resolves false when the user cancels.
 */
export async function saveStreamed(path: string, query: Record<string, string>, suggestedName: string, opts: { method?: 'GET' | 'POST'; errorCode?: string } = {}): Promise<boolean> {
  const picker = (globalThis as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
  if (typeof picker !== 'function') {
    await downloadFile(path, query, suggestedName, opts);
    return true;
  }
  let handle;
  try {
    handle = await picker({ suggestedName, types: [{ description: 'ZIP', accept: { 'application/zip': ['.zip'] } }] });
  } catch (e) {
    if ((e as { name?: string }).name === 'AbortError') return false;
    throw e;
  }
  const base = String(useRuntimeConfig().public.apiBase ?? '').replace(/\/$/, '');
  const res = await fetch(`${base}${path}?${new URLSearchParams(query).toString()}`, {
    method: opts.method ?? 'GET',
    credentials: 'include',
    headers: opts.method === 'POST' ? { 'x-requested-with': 'UCMS' } : {},
  });
  if (!res.ok || !res.body) {
    let body: Partial<ApiError> = {};
    try {
      body = (await res.json()) as Partial<ApiError>;
    } catch {
      /* not JSON */
    }
    if (res.status === 401) useAuth().onUnauthenticated();
    throw { ...body, statusCode: res.status, code: body.code ?? opts.errorCode ?? 'DOWNLOAD_FAILED' } satisfies ApiError;
  }
  await res.body.pipeTo(await handle.createWritable());
  return true;
}
