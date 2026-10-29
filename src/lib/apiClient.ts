/**
 * API client using FastAPI backend.
 * All data, storage, and auth calls go to the FastAPI backend.
 */

import { getApiBaseUrl } from './appConfig';
import { getSession, setFileSessionCookie, getAccessToken, logoutUsersTable } from './usersTableAuth';

export interface ApiError {
  message: string;
  details?: string;
  code?: string;
}

function getRequestBase(): string {
  const base = getApiBaseUrl();
  if (base !== '' && base != null) return base;
  if (typeof window !== 'undefined' && window.location?.origin) return window.location.origin;
  return '';
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown
): Promise<{ data: T | null; error: ApiError | null }> {
  const url = `${getRequestBase()}/api${path}`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getAccessToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  try {
    const res = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'include',
    });
    const text = await res.text();
    let data: T | null = null;
    try {
      data = text ? (JSON.parse(text) as T) : null;
    } catch {
      data = null;
    }
    if (!res.ok) {
      const raw = (data as { detail?: string | unknown[] })?.detail;
      const message =
        Array.isArray(raw) && raw.length > 0
          ? (raw[0] as { msg?: string })?.msg ?? JSON.stringify(raw[0])
          : typeof raw === 'string'
            ? raw
            : res.statusText ?? 'Request failed';
      if (res.status === 401 || (typeof message === 'string' && message.toLowerCase().includes('could not validate credentials'))) {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('auth:unauthorized', { detail: { message } }));
        }
        return { data: null, error: { message, code: String(res.status) } };
      }
      const err: ApiError = {
        message,
        code: String(res.status),
      };
      return { data: null, error: err };
    }
    return { data, error: null };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { data: null, error: { message } };
  }
}

function buildQuery(params: Record<string, string | number | string[] | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === '') continue;
    if (Array.isArray(v)) {
      q.set(k, v.map((e) => String(e)).join(','));
    } else {
      q.set(k, String(v));
    }
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

type QueryState = {
  table: string;
  select: string;
  filters: Record<string, string | number>;
  orClauses?: string[];
  limit?: number;
  offset?: number;
  order?: string;
};

function from(table: string) {
  const state: QueryState = {
    table,
    select: '*',
    filters: {},
  };
  const chain = {
    select(columns: string) {
      state.select = columns || '*';
      return chain;
    },
    eq(col: string, val: string | number) {
      state.filters[col] = val;
      return chain;
    },
    not(col: string, op: string, val: string | number | null) {
      if (op === 'is' && (val === null || val === 'null')) {
        state.filters[col + '__notnull'] = 1;
      }
      return chain;
    },
    neq(col: string, val: string | number) {
      state.filters[col + '__neq'] = val;
      return chain;
    },
    is(col: string, val: string | number | null) {
      if (val === null || val === 'null') {
        state.filters[col + '__isnull'] = 1;
      }
      return chain;
    },
    or(clause: string) {
      state.orClauses = state.orClauses ?? [];
      state.orClauses.push(clause);
      return chain;
    },
    in(col: string, vals: (string | number)[]) {
      if (vals.length === 1) state.filters[col] = vals[0];
      else if (vals.length > 0) state.filters[col + '__in'] = vals.join(',');
      return chain;
    },
    limit(n: number) {
      state.limit = n;
      return chain;
    },
    offset(n: number) {
      state.offset = n;
      return chain;
    },
    order(col: string, opts?: { ascending?: boolean }) {
      state.order = opts?.ascending === false ? `${col}.desc` : col;
      return chain;
    },
    async then<T>(onFulfilled?: (value: { data: T | null; error: ApiError | null }) => T | Promise<T>) {
      const q: Record<string, string | number | string[] | undefined> = {
        select: state.select,
        limit: state.limit ?? 1000,
        offset: state.offset ?? 0,
        ...state.filters,
      };
      if (state.order) q.order = state.order;
      if (state.orClauses?.length) q.or = state.orClauses;
      const path = `/data/${state.table}${buildQuery(q)}`;
      const out = await request<unknown[]>('GET', path);
      return onFulfilled ? onFulfilled(out as { data: T | null; error: ApiError | null }) : (out as T);
    },
    async single() {
      const q: Record<string, string | number | string[] | undefined> = { ...state.filters, select: state.select, limit: 1 };
      if (state.orClauses?.length) q.or = state.orClauses;
      const path = `/data/${state.table}${buildQuery(q)}`;
      const out = await request('GET', path);
      if (out.error) return out;
      const arr = Array.isArray(out.data) ? out.data : out.data ? [out.data] : [];
      if (arr.length === 0) return { data: null, error: { message: 'No rows found' } };
      return { data: arr[0], error: null };
    },
    async maybeSingle() {
      const q: Record<string, string | number | string[] | undefined> = { ...state.filters, select: state.select, limit: 2 };
      if (state.orClauses?.length) q.or = state.orClauses;
      const path = `/data/${state.table}${buildQuery(q)}`;
      const out = await request('GET', path);
      if (out.error) return out;
      const arr = Array.isArray(out.data) ? out.data : out.data ? [out.data] : [];
      if (arr.length === 0) return { data: null, error: null };
      if (arr.length > 1) return { data: null, error: { message: 'Multiple rows found' } };
      return { data: arr[0], error: null };
    },
    insert(row: Record<string, unknown>) {
      const promise = request('POST', `/data/${state.table}`, row);
      return Object.assign(promise, {
        select: () => Object.assign(promise, { single: () => promise }),
        single: () => promise,
      });
    },
    update(updates: Record<string, unknown>) {
      const body = { ...state.filters, ...updates };
      const promise = request('PATCH', `/data/${state.table}`, body);
      return Object.assign(promise, {
        select: () => Object.assign(promise, { single: () => promise }),
        single: () => promise,
      });
    },
    delete() {
      const table = state.table;
      type DeleteFilterVal = string | number | (string | number)[];
      const deleteFilters: Record<string, DeleteFilterVal> = {};
      const runDelete = (filters: Record<string, DeleteFilterVal>) =>
        request('DELETE', `/data/${table}${buildQuery(filters)}`);
      const deleteChain: {
        eq: (col: string, val: string | number) => typeof deleteChain;
        in: (col: string, vals: (string | number)[]) => Promise<{ data: unknown; error: ApiError | null }>;
        then: (resolve?: (r: { data: unknown; error: ApiError | null }) => unknown, reject?: (e: unknown) => void) => Promise<unknown>;
        catch: (fn: (e: unknown) => void) => Promise<unknown>;
      } = {
        eq(col: string, val: string | number) {
          deleteFilters[col] = val;
          return deleteChain;
        },
        in(col: string, vals: (string | number)[]) {
          if (vals.length === 0) return Promise.resolve({ data: null, error: null });
          if (vals.length === 1) return runDelete({ ...deleteFilters, [col]: vals[0] });
          return runDelete({ ...deleteFilters, [col + '__in']: vals.join(',') });
        },
        then(
          resolve?: (r: { data: unknown; error: ApiError | null }) => unknown,
          reject?: (e: unknown) => void
        ) {
          const filters = Object.keys(deleteFilters).length ? deleteFilters : state.filters;
          if (Object.keys(filters).length === 0)
            return Promise.resolve({ data: null, error: { message: 'Delete requires eq(col, value)' } }).then(resolve, reject);
          return runDelete(filters).then(resolve, reject);
        },
        catch(fn: (e: unknown) => void) {
          const filters = Object.keys(deleteFilters).length ? deleteFilters : state.filters;
          if (Object.keys(filters).length === 0)
            return Promise.resolve({ data: null, error: { message: 'Delete requires eq(col, value)' } }).catch(fn);
          return runDelete(filters).catch(fn);
        },
      };
      return deleteChain;
    },
    upsert(rowOrRows: Record<string, unknown> | Record<string, unknown>[], opts: { onConflict: string }) {
      const rows = Array.isArray(rowOrRows) ? rowOrRows : [rowOrRows];
      const body = { rows, onConflict: opts?.onConflict };
      const promise = request<unknown>('POST', `/data/${state.table}/upsert`, body).then((out) => {
        if (out.error) return out;
        const data = Array.isArray(out.data) ? out.data : out.data != null ? [out.data] : [];
        return { data, error: null as ApiError | null };
      });
      const singleResult = () =>
        promise.then((res) =>
          res.error ? res : { data: (Array.isArray(res.data) ? res.data[0] : res.data) ?? null, error: null }
        );
      const upsertChain = {
        then: promise.then.bind(promise),
        catch: promise.catch.bind(promise),
        select: () => upsertChain,
        single: singleResult,
      };
      return upsertChain;
    },
  };
  return chain;
}

// Auth stub for code that calls api.auth.getSession()
const auth = {
  getSession: async () => {
    try {
      const raw = sessionStorage.getItem('buildingsmanager_users_table_session');
      if (!raw) return { data: { session: null } };
      const s = JSON.parse(raw);
      return { data: { session: s ? { access_token: 'local', user: s } : null } };
    } catch {
      return { data: { session: null } };
    }
  },
};

/** Headers for file API: Bearer token from session login, else legacy auth_token, else X-Users-Table-Session fallback. */
export function getFileApiHeaders(): Record<string, string> {
  const token = getAccessToken();
  if (token) {
    return { Authorization: `Bearer ${token}` };
  }
  const legacyToken = typeof localStorage !== 'undefined' ? localStorage.getItem('auth_token') : null;
  if (legacyToken) {
    return { Authorization: `Bearer ${legacyToken}` };
  }
  const s = getSession();
  if (s) {
    if (typeof document !== 'undefined') setFileSessionCookie(s);
    return { 'X-Users-Table-Session': btoa(unescape(encodeURIComponent(JSON.stringify({ user_id: s.user_id, user_name: s.user_name, user_role: s.user_role })))) };
  }
  return {};
}

const STRUCTURE_DRAWINGS_PREFIX = 'structure-drawings/';

/**
 * Convert a file URL or path to the backend file URL for viewing/downloading.
 * When file_url is a Supabase URL (e.g. .../structure-drawings/1180050000/1773754574251.pdf),
 * returns the backend download URL so files are served from the new server, not Supabase.
 */
export function toBackendFileUrl(fileUrlOrPath: string | undefined, filePath?: string): string {
  const url = (fileUrlOrPath ?? filePath ?? '').trim();
  if (!url) return '';
  if (url.includes('/api/files/')) return url;
  const base = getRequestBase().replace(/\/+$/, '');
  const apiBase = base ? `${base}/api/files` : '/api/files';
  if (url.includes(STRUCTURE_DRAWINGS_PREFIX)) {
    const idx = url.indexOf(STRUCTURE_DRAWINGS_PREFIX) + STRUCTURE_DRAWINGS_PREFIX.length;
    const path = url.substring(idx).split('?')[0].trim();
    if (path) return `${apiBase}/download?path=${encodeURIComponent(path)}`;
  }
  if (!url.startsWith('http') && !url.startsWith('/') && url.includes('/')) {
    return `${apiBase}/download?path=${encodeURIComponent(url)}`;
  }
  return url;
}

/** Result of getting a view URL: url when ok, else status for fallback/error message. */
export type GetFileViewUrlResult = { url: string } | { status: number; error?: string };

/** Get a short-lived view URL for a file path (opens in new tab without auth). */
export async function getFileViewUrl(path: string): Promise<GetFileViewUrlResult> {
  const session = getSession();
  if (session && typeof document !== 'undefined') setFileSessionCookie(session);
  const base = `${getRequestBase()}/api/files`.replace(/\/+$/, '');
  const url = base ? `${base}/view-url` : '/api/files/view-url';
  const res = await fetch(`${url}?path=${encodeURIComponent(path)}`, {
    credentials: 'include',
    headers: getFileApiHeaders(),
  });
  if (!res.ok) {
    let error = '';
    try {
      const body = await res.json();
      error = (body as { detail?: string })?.detail ?? '';
    } catch {
      error = await res.text();
    }
    return { status: res.status, error: error || res.statusText };
  }
  const data = (await res.json()) as { url?: string };
  const viewUrl = data?.url ?? null;
  // Backend returns a root-relative "/api/files/download?..."; prefix the API base so a
  // copy served under a sub-path (e.g. /demo) downloads from its own backend.
  if (viewUrl) return { url: viewUrl.startsWith('/api/') ? `${getRequestBase().replace(/\/+$/, '')}${viewUrl}` : viewUrl };
  return { status: res.status, error: 'No url in response' };
}

// Storage: proxy to backend file endpoints
function storageFrom(bucket: string) {
  const base = `${getRequestBase()}/api/files`;
  return {
    upload: async (path: string, file: File | Blob, opts?: { upsert?: boolean; measurementDate?: string | null; originalFileName?: string }) => {
      const form = new FormData();
      const fileName = opts?.originalFileName || (file instanceof File && file.name && file.name !== 'blob' ? file.name : 'file');
      form.append('file', file, fileName);
      const firstSegment = path.split('/')[0];
      const assetId = firstSegment && /^\d+$/.test(firstSegment) ? firstSegment : '0';
      let url = `${base}/upload/${assetId}?path=${encodeURIComponent(path)}`;
      if (opts?.measurementDate) url += `&measurement_date=${encodeURIComponent(opts.measurementDate)}`;
      const res = await fetch(url, {
        method: 'POST',
        body: form,
        credentials: 'include',
        headers: getFileApiHeaders(),
      });
      if (!res.ok) throw new Error(await res.text());
      const data = await res.json();
      return { data: { path, ...data }, error: null };
    },
    getPublicUrl: (path: string) => ({ data: { publicUrl: `${base}/download?path=${encodeURIComponent(path)}` } }),
    createSignedUrl: async (path: string, _expirySeconds?: number) => {
      const result = await getFileViewUrl(path);
      const signedUrl = 'url' in result ? result.url : `${base}/download?path=${encodeURIComponent(path)}`;
      return {
        data: { signedUrl },
        error: null,
      };
    },
    download: async (path: string) => {
      const res = await fetch(`${base}/download?path=${encodeURIComponent(path)}`, {
        cache: 'no-store',
        credentials: 'include',
        headers: getFileApiHeaders(),
      });
      if (!res.ok) throw new Error(await res.text());
      const blob = await res.blob();
      return { data: blob, error: null };
    },
    remove: async (paths: string[]) => {
      const res = await fetch(`${base}/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getFileApiHeaders() },
        body: JSON.stringify({ paths }),
        credentials: 'include',
      });
      if (!res.ok) throw new Error(await res.text());
      return { data: {}, error: null };
    },
  };
}

const storage = {
  from: storageFrom,
};

/**
 * Download a file from the backend by storage-relative path (e.g. "{assetId}/{filename}").
 * Use this in export ZIP flows so asset files are always fetched from the backend.
 */
export async function downloadBackendFileBlob(
  path: string
): Promise<{ data: Blob; error: null } | { data: null; error: { message: string } }> {
  const base = `${getRequestBase()}/api/files`.replace(/\/+$/, '');
  const url = base ? `${base}/download` : '/api/files/download';
  try {
    const res = await fetch(`${url}?path=${encodeURIComponent(path)}`, {
      cache: 'no-store',
      credentials: 'include',
      headers: getFileApiHeaders(),
    });
    if (!res.ok) {
      const text = await res.text();
      return { data: null, error: { message: text || `HTTP ${res.status}` } };
    }
    const blob = await res.blob();
    return { data: blob, error: null };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { data: null, error: { message } };
  }
}

/**
 * Fetch file via backend proxy (avoids CORS when file is on Supabase/external URL).
 */
async function fetchFileViaBackendProxy(
  fileUrl: string
): Promise<{ data: Blob; error: null } | { data: null; error: { message: string } }> {
  const base = `${getRequestBase()}/api/files`.replace(/\/+$/, '');
  const url = base ? `${base}/fetch-for-export` : '/api/files/fetch-for-export';
  try {
    const res = await fetch(`${url}?url=${encodeURIComponent(fileUrl)}`, {
      cache: 'no-store',
      credentials: 'include',
      headers: getFileApiHeaders(),
    });
    if (!res.ok) {
      const text = await res.text();
      return { data: null, error: { message: text || `HTTP ${res.status}` } };
    }
    const blob = await res.blob();
    return { data: blob, error: null };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { data: null, error: { message } };
  }
}

/**
 * Get file blob for ZIP: try backend download by path first; if 404/error and fileUrl is an http(s) URL, fetch via backend proxy (avoids CORS).
 */
export async function getAssetFileBlobForZip(
  path: string,
  fileUrl: string | undefined
): Promise<{ data: Blob; error: null } | { data: null; error: { message: string } }> {
  const result = await downloadBackendFileBlob(path);
  if (result.data) return result;
  const url = (fileUrl || '').trim();
  if (url.startsWith('http://') || url.startsWith('https://')) {
    return fetchFileViaBackendProxy(url);
  }
  return result;
}

/** Delete by filters using POST body. */
async function deleteByQuery(table: string, filters: Record<string, string | number | (string | number)[]>): Promise<{ data: unknown; error: ApiError | null }> {
  return request('POST', '/data/bulk/delete-by-query', { table, filters });
}

/** REST: DELETE building and all related data (assets, audit). Backend owns business logic. */
async function deleteBuildingWithRelated(buildingNumber: number): Promise<{ data: { success?: boolean; building_number?: number; deleted_assets_count?: number } | null; error: ApiError | null }> {
  return request('DELETE', `/buildings/by-number/${buildingNumber}`);
}

export const api = {
  from,
  auth,
  storage,
  deleteByQuery,
  deleteBuildingWithRelated,
};

// Keep logoutUsersTable accessible (used by restClient)
export { logoutUsersTable };
