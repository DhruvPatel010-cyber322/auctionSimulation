/**
 * Safe client-side JWT & auth storage helpers.
 * Supports base64url payloads (`-` and `_`) without throwing in atob().
 */

export function decodeJwtPayload(token) {
    if (!token || typeof token !== 'string') return null;
    try {
        const parts = token.split('.');
        if (parts.length !== 3 || !parts[1]) return null;
        let base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        while (base64.length % 4) {
            base64 += '=';
        }
        return JSON.parse(atob(base64));
    } catch {
        return null;
    }
}

export function isJwtExpired(tokenOrPayload, nowSeconds = Date.now() / 1000) {
    const payload =
        typeof tokenOrPayload === 'string'
            ? decodeJwtPayload(tokenOrPayload)
            : tokenOrPayload;
    if (!payload) return true;
    if (typeof payload.exp === 'number' && Number.isFinite(payload.exp)) {
        return nowSeconds >= payload.exp;
    }
    return false;
}

export function clearStoredAuthSession(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
    if (!storage) return;
    storage.removeItem('token');
    storage.removeItem('firebase_token');
    storage.removeItem('user');
}

export function hydrateAuthUserFromJwt(token, storedUser) {
    const payload = decodeJwtPayload(token);
    if (!payload || isJwtExpired(payload)) return null;
    const baseUser = storedUser && typeof storedUser === 'object' ? storedUser : {};
    return {
        ...baseUser,
        userId: payload.userId || baseUser.userId || baseUser._id || null,
        teamCode: payload.teamCode || baseUser.teamCode || null,
        tournamentId: payload.tournamentId || baseUser.tournamentId || null,
        seasonId: payload.seasonId || baseUser.seasonId || null,
        seasonNumber: payload.seasonNumber ?? baseUser.seasonNumber ?? null,
        sessionId: payload.sessionId || baseUser.sessionId || null,
        role: payload.role || baseUser.role || 'user',
        firebaseUid: payload.firebaseUid || baseUser.firebaseUid || null,
        readOnly: Boolean(payload.readOnly ?? baseUser.readOnly)
    };
}
