import { NextRequest, NextResponse } from 'next/server';
import { URL_ORGANIZATION_HEADER, organizationIdFromPath } from './lib/url-organization';

export const config = {
  matcher: [
    // Skip auth-related routes and static assets
    '/((?!api|_next/static|_next/image|favicon.ico|monitoring|ingest|research|.*\\.svg$|.*\\.png$|.*\\.jpg$|.*\\.ico$|.*\\.webp$).*)',
  ],
};

export async function proxy(request: NextRequest) {
  try {
    // E2E Test Mode: Check for test auth header
    if (process.env.E2E_TEST_MODE === 'true') {
      const testAuthHeader = request.headers.get('x-e2e-test-auth');
      if (testAuthHeader) {
        try {
          const testAuth = JSON.parse(testAuthHeader);
          if (testAuth.bypass) {
            // Allow the request to proceed without auth checks
            const response = NextResponse.next();
            response.headers.set('x-pathname', request.nextUrl.pathname);
            return response;
          }
        } catch (e) {
          // Invalid test auth header, continue with normal auth flow
        }
      }
    }

    // Check for session cookies across all environment prefixes
    const sessionToken =
      request.cookies.get('__Secure-better-auth.session_token')?.value ||
      request.cookies.get('better-auth.session_token')?.value ||
      request.cookies.get('__Secure-staging.session_token')?.value ||
      request.cookies.get('staging.session_token')?.value ||
      request.cookies.get('local.session_token')?.value;
    const hasToken = Boolean(sessionToken);
    const nextUrl = request.nextUrl;
    const requestHeaders = new Headers(request.headers);
    // Server-side API calls act on the organization in the URL; see
    // url-organization.ts. Never trust a value the browser sent.
    requestHeaders.delete(URL_ORGANIZATION_HEADER);
    const urlOrganizationId = organizationIdFromPath(nextUrl.pathname);
    if (urlOrganizationId) requestHeaders.set(URL_ORGANIZATION_HEADER, urlOrganizationId);

    // Add x-path-name and selected query hints for server components
    const response = NextResponse.next({
      request: {
        headers: requestHeaders,
      },
    });
    response.headers.set('x-pathname', nextUrl.pathname);
    const intent = nextUrl.searchParams.get('intent') || '';
    if (intent) {
      // Also forward intent to the request headers so server components can read it
      requestHeaders.set('x-intent', intent);
      // Recreate response with updated forwarded headers
      return NextResponse.next({ request: { headers: requestHeaders } });
    }

    // Allow unauthenticated access to invite routes
    if (nextUrl.pathname.startsWith('/invite/')) {
      return response;
    }

    // Allow unauthenticated access to unsubscribe routes
    if (nextUrl.pathname === '/unsubscribe' || nextUrl.pathname.startsWith('/unsubscribe/')) {
      return response;
    }

    // 1. Not authenticated
    if (!hasToken && nextUrl.pathname !== '/auth') {
      const url = new URL('/auth', request.url);
      // Preserve existing search params
      nextUrl.searchParams.forEach((value, key) => {
        url.searchParams.set(key, value);
      });
      const originalPath = `${nextUrl.pathname}${nextUrl.search}`;
      if (originalPath !== '/') {
        url.searchParams.set('redirectTo', originalPath);
      }
      return NextResponse.redirect(url);
    }

    const billingAddOnMatch = nextUrl.pathname.match(
      /^\/([^/]+)\/settings\/billing\/add-ons\/([^/]+)$/,
    );
    if (billingAddOnMatch) {
      const [, orgId, addOn] = billingAddOnMatch;
      const url = new URL(`/${orgId}/settings/billing`, request.url);
      nextUrl.searchParams.forEach((value, key) => {
        url.searchParams.set(key, value);
      });
      url.searchParams.set('addOn', addOn);
      return NextResponse.rewrite(url, { request: { headers: requestHeaders } });
    }

    // Org existence and membership checks happen in the app layouts/pages so
    // users get the proper redirect instead of a raw 403 response from middleware.

    return response;
  } catch (err) {
    console.error('[Proxy] error', err);
    return NextResponse.next();
  }
}
