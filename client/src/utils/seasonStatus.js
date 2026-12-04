export const SEASON_PHASE_META = {
    NOT_STARTED: {
        label: 'Not Started',
        badgeClass: 'bg-slate-500/15 text-slate-300 border-slate-500/30',
        lightBadgeClass: 'bg-slate-100 text-slate-700 border-slate-300'
    },
    RETENTION_STARTED: {
        label: 'Retention Started',
        badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
        lightBadgeClass: 'bg-amber-50 text-amber-700 border-amber-200'
    },
    RETENTION_ENDED: {
        label: 'Retention Ended',
        badgeClass: 'bg-amber-600/15 text-amber-200 border-amber-500/30',
        lightBadgeClass: 'bg-amber-100 text-amber-800 border-amber-300'
    },
    AUCTION_STARTED: {
        label: 'Auction Started',
        badgeClass: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
        lightBadgeClass: 'bg-blue-50 text-blue-700 border-blue-200'
    },
    AUCTION_ENDED: {
        label: 'Auction Ended',
        badgeClass: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
        lightBadgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200'
    },
    TOURNAMENT_UPCOMING: {
        label: 'Tournament Upcoming',
        badgeClass: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
        lightBadgeClass: 'bg-cyan-50 text-cyan-700 border-cyan-200'
    },
    TOURNAMENT_IN_PROGRESS: {
        label: 'Tournament In Progress',
        badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
        lightBadgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200'
    },
    TOURNAMENT_LIVE: {
        label: 'Tournament Live',
        badgeClass: 'bg-red-500/20 text-red-300 border-red-500/40',
        lightBadgeClass: 'bg-red-50 text-red-700 border-red-200'
    },
    TOURNAMENT_COMPLETED: {
        label: 'Tournament Completed',
        badgeClass: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
        lightBadgeClass: 'bg-purple-50 text-purple-700 border-purple-200'
    },
    SEASON_ENDED: {
        label: 'Season Ended',
        badgeClass: 'bg-gray-600/20 text-gray-300 border-gray-500/30',
        lightBadgeClass: 'bg-gray-100 text-gray-700 border-gray-300'
    }
};

export const LIFECYCLE_BADGE_CLASSES = {
    OPEN: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
    ACTIVE: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
    RUNNING: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    CLOSED: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
    ARCHIVED: 'bg-gray-500/15 text-gray-400 border-gray-500/30'
};

export function getSeasonPhaseMeta(key) {
    return SEASON_PHASE_META[key] || {
        label: key || 'Unknown',
        badgeClass: 'bg-gray-500/15 text-gray-300 border-gray-500/30',
        lightBadgeClass: 'bg-gray-100 text-gray-700 border-gray-300'
    };
}

export function formatDateTimeInput(val) {
    if (!val) return '';
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatDisplayDate(val) {
    if (!val) return '—';
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}
