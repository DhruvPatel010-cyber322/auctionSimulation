/**
 * Resolves where the default app entry point `/` should land once authentication hydration finishes.
 * Returns `null` while auth is still loading so callers never flash/redirect prematurely.
 */
export function resolveRootEntryDestination({ loading = false, isAuthenticated = false, user = null } = {}) {
    if (loading) return null;
    if (!isAuthenticated || !user) return '/email-login';
    if (String(user.role || '').toLowerCase() === 'admin') return '/admin';
    return '/main-menu';
}
