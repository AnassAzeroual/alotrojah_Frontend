import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { finalize, map, Observable, shareReplay, tap } from 'rxjs';
import { environment } from '../../../environments/environment';

export type QueryParams = Record<string, string | number | boolean>;

/**
 * The backend wraps every payload in `{success, message, data}`. Scramble emits
 * that envelope per-operation (no shared generic), so the choke point only needs
 * the `data` slot it unwraps; each service names the concrete generated type.
 */
type Envelope<T> = { data: T };

/**
 * Set to '1' before the app boots to disable the GET cache. Seeded into every
 * e2e browser context by playwright.config.ts storageState (the config can't
 * import this file — Angular deps — so the key literal must stay in sync).
 */
export const E2E_CACHE_BYPASS_KEY = 'alotrojah_e2e_no_http_cache';

interface CacheEntry {
  expires: number;
  data$: Observable<unknown>;
}

/** Laravel returns pagination under `meta`; Backendv2PHP returns it flat. */
function normalizePagination<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  const rows = record['data'];
  if (!Array.isArray(rows) || 'meta' in record) return value;
  if (!('current_page' in record) && !('total' in record)) return value;

  return {
    ...record,
    meta: {
      current_page: record['current_page'] ?? 1,
      per_page: record['per_page'] ?? rows.length,
      total: record['total'] ?? 0,
      last_page: record['last_page'] ?? 1,
      from: record['from'] ?? null,
      to: record['to'] ?? null,
    },
  } as unknown as T;
}

/** Upper bound on cached GET requests; oldest entry is evicted first. */
const MAX_CACHE_ENTRIES = 100;

function cacheKey(path: string, params?: QueryParams): string {
  if (!params) return path;
  // URLSearchParams encodes '&', '=' and spaces, so a value can never forge a
  // second parameter and collide with a different request's cache entry.
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    search.set(key, String(value));
  }
  const qs = search.toString();
  return qs ? `${path}?${qs}` : path;
}

/**
 * Single choke point for all backend calls. Unwraps the {success,message,data}
 * envelope. GETs are cached per (path, params) for `httpCacheTtlMs`; any
 * mutation (post/put/patch/delete) invalidates the whole cache so list views
 * never serve pre-mutation data.
 */
@Injectable({ providedIn: 'root' })
export class ApiClient {
  private readonly http = inject(HttpClient);
  private readonly base = environment.apiUrl;
  /** A missing or ≤0 TTL in an environment file disables caching (fail open). */
  private readonly cacheTtlMs = environment.httpCacheTtlMs ?? 0;
  private readonly entries = new Map<string, CacheEntry>();

  private get cacheBypassed(): boolean {
    // Deliberately plaintext, not via SecureStorageService: this is a
    // test-only HTTP-cache switch set by e2e specs outside the Angular runtime
    // (no DI), not user data.
    return this.cacheTtlMs <= 0 || globalThis.localStorage?.getItem(E2E_CACHE_BYPASS_KEY) === '1';
  }

  get<T>(path: string, params?: QueryParams): Observable<T> {
    // Identity is session state, not list data: never serve it from the GET
    // cache (token refresh changes the authenticated user without a mutation).
    if (this.cacheBypassed || path.startsWith('/auth/')) return this.rawGet(path, params);
    const key = cacheKey(path, params);
    const now = Date.now();
    const hit = this.entries.get(key);
    if (hit) {
      if (hit.expires > now) {
        // Refresh recency for the bounded LRU.
        this.entries.delete(key);
        this.entries.set(key, hit);
        return hit.data$ as Observable<T>;
      }
      this.entries.delete(key);
    }
    const data$ = this.rawGet<T>(path, params).pipe(
      tap({ error: () => this.entries.delete(key) }),
      shareReplay(1),
    );
    this.entries.set(key, { expires: now + this.cacheTtlMs, data$ });
    while (this.entries.size > MAX_CACHE_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    return data$;
  }

  post<T>(path: string, body: unknown): Observable<T> {
    return this.http.post<Envelope<T>>(`${this.base}${path}`, body).pipe(
      map((r) => r.data),
      finalize(() => this.entries.clear()),
    );
  }

  /** Multipart POST; the browser supplies the boundary, so no headers are set. */
  postForm<T>(path: string, body: FormData): Observable<T> {
    return this.http.post<Envelope<T>>(`${this.base}${path}`, body).pipe(
      map((r) => r.data),
      finalize(() => this.entries.clear()),
    );
  }

  put<T>(path: string, body: unknown): Observable<T> {
    return this.http.put<Envelope<T>>(`${this.base}${path}`, body).pipe(
      map((r) => r.data),
      finalize(() => this.entries.clear()),
    );
  }

  patch<T>(path: string, body: unknown): Observable<T> {
    return this.http.patch<Envelope<T>>(`${this.base}${path}`, body).pipe(
      map((r) => r.data),
      finalize(() => this.entries.clear()),
    );
  }

  delete<T>(path: string, params?: QueryParams): Observable<T> {
    return this.http
      .delete<Envelope<T>>(`${this.base}${path}`, { params: this.toHttpParams(params) })
      .pipe(
        map((r) => r.data),
        finalize(() => this.entries.clear()),
      );
  }

  /** Drops every cached GET. Called by any mutation and on session teardown (AuthService.clearLocal). */
  clearCache(): void {
    this.entries.clear();
  }

  private rawGet<T>(path: string, params?: QueryParams): Observable<T> {
    return this.http
      .get<Envelope<T>>(`${this.base}${path}`, { params: this.toHttpParams(params) })
      .pipe(map((r) => normalizePagination(r.data)));
  }

  private toHttpParams(params?: QueryParams): HttpParams | undefined {
    if (!params) return undefined;
    let httpParams = new HttpParams();
    for (const [k, v] of Object.entries(params)) httpParams = httpParams.set(k, String(v));
    return httpParams;
  }
}
