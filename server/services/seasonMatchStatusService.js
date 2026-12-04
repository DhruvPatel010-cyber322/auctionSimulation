import { fetchLivePointsApi } from '../config/livePointsApi.js';
import { SEASON_PHASES } from '../utils/tournamentPolicy.js';

export const PHASE_LABELS = {
    [SEASON_PHASES.NOT_STARTED]: 'Not Started',
    [SEASON_PHASES.RETENTION_STARTED]: 'Retention Started',
    [SEASON_PHASES.RETENTION_ENDED]: 'Retention Ended',
    [SEASON_PHASES.AUCTION_STARTED]: 'Auction Started',
    [SEASON_PHASES.AUCTION_ENDED]: 'Auction Ended',
    [SEASON_PHASES.TOURNAMENT_UPCOMING]: 'Tournament Upcoming',
    [SEASON_PHASES.TOURNAMENT_IN_PROGRESS]: 'Tournament In Progress',
    [SEASON_PHASES.TOURNAMENT_COMPLETED]: 'Tournament Completed',
    [SEASON_PHASES.SEASON_ENDED]: 'Season Ended'
};

export const USER_ACTION_BY_STATUS_KEY = {
    NOT_STARTED: { key: 'VIEW_INFO', label: 'View Season Information', readOnly: false },
    RETENTION_STARTED: { key: 'ENTER_SEASON', label: 'Enter Season', readOnly: false },
    RETENTION_ENDED: { key: 'VIEW_RETENTION_RESULTS', label: 'View Retention Results', readOnly: false },
    AUCTION_STARTED: { key: 'ENTER_SEASON', label: 'Enter Season', readOnly: false },
    AUCTION_ENDED: { key: 'VIEW_AUCTION_RESULTS', label: 'View Auction Results and Squads', readOnly: false },
    TOURNAMENT_UPCOMING: { key: 'ENTER_SEASON', label: 'Enter Season', readOnly: false },
    TOURNAMENT_IN_PROGRESS: { key: 'ENTER_SEASON', label: 'Enter Season', readOnly: false },
    TOURNAMENT_LIVE: { key: 'ENTER_SEASON', label: 'Enter Season', readOnly: false },
    TOURNAMENT_COMPLETED: { key: 'VIEW_TOURNAMENT_RESULTS', label: 'View Tournament Results', readOnly: false },
    SEASON_ENDED: { key: 'VIEW_HISTORY', label: 'View History', readOnly: true }
};

const DEFAULT_MATCH_WINDOW_MS = (4 * 60 + 30) * 60 * 1000;

/**
 * Normalizes an individual match payload returned by the external IPL API into one of:
 * UPCOMING | LIVE | COMPLETED | POSTPONED | ABANDONED
 */
export function normalizeExternalMatchState(match, now = new Date()) {
    if (!match || typeof match !== 'object') return 'UPCOMING';

    const rawStatus = String(
        match.status ?? match.match_status ?? match.MatchStatus ?? match.state ?? ''
    )
        .trim()
        .toLowerCase();

    if (rawStatus.includes('abandon') || rawStatus.includes('no result') || rawStatus.includes('cancel')) {
        return 'ABANDONED';
    }
    if (rawStatus.includes('postpon') || rawStatus.includes('delay') || rawStatus.includes('reschedul')) {
        return 'POSTPONED';
    }
    if (
        rawStatus === 'live' ||
        rawStatus.includes('in progress') ||
        rawStatus.includes('in_progress') ||
        rawStatus.includes('ongoing') ||
        match.is_live === true ||
        match.isLive === true
    ) {
        return 'LIVE';
    }
    if (
        rawStatus === 'completed' ||
        rawStatus === 'complete' ||
        rawStatus.includes('finished') ||
        rawStatus.includes('ended') ||
        rawStatus.includes('result') ||
        match.is_completed === true
    ) {
        return 'COMPLETED';
    }
    if (
        rawStatus === 'upcoming' ||
        rawStatus.includes('scheduled') ||
        rawStatus.includes('fixture')
    ) {
        // Explicit upcoming still checks if external API only provides static Upcoming before start_time;
        // if start_time is provided alongside generic Upcoming, respect explicit non-live start_time check only when status wasn't explicit
        if (match.status_explicit === true) return 'UPCOMING';
    }

    const startRaw = match.start_time || match.startTime || match.MATCH_COMMENCE_START_DATE;
    if (startRaw) {
        const start = new Date(startRaw);
        if (!Number.isNaN(start.getTime())) {
            const endRaw = match.end_time || match.endTime;
            const end = endRaw && !Number.isNaN(new Date(endRaw).getTime())
                ? new Date(endRaw)
                : new Date(start.getTime() + DEFAULT_MATCH_WINDOW_MS);

            if (now < start) return 'UPCOMING';
            if (now <= end) return 'LIVE';
            return 'COMPLETED';
        }
    }

    return 'UPCOMING';
}

function extractMatchesArray(payload) {
    if (!payload) return [];
    if (Array.isArray(payload)) return payload;
    if (Array.isArray(payload.matches)) return payload.matches;
    if (Array.isArray(payload.data)) return payload.data;
    if (payload.match_id || payload.MatchID || payload.match_name || payload.start_time) {
        return [payload];
    }
    return [];
}

function isMatchRelevantToTournament(match, tournament) {
    if (!tournament) return true;

    const startRaw = match.start_time || match.startTime || match.MATCH_COMMENCE_START_DATE;
    const tourStart = tournament.schedules?.tournamentStartAt ? new Date(tournament.schedules.tournamentStartAt) : null;
    const tourEnd = tournament.schedules?.tournamentEndAt ? new Date(tournament.schedules.tournamentEndAt) : null;

    if (match.tournamentId && String(match.tournamentId) !== String(tournament._id)) {
        return false;
    }

    if (match.season !== undefined && match.season !== null) {
        if (Number(match.season) !== Number(tournament.season || 1)) {
            return false;
        }
    }

    if (startRaw && (tourStart || tourEnd)) {
        const matchDate = new Date(startRaw);
        if (!Number.isNaN(matchDate.getTime())) {
            if (tourStart && !Number.isNaN(tourStart.getTime()) && matchDate < tourStart) {
                return false;
            }
            if (tourEnd && !Number.isNaN(tourEnd.getTime()) && matchDate > tourEnd) {
                return false;
            }
        }
    }

    return true;
}

/**
 * Queries the external IPL match API WITHOUT mutating fantasy points or closing tournaments.
 * Never produces false LIVE status when API is unreachable or fails.
 */
export async function detectAutomaticIplMatchStatus(tournament = null, deps = {}) {
    const now = deps.now ? new Date(deps.now) : new Date();
    const fetchMatchFn =
        deps.fetchExternalMatches ||
        (async () => {
            const res = await fetchLivePointsApi('/match');
            if (!res.ok) {
                throw new Error(`External IPL match API responded with HTTP ${res.status}`);
            }
            return res.json();
        });

    try {
        const rawPayload = await fetchMatchFn(tournament);
        const allMatches = extractMatchesArray(rawPayload);
        const relevant = allMatches.filter(m => isMatchRelevantToTournament(m, tournament));

        const counts = {
            upcoming: 0,
            live: 0,
            completed: 0,
            postponed: 0,
            abandoned: 0,
            total: relevant.length
        };

        const liveMatches = [];
        const normalizedMatches = relevant.map(m => {
            const state = normalizeExternalMatchState(m, now);
            counts[state.toLowerCase()] += 1;
            const summary = {
                matchId: m.match_id ?? m.MatchID ?? null,
                matchName: m.match_name ?? m.MatchName ?? 'Match',
                startTime: m.start_time ?? m.startTime ?? m.MATCH_COMMENCE_START_DATE ?? null,
                rawStatus: m.status ?? m.match_status ?? m.MatchStatus ?? null,
                normalizedStatus: state
            };
            if (state === 'LIVE') liveMatches.push(summary);
            return summary;
        });

        let derivedMatchStatus = 'UPCOMING';
        if (counts.live > 0) {
            derivedMatchStatus = 'TOURNAMENT LIVE';
        } else if (counts.total > 0 && counts.upcoming === 0 && counts.postponed === 0) {
            derivedMatchStatus = 'TOURNAMENT COMPLETED';
        } else if (counts.completed > 0 || counts.postponed > 0 || counts.abandoned > 0) {
            derivedMatchStatus = 'TOURNAMENT IN PROGRESS';
        } else {
            derivedMatchStatus = 'TOURNAMENT UPCOMING';
        }

        return {
            available: true,
            unavailableReason: null,
            derivedMatchStatus,
            counts,
            liveMatches,
            matches: normalizedMatches.slice(0, 20),
            checkedAt: now.toISOString()
        };
    } catch (err) {
        return {
            available: false,
            unavailableReason: err?.message || 'External IPL match API is currently unavailable.',
            derivedMatchStatus: 'STATUS_UNAVAILABLE',
            counts: {
                upcoming: 0,
                live: 0,
                completed: 0,
                postponed: 0,
                abandoned: 0,
                total: 0
            },
            liveMatches: [],
            matches: [],
            checkedAt: now.toISOString()
        };
    }
}

/**
 * Infers baseline seasonPhase safely for legacy Season 1/2 documents created before `seasonPhase` existed.
 */
export function resolveStoredSeasonPhase(tournament) {
    if (!tournament) return SEASON_PHASES.NOT_STARTED;
    if (tournament.seasonPhase && PHASE_LABELS[tournament.seasonPhase]) {
        // Keep status/phase synchronized if legacy closure updated status directly
        if (
            (tournament.status === 'CLOSED' || tournament.status === 'ARCHIVED') &&
            tournament.seasonPhase !== SEASON_PHASES.SEASON_ENDED
        ) {
            return SEASON_PHASES.SEASON_ENDED;
        }
        return tournament.seasonPhase;
    }

    switch (tournament.status) {
        case 'CLOSED':
        case 'ARCHIVED':
            return SEASON_PHASES.SEASON_ENDED;
        case 'RUNNING':
            return SEASON_PHASES.TOURNAMENT_IN_PROGRESS;
        case 'ACTIVE':
            return SEASON_PHASES.AUCTION_STARTED;
        case 'OPEN':
        default:
            return tournament.retentionLocked
                ? SEASON_PHASES.RETENTION_ENDED
                : SEASON_PHASES.NOT_STARTED;
    }
}

/**
 * Combines Admin-controlled Season Phase, Technical Lifecycle Status, and Automatic IPL Match Status
 * without allowing match API failures or outcomes to close/reopen tournaments automatically.
 */
export function computeEffectiveDisplayStatus(tournament, autoMatchStatus = null) {
    const phase = resolveStoredSeasonPhase(tournament);
    const lifecycleStatus = tournament?.status || 'OPEN';
    const isReadOnly =
        lifecycleStatus === 'CLOSED' ||
        lifecycleStatus === 'ARCHIVED' ||
        phase === SEASON_PHASES.SEASON_ENDED;

    if (isReadOnly) {
        return {
            phase: SEASON_PHASES.SEASON_ENDED,
            lifecycleStatus,
            displayKey: 'SEASON_ENDED',
            displayLabel: 'Season Ended',
            isLive: false,
            isReadOnly: true,
            matchApiUnavailable: false,
            recommendedAction: USER_ACTION_BY_STATUS_KEY.SEASON_ENDED
        };
    }

    const inTournamentPhase =
        phase === SEASON_PHASES.TOURNAMENT_UPCOMING ||
        phase === SEASON_PHASES.TOURNAMENT_IN_PROGRESS ||
        phase === SEASON_PHASES.TOURNAMENT_COMPLETED ||
        lifecycleStatus === 'RUNNING';

    if (inTournamentPhase && autoMatchStatus?.available) {
        if (autoMatchStatus.derivedMatchStatus === 'TOURNAMENT LIVE') {
            return {
                phase,
                lifecycleStatus,
                displayKey: 'TOURNAMENT_LIVE',
                displayLabel: 'Tournament Live',
                isLive: true,
                isReadOnly: false,
                matchApiUnavailable: false,
                recommendedAction: USER_ACTION_BY_STATUS_KEY.TOURNAMENT_LIVE
            };
        }
        if (autoMatchStatus.derivedMatchStatus === 'TOURNAMENT COMPLETED' && autoMatchStatus.counts?.total > 0) {
            return {
                phase,
                lifecycleStatus,
                displayKey: 'TOURNAMENT_COMPLETED',
                displayLabel: 'Tournament Completed',
                isLive: false,
                isReadOnly: false,
                matchApiUnavailable: false,
                recommendedAction: USER_ACTION_BY_STATUS_KEY.TOURNAMENT_COMPLETED
            };
        }
        if (autoMatchStatus.derivedMatchStatus === 'TOURNAMENT IN PROGRESS') {
            return {
                phase,
                lifecycleStatus,
                displayKey: 'TOURNAMENT_IN_PROGRESS',
                displayLabel: 'Tournament In Progress',
                isLive: false,
                isReadOnly: false,
                matchApiUnavailable: false,
                recommendedAction: USER_ACTION_BY_STATUS_KEY.TOURNAMENT_IN_PROGRESS
            };
        }
    }

    const label = PHASE_LABELS[phase] || 'Not Started';
    return {
        phase,
        lifecycleStatus,
        displayKey: phase,
        displayLabel: label,
        isLive: false,
        isReadOnly: false,
        matchApiUnavailable: Boolean(inTournamentPhase && autoMatchStatus && !autoMatchStatus.available),
        recommendedAction: USER_ACTION_BY_STATUS_KEY[phase] || USER_ACTION_BY_STATUS_KEY.NOT_STARTED
    };
}
