/**
 * Pure, authoritative phase-aware mobile navigation resolvers for both Participant
 * and Admin portals. Always yields at most 5 primary routes + More, strictly
 * respecting role permissions, active season availability, and read-only state.
 */

export const NAV_PHASE_GROUPS = {
    RETENTION: 'RETENTION',
    AUCTION: 'AUCTION',
    TRADING: 'TRADING',
    IPL_RUNNING: 'IPL_RUNNING',
    SEASON_ENDED: 'SEASON_ENDED'
};

export const PARTICIPANT_SHORT_LABELS = {
    '/dashboard': 'Dashboard',
    '/retention': 'Retention',
    '/auction': 'Auction',
    '/trade': 'Trade',
    '/teams': 'Teams',
    '/players': 'Players',
    '/rules': 'Rules',
    '/select-playing-xi': 'Playing XI',
    '/match-centre': 'Matches',
    '/points-table': 'Standings',
    '/player-points': 'Player Pts',
    '/profile': 'Profile',
    '/admin': 'Admin',
    '/main-menu': 'Menu',
    '/tournaments': 'Seasons'
};

export function resolveNavigationPhase({
    seasonPhase = null,
    seasonStatus = null,
    isTradingOpen = false,
    isAuctionLive = false,
    isReadOnly = false
} = {}) {
    const status = String(seasonStatus || '').toUpperCase();
    const phase = String(seasonPhase || '').toUpperCase();

    if (
        isReadOnly ||
        status === 'CLOSED' ||
        status === 'ARCHIVED' ||
        phase === 'SEASON_ENDED' ||
        phase === 'TOURNAMENT_COMPLETED'
    ) {
        return NAV_PHASE_GROUPS.SEASON_ENDED;
    }

    // Live auction ALWAYS takes highest operational priority over simultaneous trading flags
    if (isAuctionLive || phase === 'AUCTION_STARTED') {
        return NAV_PHASE_GROUPS.AUCTION;
    }

    if (phase === 'RETENTION_STARTED' || phase === 'RETENTION_ENDED') {
        return NAV_PHASE_GROUPS.RETENTION;
    }

    if (phase === 'AUCTION_ENDED' || phase === 'TOURNAMENT_UPCOMING') {
        return isTradingOpen ? NAV_PHASE_GROUPS.TRADING : NAV_PHASE_GROUPS.IPL_RUNNING;
    }

    if (phase === 'TOURNAMENT_IN_PROGRESS' || phase === 'TOURNAMENT_LIVE' || status === 'RUNNING') {
        return isTradingOpen ? NAV_PHASE_GROUPS.TRADING : NAV_PHASE_GROUPS.IPL_RUNNING;
    }

    if (status === 'ACTIVE') {
        return NAV_PHASE_GROUPS.AUCTION;
    }

    if (isTradingOpen) {
        return NAV_PHASE_GROUPS.TRADING;
    }

    // Default safe pre-auction / not-started view
    return NAV_PHASE_GROUPS.RETENTION;
}

const PARTICIPANT_PRIMARY_PATHS_BY_PHASE = {
    [NAV_PHASE_GROUPS.RETENTION]: ['/dashboard', '/retention', '/teams', '/players', '/rules'],
    [NAV_PHASE_GROUPS.AUCTION]: ['/dashboard', '/auction', '/teams', '/players', '/rules'],
    [NAV_PHASE_GROUPS.TRADING]: ['/dashboard', '/trade', '/teams', '/players', '/auction'],
    [NAV_PHASE_GROUPS.IPL_RUNNING]: ['/dashboard', '/select-playing-xi', '/match-centre', '/points-table', '/teams'],
    [NAV_PHASE_GROUPS.SEASON_ENDED]: ['/dashboard', '/points-table', '/teams', '/player-points', '/match-centre']
};

const PARTICIPANT_FALLBACK_ORDER = [
    '/dashboard',
    '/teams',
    '/players',
    '/match-centre',
    '/points-table',
    '/rules',
    '/auction',
    '/player-points',
    '/tournaments'
];

/**
 * Splits permitted participant nav items into <= 5 primary bottom-bar routes and
 * puts every remaining permitted route into `moreItems`.
 */
export function resolveParticipantMobileNav({
    navItems = [],
    seasonPhase = null,
    seasonStatus = null,
    isTradingOpen = false,
    isAuctionLive = false,
    isReadOnly = false
} = {}) {
    const visibleItems = (navItems || []).filter((item) => item && !item.hidden);
    const byPath = new Map(visibleItems.map((item) => [item.path, item]));
    const phaseGroup = resolveNavigationPhase({
        seasonPhase,
        seasonStatus,
        isTradingOpen,
        isAuctionLive,
        isReadOnly
    });

    const preferredPaths =
        PARTICIPANT_PRIMARY_PATHS_BY_PHASE[phaseGroup] ||
        PARTICIPANT_PRIMARY_PATHS_BY_PHASE[NAV_PHASE_GROUPS.IPL_RUNNING];

    const primaryPaths = [];
    for (const p of preferredPaths) {
        if (byPath.has(p) && !primaryPaths.includes(p)) {
            primaryPaths.push(p);
        }
    }

    // Fill up to 5 slots from permitted fallback order if a phase item is hidden by role (e.g. spectator)
    for (const p of PARTICIPANT_FALLBACK_ORDER) {
        if (primaryPaths.length >= 5) break;
        if (byPath.has(p) && !primaryPaths.includes(p)) {
            primaryPaths.push(p);
        }
    }

    const primarySet = new Set(primaryPaths);
    const primaryItems = primaryPaths
        .map((p) => {
            const item = byPath.get(p);
            return {
                ...item,
                shortLabel: PARTICIPANT_SHORT_LABELS[p] || item.name
            };
        })
        .slice(0, 5);

    const moreItems = visibleItems.filter((item) => !primarySet.has(item.path));

    return {
        phaseGroup,
        primaryItems,
        moreItems
    };
}

export function isRouteInList(pathname, items = []) {
    const current = String(pathname || '');
    return items.some((item) => {
        const target = item.path || item.to;
        if (!target) return false;
        if (typeof item.isActive === 'function') return Boolean(item.isActive(current));
        if (target === '/admin') return current === '/admin';
        return current === target || current.startsWith(`${target}/`);
    });
}

/**
 * Returns <= 5 primary routes for the Admin portal mobile bottom navigation bar
 * based on whether a season is selected and its authoritative lifecycle phase.
 */
export function resolveAdminMobileNavPaths({
    hasSelectedSeason = false,
    seasonPhase = null,
    seasonStatus = null,
    isAuctionLive = false,
    isReadOnly = false
} = {}) {
    if (!hasSelectedSeason) {
        return ['/admin', '/admin/tournaments', '/admin/players', '/admin/users', '/admin/settings'];
    }

    const phaseGroup = resolveNavigationPhase({
        seasonPhase,
        seasonStatus,
        isTradingOpen: false,
        isAuctionLive,
        isReadOnly
    });

    switch (phaseGroup) {
        case NAV_PHASE_GROUPS.RETENTION:
            return ['/admin', '/admin/retention', '/admin/teams', '/admin/players', '/admin/auction'];
        case NAV_PHASE_GROUPS.AUCTION:
            return ['/admin', '/admin/auction', '/admin/teams', '/admin/retention', '/admin/trades'];
        case NAV_PHASE_GROUPS.TRADING:
            return ['/admin', '/admin/trades', '/admin/teams', '/admin/auction', '/admin/schedule'];
        case NAV_PHASE_GROUPS.SEASON_ENDED:
            return ['/admin', '/admin/points', '/admin/teams', '/admin/schedule', '/admin/logs'];
        case NAV_PHASE_GROUPS.IPL_RUNNING:
        default:
            return ['/admin', '/admin/points', '/admin/schedule', '/admin/teams', '/admin/trades'];
    }
}
