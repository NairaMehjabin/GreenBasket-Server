import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

const PROTECTED_PREFIXES = ['/dashboard', '/profile'];

export function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl;

  const isProtectedRoute =
    PROTECTED_PREFIXES.some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
    ) || /^\/products\/[^/]+$/.test(pathname);

  if (!isProtectedRoute) {
    return NextResponse.next();
  }

  // Better Auth session cookies (cross-origin/HTTPS may prefix with __Secure-)
  const hasSessionCookie =
    Boolean(req.cookies.get('better-auth.session_token')?.value) ||
    Boolean(req.cookies.get('__Secure-better-auth.session_token')?.value) ||
    Boolean(req.cookies.get('better-auth.session_data')?.value);

  if (!hasSessionCookie) {
    const signInUrl = new URL('/sign-in', req.url);
    signInUrl.searchParams.set('redirect', `${pathname}${search}`);
    return NextResponse.redirect(signInUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/dashboard/:path*', '/profile/:path*', '/products/:path*'],
};