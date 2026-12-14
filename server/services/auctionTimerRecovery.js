import AuctionState from '../models/AuctionState.js';
import SeasonAuctionState from '../models/SeasonAuctionState.js';
import Season from '../models/Season.js';
import {
    hasActiveTimer,
    processExpiredAuctionTimers,
    updateAuctionTimer
} from '../socketHandler.js';

function isSeasonReadOnlyOrEnded(seasonDoc) {
    if (!seasonDoc) return false;
    return Boolean(
        seasonDoc.status === 'CLOSED' ||
        seasonDoc.status === 'ARCHIVED' ||
        seasonDoc.seasonPhase === 'SEASON_ENDED'
    );
}

function resolveRecoverableTimer(state, seasonDoc) {
    if (!state || isSeasonReadOnlyOrEnded(seasonDoc)) {
        return null;
    }
    // Pending RTM stage with an authoritative decision deadline is recovered as RTM_DECISION
    if (state.rtmState?.active) {
        if (state.rtmState?.decisionEndsAt) {
            return { kind: 'RTM_DECISION', deadline: new Date(state.rtmState.decisionEndsAt) };
        }
        return null;
    }
    // Preserve paused states without scheduling automatic countdowns
    if (
        state.status === 'PAUSED' ||
        state.setState?.status === 'PAUSED_BIDDING' ||
        state.setState?.status === 'PAUSED_TRANSITION'
    ) {
        return null;
    }
    if (state.status === 'ACTIVE' && state.currentPlayer && state.timerEndsAt) {
        return { kind: 'BIDDING', deadline: new Date(state.timerEndsAt) };
    }
    if (
        state.automationMode === 'AUTO_SET' &&
        state.setState?.active &&
        state.setState?.status === 'TRANSITION' &&
        state.setState?.transitionEndsAt
    ) {
        return { kind: 'TRANSITION', deadline: new Date(state.setState.transitionEndsAt) };
    }
    return null;
}

/**
 * Restores active bidding AND set-transition timers on server restart for both Legacy Season 1
 * and all isolated Season 2+ / multi-tournament SeasonAuctionState records.
 * - Preserves persisted timerEndsAt and transitionEndsAt deadlines (never extends timers).
 * - Skips PAUSED bidding, PAUSED transition, pending RTM states, and ended/read-only seasons.
 * - Prevents duplicate timer registration and duplicate resolution/nomination.
 */
export async function restoreAuctionTimers(deps = {}) {
    const AuctionStateModel = deps.AuctionState || AuctionState;
    const SeasonAuctionStateModel = deps.SeasonAuctionState || SeasonAuctionState;
    const SeasonModel = deps.Season || Season;
    const updateTimerFn = deps.updateAuctionTimer || updateAuctionTimer;
    const hasTimerFn = deps.hasActiveTimer || hasActiveTimer;
    const processExpiredFn = deps.processExpiredAuctionTimers || processExpiredAuctionTimers;
    const now = deps.now ? new Date(deps.now) : new Date();
    const resolveElapsed = deps.resolveElapsed !== false;

    const restored = [];
    let skippedCount = 0;

    try {
        const activeFilter = {
            $or: [
                { status: 'ACTIVE' },
                { 'rtmState.active': true },
                { automationMode: 'AUTO_SET', 'setState.active': true, 'setState.status': 'TRANSITION' }
            ]
        };

        // 1. Legacy Season 1 active bidding or active transition recovery
        const legacyState = await AuctionStateModel.findOne(activeFilter);
        if (legacyState) {
            const legacySeason = await SeasonModel.findOne({ isDefaultLegacy: true });
            const recoverable = resolveRecoverableTimer(legacyState, legacySeason);

            if (!recoverable) {
                skippedCount += 1;
            } else {
                const roomName = legacySeason ? `season:${legacySeason._id}` : 'tournament:season1';
                const targetSeasonId = legacySeason ? legacySeason._id : null;
                if (hasTimerFn(roomName)) {
                    skippedCount += 1;
                } else {
                    updateTimerFn(recoverable.deadline, roomName, targetSeasonId, { kind: recoverable.kind });
                    const expired = recoverable.deadline <= now;
                    restored.push({
                        type: 'LEGACY',
                        kind: recoverable.kind,
                        roomName,
                        seasonId: targetSeasonId ? String(targetSeasonId) : null,
                        timerEndsAt: recoverable.deadline,
                        expired
                    });
                }
            }
        }

        // 2. Season 2+ and multi-tournament active bidding or transition recovery
        const activeSeasonStates = await SeasonAuctionStateModel.find(activeFilter);
        const candidateStates = Array.isArray(activeSeasonStates) ? activeSeasonStates : [];

        const seasonIds = Array.from(
            new Set(
                candidateStates
                    .map((s) => (s?.seasonId ? String(s.seasonId) : null))
                    .filter(Boolean)
            )
        );

        const seasonDocs = seasonIds.length > 0
            ? await SeasonModel.find({ _id: { $in: seasonIds } })
            : [];
        const seasonById = new Map((Array.isArray(seasonDocs) ? seasonDocs : []).map((doc) => [String(doc._id), doc]));

        for (const state of candidateStates) {
            const sId = state?.seasonId ? String(state.seasonId) : null;
            const seasonDoc = sId ? seasonById.get(sId) : null;
            const recoverable = seasonDoc ? resolveRecoverableTimer(state, seasonDoc) : null;

            if (!recoverable) {
                skippedCount += 1;
                continue;
            }

            const roomName = `season:${sId}`;
            if (hasTimerFn(roomName)) {
                skippedCount += 1;
                continue;
            }

            updateTimerFn(recoverable.deadline, roomName, state.seasonId, { kind: recoverable.kind });
            const expired = recoverable.deadline <= now;
            restored.push({
                type: 'SEASON',
                kind: recoverable.kind,
                roomName,
                seasonId: sId,
                timerEndsAt: recoverable.deadline,
                expired
            });
        }

        // 3. Immediately process already-elapsed timers safely (atomic DB state claim + tx)
        const hasExpired = restored.some((entry) => entry.expired);
        if (resolveElapsed && hasExpired) {
            await processExpiredFn({
                now,
                ...(deps.resolveAuctionTurn ? { resolveAuctionTurn: deps.resolveAuctionTurn } : {}),
                ...(deps.advanceSetAfterTransition ? { advanceSetAfterTransition: deps.advanceSetAfterTransition } : {}),
                ...(deps.resolveExpiredRtmDecision ? { resolveExpiredRtmDecision: deps.resolveExpiredRtmDecision } : {})
            });
        }

        return { restored, skippedCount };
    } catch (err) {
        console.error('Failed to restore auction timers:', err);
        return { restored, skippedCount, error: err };
    }
}
