import { CanActivateFn, CanMatchFn, Router } from '@angular/router';
import { inject } from '@angular/core';
import { first, from, map } from 'rxjs';
import { AuthService } from './auth.service';
import { Role, TeacherType } from '../api/models';

/**
 * Accept only a same-origin absolute path for `?returnUrl`. Rejects
 * protocol-relative (`//evil`), backslash/control-character tricks, and a
 * login→login loop, so the post-login redirect cannot become an open redirect.
 */
export function internalReturnUrl(raw: string | null | undefined): string | null {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return null;
  if (raw.includes('\\')) return null;
  for (const char of raw) {
    const code = char.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) return null;
  }
  if (raw === '/login' || raw.startsWith('/login?') || raw.startsWith('/login#')) return null;
  try {
    const target = new URL(raw, window.location.origin);
    if (target.origin !== window.location.origin) return null;
    return `${target.pathname}${target.search}${target.hash}`;
  } catch {
    return null;
  }
}

/** Route data: { roles?: Role[], teacherTypes?: TeacherType[] } */
function decide(
  auth: AuthService,
  router: Router,
  data: Record<string, unknown> | undefined,
  returnUrl: string | null = null,
): boolean {
  if (!auth.isLoggedIn()) {
    void router.navigate(['/login'], returnUrl ? { queryParams: { returnUrl } } : {});
    return false;
  }
  const roles = data?.['roles'] as Role[] | undefined;
  const types = data?.['teacherTypes'] as TeacherType[] | undefined;
  const user = auth.currentUser();
  if (!user) {
    void router.navigate(['/login'], returnUrl ? { queryParams: { returnUrl } } : {});
    return false;
  }
  if (roles && !roles.includes(user.role)) {
    void router.navigate(['/']);
    return false;
  }
  if (types && (user.teacher_type === null || !types.includes(user.teacher_type))) {
    void router.navigate(['/']);
    return false;
  }
  return true;
}

function waitOrDecide(
  auth: AuthService,
  router: Router,
  data: Record<string, unknown> | undefined,
  returnUrl: string | null = null,
) {
  // Boot probe (/auth/me) still in flight — deciding now would misread a
  // returning user as a guest. Wait for it, then decide.
  if (!auth.sessionProbed()) {
    return from(auth.ready).pipe(
      first(),
      map(() => decide(auth, router, data, returnUrl)),
    );
  }
  return decide(auth, router, data, returnUrl);
}

export const roleGuard: CanActivateFn = (route, state) => {
  return waitOrDecide(
    inject(AuthService),
    inject(Router),
    route.data,
    internalReturnUrl(state.url),
  );
};

/**
 * Same policy as {@link roleGuard}, but as a matcher: rejects unauthenticated
 * deep-links BEFORE the shell lazy chunk downloads. Role/teacher-type checks
 * stay on the child CanActivate guards (this route carries no role data).
 */
export const roleMatchGuard: CanMatchFn = (route) => {
  const router = inject(Router);
  // CanMatch runs before navigation commits, so router.url is still the old
  // page; the pending navigation's URL is the deep link to return to.
  const target = router.getCurrentNavigation()?.extractedUrl.toString() ?? router.url;
  return waitOrDecide(inject(AuthService), router, route.data, internalReturnUrl(target));
};
