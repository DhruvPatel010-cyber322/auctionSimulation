/**
 * Centralized season-context helpers:
 * - Per-user localStorage season hints (restoration hints ONLY — never grant access!)
 * - Safe internal returnTo URL validation & sessionStorage persistence
 * - Route classification for hard-required vs soft-restore season routes
 */

export const LAST_SEASON_HINT_PREFIX = 'auction_last_season_hint:';
export const POST_SEASON_RETURN_TO_KEY = 'auction_post_season_return_to';

export const SEASON_REQUIRED_PATHS = [
    '/dashboard',
    '/auction',
    '/teams',
    '/players',
    '/points-table',
    '/select-playing-xi',
    '/retention',
    '/trade',
    '/match-centre'
];

export const SEASON_OPTIONAL_RESTORE_PATHS = ['/rules', '/player-points'];

const SPECTATOR_BLOCKED_PATHS = ['/retention', '/trade', '/select-playing-xi'];

function normalizePath(pathname = '') {
    const clean = String(pathname || '').trim().toLowerCase();
    if (!clean) return '/';
    return clean.length > 1 ? clean.replace(/\/+$/, '') : clean;
}

export function isSeasonRequiredPath(pathname = '') {
    const p = normalizePath(pathname);
    return SEASON_REQUIRED_PATHS.some((base) => p === base || p.startsWith(`${base}/`));
}

export function isSeasonOptionalRestorePath(pathname = '') {
    const p = normalizePath(pathname);
    return SEASON_OPTIONAL_RESTORE_PATHS.some((base) => p === base || p.startsWith(`${base}/`));
}

function isDisallowedLoopOrExternalPath(pathname = '') {
    const p = normalizePath(pathname);
    if (!p.startsWith('/') || p.startsWith('//') || p.includes('\\')) return true;
    if (p === '/') return true;
    if (p.startsWith('/email-login') || p.startsWith('/login')) return true;
    if (p.startsWith('/main-menu')) return true;
    if (p === '/tournaments' || /^\/tournaments\/[^/]+\/seasons$/.test(p)) return true;
    if (/^\/(tournaments|seasons)\/[^/]+\/teams$/.test(p)) return true;
    if (p.startsWith('/fantasy')) return true;
    return false;
}

/**
 * Validates and normalizes an internal post-login / post-season-selection return path.
 * Never allows external origins, protocol-relative URLs, auth/lobby loops, Dream11 routes,
 * admin routes for non-admins, or mutation tabs for spectators.
 */
export function sanitizeInternalReturnPath(rawPath, { fallback = '/points-table', role = 'user' } = {}) {
    if (!rawPath || typeof rawPath !== 'string') return fallback;
    const trimmed = rawPath.trim();
    if (!trimmed || !trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
        return fallback;
    }
    if (/[\r\n\t]/.test(trimmed)) return fallback;

    let parsed;
    try {
        parsed = new URL(trimmed, 'http://local.invalid');
    } catch {
        return fallback;
    }
    if (parsed.origin !== 'http://local.invalid') return fallback;

    const pathname = parsed.pathname || '/';
    if (isDisallowedLoopOrExternalPath(pathname)) return fallback;

    const normRole = String(role || 'user').toLowerCase();
    const normPath = normalizePath(pathname);
    if (normRole !== 'admin' && normPath.startsWith('/admin')) {
        return fallback;
    }
    if (
        normRole === 'spectator' &&
        SPECTATOR_BLOCKED_PATHS.some((b) => normPath === b || normPath.startsWith(`${b}/`))
    ) {
        return fallback;
    }

    return `${pathname}${parsed.search || ''}${parsed.hash || ''}`;
}

export function buildSeasonSelectUrl(returnTo = null, role = 'user') {
    const safe = sanitizeInternalReturnPath(returnTo, { fallback: '', role });
    if (!safe) return '/tournaments';
    return `/tournaments?returnTo=${encodeURIComponent(safe)}`;
}

export function buildTeamLobbyUrl(seasonId, returnTo = null, role = 'user') {
    const safe = sanitizeInternalReturnPath(returnTo, { fallback: '', role });
    const base = `/seasons/${seasonId}/teams`;
    if (!safe) return base;
    return `${base}?returnTo=${encodeURIComponent(safe)}`;
}

function getStorage(explicitStorage, kind = 'localStorage') {
    if (explicitStorage !== undefined) return explicitStorage;
    if (typeof window === 'undefined') return null;
    try {
        return window[kind] || null;
    } catch {
        return null;
    }
}

export function saveLastSeasonHint(userId, { seasonId = null, tournamentId = null } = {}, storageArg) {
    if (!userId || !seasonId) return false;
    const storage = getStorage(storageArg, 'localStorage');
    if (!storage) return false;
    try {
        storage.setItem(
            `${LAST_SEASON_HINT_PREFIX}${String(userId)}`,
            JSON.stringify({
                seasonId: String(seasonId),
                tournamentId: tournamentId ? String(tournamentId) : null,
                updatedAt: Date.now()
            })
        );
        return true;
    } catch {
        return false;
    }
}

export function readLastSeasonHint(userId, { role = 'user', localStorageRef, sessionStorageRef } = {}) {
    if (!userId) return null;
    if (String(role || '').toLowerCase() === 'admin') {
        const sStore = getStorage(sessionStorageRef, 'sessionStorage');
        try {
            const adminSeasonId = sStore?.getItem('admin_selected_season_id');
            if (adminSeasonId) return String(adminSeasonId);
        } catch {
            // fall through to localStorage hint
        }
    }
    const lStore = getStorage(localStorageRef, 'localStorage');
    if (!lStore) return null;
    try {
        const raw = lStore.getItem(`${LAST_SEASON_HINT_PREFIX}${String(userId)}`);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return parsed?.seasonId ? String(parsed.seasonId) : null;
    } catch {
        return null;
    }
}

export function clearLastSeasonHint(userId, storageArg) {
    if (!userId) return;
    const storage = getStorage(storageArg, 'localStorage');
    if (!storage) return;
    try {
        storage.removeItem(`${LAST_SEASON_HINT_PREFIX}${String(userId)}`);
    } catch {
        // ignore storage errors
    }
}

export function saveReturnTo(rawPath, role = 'user', storageArg) {
    const safe = sanitizeInternalReturnPath(rawPath, { fallback: '', role });
    if (!safe) return null;
    const storage = getStorage(storageArg, 'sessionStorage');
    if (!storage) return safe;
    try {
        storage.setItem(POST_SEASON_RETURN_TO_KEY, safe);
    } catch {
        // ignore storage errors
    }
    return safe;
}

export function peekReturnTo(role = 'user', storageArg) {
    const storage = getStorage(storageArg, 'sessionStorage');
    if (!storage) return '';
    try {
        const raw = storage.getItem(POST_SEASON_RETURN_TO_KEY);
        return sanitizeInternalReturnPath(raw, { fallback: '', role });
    } catch {
        return '';
    }
}

export function clearReturnTo(storageArg) {
    const storage = getStorage(storageArg, 'sessionStorage');
    if (!storage) return;
    try {
        storage.removeItem(POST_SEASON_RETURN_TO_KEY);
    } catch {
        // ignore storage errors
    }
}

export function consumeReturnTo(fallback = '/points-table', role = 'user', storageArg) {
    const stored = peekReturnTo(role, storageArg);
    clearReturnTo(storageArg);
    return sanitizeInternalReturnPath(stored, { fallback, role });
}
