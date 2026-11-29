import { HttpErrorResponse } from '@angular/common/http';
import { computed, inject, Injectable, signal } from '@angular/core';
import { Router } from '@angular/router';
import { Observable, finalize, map, shareReplay, tap, timeout } from 'rxjs';
import { ApiClient } from '../api/api-client';
import {
  AuthLoginResponse,
  AuthMeResponse,
  AuthRefreshResponse,
  AuthRegisterResponse,
  RegisterRequest,
} from '../api/models';
import { SecureStorageService } from '../storage/secure-storage.service';

const TOKEN_KEY = 'alotrojah_token';

/**
 * Raised when a login/logout changes the session while a refresh is in flight.
 * The refresh must not commit its response over the newer session, and the
 * auth interceptor must not treat this as an expired session and log the user
 * out again.
 */
export class SessionChangedError extends Error {
  constructor() {
    super('Session changed while refreshing.');
    this.name = 'SessionChangedError';
  }
}

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly api = inject(ApiClient);
  private readonly router = inject(Router);
  private readonly storage = inject(SecureStorageService);

  readonly token = signal<string | null>(this.storage.read(TOKEN_KEY));
  readonly currentUser = signal<AuthLoginResponse['data']['user'] | null>(null);
  readonly isLoggedIn = computed(() => this.token() !== null && this.currentUser() !== null);
  readonly role = computed(() => this.currentUser()?.role ?? null);

  /** True once the boot-time session probe has settled (live token, dead token, or none). */
  readonly sessionProbed = signal(false);

  private readyResolve!: () => void;
  /** Resolves when sessionProbed flips true — route guards await this before deciding. */
  readonly ready: Promise<void>;

  private inflightRefresh: Observable<string> | null = null;

  constructor() {
    this.ready = new Promise<void>((resolve) => (this.readyResolve = resolve));
  }

  /**
   * Boot probe, deliberately fire-and-forget: APP_INITIALIZER no longer awaits
   * it, so first paint no longer blocks on a /auth/me round trip. Role guards
   * gate on `ready` instead. The captured token is checked in each handler so
   * a login/logout that wins the race against the probe is never clobbered.
   */
  init(): void {
    const t = this.token();
    if (!t) {
      this.settleProbe();
      return;
    }
    this.api
      .get<AuthMeResponse['data']>('/auth/me')
      .pipe(timeout({ each: 10_000 }))
      .subscribe({
        next: (u) => {
          if (this.token() === t) this.currentUser.set(u);
          this.settleProbe();
        },
        error: (err: unknown) => {
          // Only an auth rejection proves the token is dead. A transient
          // network/5xx failure must not sign the user out; the guards will
          // send them to /login for this visit, and a reload re-probes.
          const status = err instanceof HttpErrorResponse ? err.status : 0;
          if ((status === 401 || status === 403) && this.token() === t) {
            this.clearLocal();
          }
          this.settleProbe();
        },
      });
  }

  private settleProbe(): void {
    this.sessionProbed.set(true);
    this.readyResolve();
  }

  login(email: string, password: string): Observable<AuthLoginResponse['data']> {
    return this.api.post<AuthLoginResponse['data']>('/auth/login', { email, password }).pipe(
      tap((d) => {
        this.storage.write(TOKEN_KEY, d.access_token);
        this.token.set(d.access_token);
        this.currentUser.set(d.user);
        // Any refresh started for the previous session must not be reused or
        // allowed to commit over this one.
        this.inflightRefresh = null;
      }),
    );
  }

  /**
   * Waiting-room registration. Deliberately stores nothing: the account only
   * exists (and can log in) after an admin accepts the request.
   */
  register(payload: RegisterRequest): Observable<AuthRegisterResponse['data']> {
    return this.api.post<AuthRegisterResponse['data']>('/auth/register', payload);
  }

  /** Single-flight refresh: concurrent 401s share one call. */
  refreshOnce(): Observable<string> {
    if (this.inflightRefresh) return this.inflightRefresh;

    const startedWith = this.token();
    const refresh$ = this.api.post<AuthRefreshResponse['data']>('/auth/refresh', {}).pipe(
      map((d) => {
        // A login/logout that won the race owns the session now. Committing
        // this response would overwrite it with the previous account's token.
        if (startedWith === null || this.token() !== startedWith) {
          throw new SessionChangedError();
        }
        this.storage.write(TOKEN_KEY, d.access_token);
        this.token.set(d.access_token);
        this.currentUser.set(d.user);
        return d.access_token;
      }),
      finalize(() => {
        // Compare identity: a newer refresh may have replaced this one after
        // a logout/login while the request was in flight.
        if (this.inflightRefresh === refresh$) this.inflightRefresh = null;
      }),
      shareReplay({ bufferSize: 1, refCount: false }),
    );
    this.inflightRefresh = refresh$;
    return refresh$;
  }

  /**
   * Expire the session without bypassing dirty-route guards. If the user
   * chooses to stay on an unsaved page, keep the token/state intact instead of
   * leaving them on a protected page with a dead session.
   */
  expireSession(): void {
    void this.router
      .navigate(['/login'])
      .then((navigated) => {
        if (navigated) this.clearLocal();
      })
      .catch(() => undefined);
  }

  logout(): void {
    // Navigate first: a route canDeactivate guard may offer "stay on page"
    // for unsaved work. Only tear down the session if the user actually left.
    void this.router
      .navigate(['/login'])
      .then((navigated) => {
        if (!navigated) return;
        this.api.post<unknown>('/auth/logout', {}).subscribe({ error: () => undefined });
        this.clearLocal();
      })
      .catch(() => undefined);
  }

  clearLocal(): void {
    this.api.clearCache();
    this.storage.remove(TOKEN_KEY);
    this.token.set(null);
    this.currentUser.set(null);
    // Do not reuse an in-flight refresh belonging to the cleared session.
    this.inflightRefresh = null;
  }
}
