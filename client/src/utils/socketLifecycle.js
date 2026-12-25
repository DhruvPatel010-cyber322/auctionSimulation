/**
 * Pure route & lifecycle helpers for Auction Socket.IO connections.
 * Prevents unnecessary sockets on entry/fantasy pages and distinguishes
 * benign bfcache/unload lifecycle disconnects from genuine errors.
 */

export function isEntryOrNonAuctionPath(pathname = '') {
    const p = String(pathname || '').toLowerCase();
    if (!p || p === '/') return true;
    if (p.startsWith('/email-login') || p.startsWith('/login')) return true;
    if (p.startsWith('/main-menu')) return true;
    if (p === '/tournaments' || /^\/tournaments\/[^/]+\/seasons\/?$/.test(p)) return true;
    if (/^\/(tournaments|seasons)\/[^/]+\/teams\/?$/.test(p)) return true;
    if (p.startsWith('/fantasy')) return true;
    return false;
}

export function shouldOpenAuctionSocket({ pathname = '', token = null, user = null } = {}) {
    if (!token || !user) return false;
    if (isEntryOrNonAuctionPath(pathname)) return false;

    const p = String(pathname || '').toLowerCase();
    const isAdminRoute = p.startsWith('/admin');
    const role = String(user.role || '').toLowerCase();

    // Admin workspace routes can connect without a seasonId because ManageSeasonPage joins rooms explicitly
    if (isAdminRoute && role === 'admin') {
        return true;
    }

    // Participant gameplay routes strictly require an authorized seasonId before opening a socket
    return Boolean(user.seasonId);
}

export function isExpectedLifecycleSocketError({ isPageLeaving = false, message = '' } = {}) {
    if (isPageLeaving) return true;
    const lower = String(message || '').toLowerCase();
    if (!lower) return false;
    return (
        lower.includes('back-forward cache') ||
        lower.includes('bfcache') ||
        lower.includes('page entered') ||
        lower.includes('transport close') ||
        lower.includes('forced close')
    );
}
