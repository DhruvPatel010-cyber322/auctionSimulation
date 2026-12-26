import mongoose from 'mongoose';
import { getIO, updateAuctionTimer } from '../socketHandler.js';
import {
    getSeasonContext,
    hydrateSeasonPlayer,
    resolveControllerContext,
    SEASON_PLAYER_POPULATE
} from '../utils/seasonContext.js';
import {
    assertTournamentWritable,
    TOURNAMENT_OPERATIONS
} from '../utils/tournamentPolicy.js';
import {
    AcquisitionError,
    resolveAcquisitionConfig,
    resolveTransitionDurationSeconds,
    resolveRtmDecisionDurationSeconds,
    validateSetTimingInput
} from '../utils/acquisitionConfig.js';
import { getEffectivePlayerSet, getSetName } from '../utils/playerSets.js';
import { resolveTeamLogo } from '../data/teams.js';

function attachSession(query, session) {
    if (session && query && typeof query.session === 'function') {
        return query.session(session);
    }
    return query;
}

async function fetchPopulatedAuctionStateById(AuctionStateModel, ctx, id) {
    return ctx?.isSeasonOne
        ? AuctionStateModel.findById(id).populate('currentPlayer')
        : AuctionStateModel.findById(id).populate({ path: 'currentPlayer', populate: SEASON_PLAYER_POPULATE });
}

export async function fetchScopedPlayers(ctx, session = null) {
    const { Player } = ctx.models;
    let query = Player.find({ ...(ctx?.scopeFilter || {}) });
    query = attachSession(query, session);
    if (!ctx?.isSeasonOne && query && typeof query.populate === 'function') {
        query = query.populate(
            SEASON_PLAYER_POPULATE.map((p) => ({
                ...p,
                options: { ...(p.options || {}), session: null }
            }))
        );
    }
    const docs = await query;
    return Array.isArray(docs) ? docs : [];
}

export function isPlayerEligibleForAuction(doc) {
    if (!doc) return false;
    if (doc.status !== 'AVAILABLE') return false;
    if (doc.auctionEligible === false) return false;
    if (doc.reservedForReplacementId) return false;
    return true;
}

/**
 * Computes live per-set availability & outcomes for the active season.
 * Preserves existing set numbers and natural numeric ordering.
 */
export async function computeSetsSummary(ctx, existingPlayers = null, session = null) {
    const players = Array.isArray(existingPlayers)
        ? existingPlayers
        : await fetchScopedPlayers(ctx, session);

    const bySet = new Map();
    for (const doc of players) {
        const setNum = getEffectivePlayerSet(ctx, doc);
        if (!bySet.has(setNum)) {
            bySet.set(setNum, {
                setNumber: setNum,
                setName: getSetName(setNum),
                totalPlayers: 0,
                availableCount: 0,
                soldCount: 0,
                unsoldCount: 0,
                retainedCount: 0,
                liveCount: 0,
                isCompleted: false
            });
        }
        const entry = bySet.get(setNum);
        entry.totalPlayers += 1;
        if (doc.status === 'RETAINED' || doc.isRetained) {
            entry.retainedCount += 1;
        } else if (doc.status === 'SOLD') {
            entry.soldCount += 1;
        } else if (doc.status === 'UNSOLD') {
            entry.unsoldCount += 1;
        } else if (doc.status === 'LIVE') {
            entry.liveCount += 1;
        } else if (isPlayerEligibleForAuction(doc)) {
            entry.availableCount += 1;
        }
    }

    const sorted = Array.from(bySet.values()).sort((a, b) => a.setNumber - b.setNumber);
    for (const s of sorted) {
        s.isCompleted = s.availableCount === 0 && s.liveCount === 0 && s.totalPlayers > 0;
    }
    return sorted;
}

/**
 * Finds eligible AVAILABLE players inside a target set, excluding already-processed IDs.
 */
export async function findEligiblePlayersInSet(ctx, setNumber, excludedIds = [], session = null, preloadedPlayers = null) {
    const excluded = new Set((excludedIds || []).map((id) => String(id)));
    const players = Array.isArray(preloadedPlayers)
        ? preloadedPlayers
        : await fetchScopedPlayers(ctx, session);

    return players.filter((doc) => {
        if (getEffectivePlayerSet(ctx, doc) !== Number(setNumber)) return false;
        if (!isPlayerEligibleForAuction(doc)) return false;
        if (excluded.has(String(doc._id))) return false;
        return true;
    });
}

/**
 * Picks next eligible AVAILABLE player, honoring target set when provided or lowest set otherwise.
 */
export async function pickNextAvailablePlayerInSet(ctx, targetSetNumber = null, excludedIds = [], session = null) {
    const players = await fetchScopedPlayers(ctx, session);
    const excluded = new Set((excludedIds || []).map((id) => String(id)));
    const eligible = players.filter((doc) => isPlayerEligibleForAuction(doc) && !excluded.has(String(doc._id)));

    if (eligible.length === 0) return { player: null, setNumber: null, totalRemainingInSet: 0 };

    let chosenSet = targetSetNumber !== null && targetSetNumber !== undefined ? Number(targetSetNumber) : null;
    if (chosenSet === null) {
        chosenSet = Math.min(...eligible.map((doc) => getEffectivePlayerSet(ctx, doc)));
    }

    const candidates = eligible.filter((doc) => getEffectivePlayerSet(ctx, doc) === chosenSet);
    if (candidates.length === 0) {
        return { player: null, setNumber: chosenSet, totalRemainingInSet: 0 };
    }

    const picked = candidates[Math.floor(Math.random() * candidates.length)];
    return {
        player: picked,
        setNumber: chosenSet,
        totalRemainingInSet: candidates.length
    };
}

/**
 * Builds the standardized auction + set automation payload shared by HTTP & Socket.IO sync.
 */
export async function buildAuctionPayload(state, teams, ctx = null, precomputedSetsSummary = null) {
    const stateObj = state?.toObject ? state.toObject() : { ...(state || {}) };
    if (stateObj.currentPlayer) {
        if (ctx && !ctx.isSeasonOne) {
            stateObj.currentPlayer = hydrateSeasonPlayer(stateObj.currentPlayer);
        } else if (stateObj.currentPlayer.toObject) {
            stateObj.currentPlayer = stateObj.currentPlayer.toObject();
        }
    }

    const standardizedTeams = (teams || []).map((t) => {
        const tObj = t.toObject ? t.toObject() : { ...t };
        const code = String(tObj.code || tObj.id || '').trim().toUpperCase();
        return {
            ...tObj,
            id: code || tObj.code,
            code: code || tObj.code,
            logo: resolveTeamLogo(code, tObj.logo),
            budget: tObj.remainingPurse
        };
    });

    // Attach authoritative Season 2+ Previous Fantasy Team info (never conflated with orgIPLTeam26)
    if (stateObj.currentPlayer) {
        const formerCode = !ctx?.isSeasonOne && stateObj.currentPlayer.formerTeamCode
            ? String(stateObj.currentPlayer.formerTeamCode).trim().toUpperCase()
            : null;
        if (formerCode) {
            const formerTeamMeta = standardizedTeams.find((t) => String(t.code || '').toUpperCase() === formerCode);
            stateObj.currentPlayer.previousFantasyTeam = {
                code: formerCode,
                name: formerTeamMeta?.name || formerCode,
                logo: formerTeamMeta?.logo || resolveTeamLogo(formerCode, null),
                formerSoldPrice: stateObj.currentPlayer.formerSoldPrice ?? null,
                rtmEligible: Boolean(stateObj.currentPlayer.rtmEligible),
                remainingRtmCards: formerTeamMeta?.remainingRtmCards ?? null
            };
        } else {
            stateObj.currentPlayer.previousFantasyTeam = null;
        }
    }

    if (
        stateObj.rtmState?.active &&
        !stateObj.rtmState.player?.name &&
        stateObj.currentPlayer &&
        stateObj.currentPlayer.name &&
        String(stateObj.rtmState.playerId || '') === String(stateObj.currentPlayer._id || '')
    ) {
        stateObj.rtmState = {
            ...stateObj.rtmState,
            player: stateObj.currentPlayer,
            serverTime: Date.now()
        };
    }

    let highestBidderObj = null;
    if (stateObj.highestBidder) {
        const upperBidder = String(stateObj.highestBidder).trim().toUpperCase();
        const bidderTeam = standardizedTeams.find((t) => String(t.code || '').toUpperCase() === upperBidder);
        highestBidderObj = bidderTeam
            ? { id: bidderTeam.code, name: bidderTeam.name, logo: bidderTeam.logo }
            : { id: stateObj.highestBidder, name: 'Unknown', logo: resolveTeamLogo(upperBidder, null) };
    }

    const activeSeasonDoc = ctx?.seasonDoc || ctx?.tournament || null;
    const tournamentStatus = activeSeasonDoc?.status || 'ACTIVE';
    const seasonPhase = activeSeasonDoc?.seasonPhase || 'NOT_STARTED';
    const isReadOnly =
        tournamentStatus === 'CLOSED' ||
        tournamentStatus === 'ARCHIVED' ||
        seasonPhase === 'SEASON_ENDED';

    const limits = resolveAcquisitionConfig(ctx, stateObj);
    const transitionDurationSeconds = resolveTransitionDurationSeconds(ctx, stateObj);
    const rtmDurationSeconds = resolveRtmDecisionDurationSeconds(ctx, stateObj);
    const rawSetState = stateObj.setState || {};
    const nowMs = Date.now();

    let timerVal = 0;
    if (stateObj.status === 'ACTIVE' && stateObj.timerEndsAt) {
        timerVal = Math.max(0, Math.ceil((new Date(stateObj.timerEndsAt) - nowMs) / 1000));
    } else if (stateObj.status === 'PAUSED' && stateObj.remainingTime != null) {
        timerVal = Math.max(0, Math.ceil(Number(stateObj.remainingTime) / 1000));
    } else if (stateObj.status === 'WAITING') {
        timerVal = limits.bidDuration;
    }

    let transitionTimer = 0;
    if (rawSetState.status === 'TRANSITION' && rawSetState.transitionEndsAt) {
        transitionTimer = Math.max(0, Math.ceil((new Date(rawSetState.transitionEndsAt) - nowMs) / 1000));
    } else if (rawSetState.status === 'PAUSED_TRANSITION' && rawSetState.remainingTransitionTime != null) {
        transitionTimer = Math.max(0, Math.ceil(Number(rawSetState.remainingTransitionTime) / 1000));
    }

    const setsSummary = precomputedSetsSummary || (ctx ? await computeSetsSummary(ctx) : []);
    const nextEligibleSet = setsSummary.find((s) => s.availableCount > 0) || null;

    return {
        ...stateObj,
        seasonId: ctx?.seasonId ? String(ctx.seasonId) : (stateObj.seasonId ? String(stateObj.seasonId) : null),
        tournamentId: ctx?.parentTournamentId ? String(ctx.parentTournamentId) : (stateObj.tournamentId ? String(stateObj.tournamentId) : null),
        seasonNumber: ctx?.seasonNumber ?? null,
        seasonName: activeSeasonDoc?.seasonName || (ctx?.seasonNumber ? `Season ${ctx.seasonNumber}` : null),
        seasonYear: activeSeasonDoc?.seasonYear ?? null,
        isDefaultLegacy: Boolean(activeSeasonDoc?.isDefaultLegacy || ctx?.isSeasonOne),
        retentionConfig: activeSeasonDoc?.retentionConfig || null,
        bidDuration: limits.bidDuration,
        transitionDurationSeconds,
        rtmDurationSeconds,
        lastSetTimingConfig: stateObj.lastSetTimingConfig || null,
        serverTime: nowMs,
        timer: timerVal,
        transitionTimer,
        auctionConfig: limits,
        bidVersion: Number(stateObj.bidVersion || 0),
        roundVersion: Number(stateObj.roundVersion || 0),
        resetGeneration: Number(stateObj.resetGeneration || 0),
        automationMode: stateObj.automationMode || 'MANUAL',
        pendingModeSwitch: stateObj.pendingModeSwitch || null,
        setState: {
            active: Boolean(rawSetState.active),
            status: rawSetState.status || 'IDLE',
            currentSetNumber: rawSetState.currentSetNumber ?? null,
            currentSetName: rawSetState.currentSetName ?? null,
            startedAt: rawSetState.startedAt || null,
            completedAt: rawSetState.completedAt || null,
            totalPlayersInSet: Number(rawSetState.totalPlayersInSet || 0),
            processedPlayersCount: Number(rawSetState.processedPlayersCount || 0),
            soldCount: Number(rawSetState.soldCount || 0),
            unsoldCount: Number(rawSetState.unsoldCount || 0),
            remainingPlayersCount: Number(rawSetState.remainingPlayersCount || 0),
            processedPlayerIds: rawSetState.processedPlayerIds || [],
            completedResults: rawSetState.completedResults || [],
            lastResult: rawSetState.lastResult || null,
            transitionEndsAt: rawSetState.transitionEndsAt || null,
            remainingTransitionTime: rawSetState.remainingTransitionTime ?? null,
            pausedFromPhase: rawSetState.pausedFromPhase || null,
            bidDurationSeconds: rawSetState.bidDurationSeconds ?? null,
            transitionDurationSeconds: rawSetState.transitionDurationSeconds ?? null,
            rtmDurationSeconds: rawSetState.rtmDurationSeconds ?? null
        },
        setsSummary,
        nextEligibleSet,
        tournamentStatus,
        seasonPhase,
        isReadOnly,
        highestBidder: highestBidderObj,
        teams: standardizedTeams,
        bidHistory: Array.isArray(stateObj.bidHistory) ? stateObj.bidHistory.slice(0, 100) : [],
        bidHistoryTotal: Array.isArray(stateObj.bidHistory) ? stateObj.bidHistory.length : 0
    };
}

/**
 * Ensures set progress is updated atomically inside the finishing sale/unsold/RTM transaction
 * and schedules the inter-player transition delay (or stops on set completion / manual stop).
 */
export async function recordPlayerCompletionAndMaybeStartTransition({
    state,
    ctx,
    resultSummary,
    session = null
}) {
    if (!state) return { phase: 'IDLE', transitionDeadline: null };

    if (!state.setState) {
        state.setState = {
            active: false,
            status: 'IDLE',
            processedPlayerIds: [],
            completedResults: []
        };
    }

    // Apply any deferred mode switch requested during active player auction / RTM
    if (state.pendingModeSwitch === 'MANUAL') {
        state.automationMode = 'MANUAL';
        state.pendingModeSwitch = null;
        state.setState.active = false;
        state.setState.status = 'STOPPED';
    } else if (state.pendingModeSwitch === 'AUTO_SET') {
        state.automationMode = 'AUTO_SET';
        state.pendingModeSwitch = null;
    }

    const summaryDoc = {
        playerId: resultSummary.playerId,
        playerName: resultSummary.playerName || 'Unknown Player',
        role: resultSummary.role || null,
        country: resultSummary.country || null,
        outcome: resultSummary.outcome,
        winningTeamCode: resultSummary.winningTeamCode || null,
        winningTeamName: resultSummary.winningTeamName || null,
        finalPrice: resultSummary.finalPrice ?? null,
        viaRtm: Boolean(resultSummary.viaRtm),
        completedAt: resultSummary.completedAt || new Date()
    };

    state.setState.lastResult = summaryDoc;
    state.timerEndsAt = null;
    state.remainingTime = null;

    if (state.setState.active && state.setState.currentSetNumber !== null && state.setState.currentSetNumber !== undefined) {
        const existingIds = Array.isArray(state.setState.processedPlayerIds) ? state.setState.processedPlayerIds : [];
        const existingSet = new Set(existingIds.map((id) => String(id)));

        if (!existingSet.has(String(summaryDoc.playerId))) {
            state.setState.processedPlayerIds = [...existingIds, summaryDoc.playerId];
            state.setState.completedResults = [...(state.setState.completedResults || []), summaryDoc];
        }

        const completedList = state.setState.completedResults || [];
        state.setState.processedPlayersCount = completedList.length;
        state.setState.soldCount = completedList.filter((r) => r.outcome === 'SOLD').length;
        state.setState.unsoldCount = completedList.filter((r) => r.outcome === 'UNSOLD').length;

        const remainingEligible = await findEligiblePlayersInSet(
            ctx,
            state.setState.currentSetNumber,
            state.setState.processedPlayerIds,
            session
        );
        state.setState.remainingPlayersCount = remainingEligible.length;

        if (state.automationMode === 'AUTO_SET') {
            if (remainingEligible.length === 0) {
                state.setState.active = false;
                state.setState.status = 'SET_COMPLETED';
                state.setState.completedAt = new Date();
                state.setState.transitionEndsAt = null;
                state.setState.remainingTransitionTime = null;
                state.setState.pausedFromPhase = null;
                return { phase: 'SET_COMPLETED', transitionDeadline: null };
            }

            const transitionSec = resolveTransitionDurationSeconds(ctx, state);
            const transitionDeadline = new Date(Date.now() + (transitionSec * 1000));
            state.transitionDurationSeconds = transitionSec;
            state.setState.status = 'TRANSITION';
            state.setState.transitionEndsAt = transitionDeadline;
            state.setState.remainingTransitionTime = null;
            state.setState.pausedFromPhase = null;
            return { phase: 'TRANSITION', transitionDeadline };
        }
    }

    // Manual mode or stopped progression: never enter automatic transition
    state.setState.transitionEndsAt = null;
    state.setState.remainingTransitionTime = null;
    state.setState.pausedFromPhase = null;
    if (!state.setState.active && state.setState.status !== 'SET_COMPLETED' && state.setState.status !== 'STOPPED') {
        state.setState.status = 'IDLE';
    }
    return { phase: state.setState.status, transitionDeadline: null };
}

/**
 * Starts an automatic set-based auction for either the specified setNumber or the next eligible set.
 */
export async function startSetAuction(ctx, options = {}, deps = {}) {
    const { AuctionState, Player, Team } = ctx.models;
    const targetSetNumber =
        options.setNumber !== undefined && options.setNumber !== null && options.setNumber !== ''
            ? Number(options.setNumber)
            : null;

    if (targetSetNumber !== null && (!Number.isInteger(targetSetNumber) || targetSetNumber < 0)) {
        throw new AcquisitionError('Invalid setNumber specified.', 400);
    }

    if (ctx.retentionSupported && !ctx.seasonDoc?.retentionLocked) {
        throw new AcquisitionError('Retention must be locked before starting the Season 2+ auction.', 409);
    }

    let state = await AuctionState.findOne(ctx.scopeFilter);
    if (!state) {
        const createPayload = { status: 'WAITING', timerEndsAt: null };
        if (!ctx.isSeasonOne) {
            createPayload.seasonId = ctx.seasonId;
            createPayload.tournamentId = ctx.parentTournamentId;
            createPayload.season = ctx.seasonNumber ?? ctx.season;
        }
        state = await AuctionState.create(createPayload);
    }

    if (state.rtmState?.active) {
        throw new AcquisitionError('Cannot start a set while an RTM decision is pending.', 409);
    }
    if ((state.status === 'ACTIVE' || state.status === 'PAUSED') && state.currentPlayer) {
        throw new AcquisitionError('An active or paused player auction is already in progress. Finish or resolve it before starting a set.', 409);
    }
    if (
        state.setState?.active &&
        ['ACTIVE_BIDDING', 'PAUSED_BIDDING', 'TRANSITION', 'PAUSED_TRANSITION', 'ADVANCING', 'RTM_PENDING'].includes(state.setState?.status)
    ) {
        throw new AcquisitionError('A set progression round or transition is already in progress. Stop or wait for the current set first.', 409);
    }

    const seasonDefaults = resolveAcquisitionConfig(ctx, state);
    const fallbackTimings = {
        bidDurationSeconds: state.lastSetTimingConfig?.bidDurationSeconds ?? seasonDefaults.bidDuration,
        transitionDurationSeconds: state.lastSetTimingConfig?.transitionDurationSeconds ?? resolveTransitionDurationSeconds(ctx, state),
        rtmDurationSeconds: state.lastSetTimingConfig?.rtmDurationSeconds ?? resolveRtmDecisionDurationSeconds(ctx, state)
    };
    const setTimings = validateSetTimingInput({
        bidDurationSeconds: options.bidDurationSeconds ?? options.bidDuration,
        transitionDurationSeconds: options.transitionDurationSeconds ?? options.transitionDuration,
        rtmDurationSeconds: options.rtmDurationSeconds ?? options.rtmDecisionDuration
    }, fallbackTimings);

    const prevSetStatus = state.setState?.status || 'IDLE';
    let claimedStart = false;
    if (typeof AuctionState.findOneAndUpdate === 'function' && state._id) {
        const claimedDoc = await AuctionState.findOneAndUpdate(
            {
                _id: state._id,
                'rtmState.active': { $ne: true },
                status: { $nin: ['ACTIVE', 'PAUSED', 'RESOLVING'] },
                'setState.status': { $nin: ['ACTIVE_BIDDING', 'PAUSED_BIDDING', 'TRANSITION', 'PAUSED_TRANSITION', 'ADVANCING', 'RTM_PENDING'] }
            },
            { $set: { 'setState.status': 'ADVANCING' } },
            { new: true }
        );
        if (!claimedDoc) {
            throw new AcquisitionError('Another set start or active round is already in progress.', 409);
        }
        state = claimedDoc;
        claimedStart = true;
    }

    let firstPlayer = null;
    let resolvedSetNumber = null;
    let totalRemainingInSet = 0;

    try {
        // Clear any orphan LIVE flags only when no player auction is active/paused
        await Player.updateMany({ ...ctx.scopeFilter, status: 'LIVE' }, { $set: { status: 'AVAILABLE' } });

        const picked = await pickNextAvailablePlayerInSet(
            ctx,
            targetSetNumber,
            []
        );
        firstPlayer = picked.player;
        resolvedSetNumber = picked.setNumber;
        totalRemainingInSet = picked.totalRemainingInSet;

        if (!firstPlayer) {
            if (targetSetNumber !== null) {
                throw new AcquisitionError(
                    `No eligible available players remain in Set ${targetSetNumber} (${getSetName(targetSetNumber)}).`,
                    400
                );
            }
            throw new AcquisitionError('No eligible available players remain in any set.', 404);
        }
    } catch (err) {
        if (claimedStart && typeof AuctionState.updateOne === 'function') {
            await AuctionState.updateOne(
                { _id: state._id, 'setState.status': 'ADVANCING' },
                { $set: { 'setState.status': prevSetStatus === 'SET_COMPLETED' ? 'SET_COMPLETED' : 'IDLE' } }
            ).catch(() => {});
        }
        throw err;
    }

    const hydratedFirst = ctx.isSeasonOne ? firstPlayer : hydrateSeasonPlayer(firstPlayer);
    firstPlayer.status = 'LIVE';
    await firstPlayer.save();

    const bidDeadline = new Date(Date.now() + (setTimings.bidDurationSeconds * 1000));

    state.automationMode = 'AUTO_SET';
    state.pendingModeSwitch = null;
    state.bidDuration = setTimings.bidDurationSeconds;
    state.transitionDurationSeconds = setTimings.transitionDurationSeconds;
    state.rtmDurationSeconds = setTimings.rtmDurationSeconds;
    state.lastSetTimingConfig = {
        setNumber: resolvedSetNumber,
        bidDurationSeconds: setTimings.bidDurationSeconds,
        transitionDurationSeconds: setTimings.transitionDurationSeconds,
        rtmDurationSeconds: setTimings.rtmDurationSeconds
    };
    state.status = 'ACTIVE';
    state.currentPlayer = firstPlayer._id;
    state.currentBid = hydratedFirst.basePrice;
    state.highestBidder = null;
    state.bidHistory = [];
    state.bidVersion = 0;
    state.roundVersion = Number(state.roundVersion || 0) + 1;
    state.remainingTime = null;
    state.timerEndsAt = bidDeadline;
    if (state.rtmState) {
        state.rtmState.active = false;
        state.rtmState.phase = 'NONE';
        state.rtmState.processing = false;
        state.rtmState.decisionEndsAt = null;
        state.rtmState.winnerTeamCode = null;
    }
    state.setState = {
        active: true,
        status: 'ACTIVE_BIDDING',
        currentSetNumber: resolvedSetNumber,
        currentSetName: getSetName(resolvedSetNumber),
        startedAt: new Date(),
        completedAt: null,
        totalPlayersInSet: totalRemainingInSet,
        processedPlayersCount: 0,
        soldCount: 0,
        unsoldCount: 0,
        remainingPlayersCount: totalRemainingInSet,
        processedPlayerIds: [],
        completedResults: [],
        lastResult: {},
        transitionEndsAt: null,
        remainingTransitionTime: null,
        pausedFromPhase: null,
        bidDurationSeconds: setTimings.bidDurationSeconds,
        transitionDurationSeconds: setTimings.transitionDurationSeconds,
        rtmDurationSeconds: setTimings.rtmDurationSeconds
    };
    await state.save();

    const timerUpdater = deps.updateAuctionTimer || updateAuctionTimer;
    timerUpdater(bidDeadline, ctx.roomName, ctx.seasonId, { kind: 'BIDDING' });

    const fullState = await fetchPopulatedAuctionStateById(AuctionState, ctx, state._id);
    const teams = await Team.find(ctx.scopeFilter);
    const payload = await buildAuctionPayload(fullState, teams, ctx);

    const io = deps.io !== undefined ? deps.io : getIO();
    if (io) {
        io.to(ctx.roomName).emit('auctionStart', {
            seasonId: ctx.seasonId ? String(ctx.seasonId) : null,
            setNumber: resolvedSetNumber,
            setName: getSetName(resolvedSetNumber),
            currentPlayer: payload.currentPlayer,
            currentBid: fullState.currentBid,
            bidDuration: setTimings.bidDurationSeconds,
            timerEndsAt: bidDeadline
        });
        io.to(ctx.roomName).emit('auction:state', payload);
    }

    return payload;
}

/**
 * Advances automatically from TRANSITION delay to the next eligible player in the active set.
 * Uses an atomic TRANSITION -> ADVANCING guard inside a MongoDB transaction to guarantee
 * duplicate timer callbacks or crash-recovery runs never double-nominate.
 */
export async function advanceSetAfterTransition(
    triggeredByTimer = false,
    seasonIdParam = null,
    roomNameOverride = null,
    deps = {}
) {
    const mongooseLib = deps.mongoose || mongoose;
    const session = await mongooseLib.startSession();
    session.startTransaction();

    try {
        let ctx;
        if (seasonIdParam) {
            ctx = await getSeasonContext(seasonIdParam, deps);
            assertTournamentWritable(ctx.seasonDoc, TOURNAMENT_OPERATIONS.AUCTION_BID);
        } else {
            ctx = await resolveControllerContext({ user: {}, params: {}, body: {}, query: {} }, { allowLegacy: true }, deps);
        }

        const roomName = roomNameOverride || ctx.roomName;
        const { AuctionState, Player, Team } = ctx.models;
        const io = deps.io !== undefined ? deps.io : getIO();
        const timerUpdater = deps.updateAuctionTimer || updateAuctionTimer;

        const stateQuery = AuctionState.findOne(ctx.scopeFilter);
        const existingState = session && typeof stateQuery?.session === 'function'
            ? await stateQuery.session(session)
            : await stateQuery;

        if (!existingState) {
            await session.abortTransaction();
            return { advanced: false, reason: 'missing_state' };
        }
        if (
            deps.expectedResetGeneration != null &&
            Number(existingState.resetGeneration || 0) !== Number(deps.expectedResetGeneration)
        ) {
            await session.abortTransaction();
            return { advanced: false, reason: 'stale_reset_generation' };
        }
        if (existingState.rtmState?.active) {
            await session.abortTransaction();
            return { advanced: false, reason: 'rtm_pending' };
        }
        if (existingState.automationMode !== 'AUTO_SET' || !existingState.setState?.active || existingState.setState?.status !== 'TRANSITION') {
            await session.abortTransaction();
            return { advanced: false, reason: 'not_in_transition' };
        }

        const now = deps.now ? new Date(deps.now) : new Date();
        if (triggeredByTimer) {
            if (!existingState.setState.transitionEndsAt || new Date(existingState.setState.transitionEndsAt) > now) {
                await session.abortTransaction();
                return { advanced: false, reason: 'deadline_not_elapsed' };
            }
        }

        const claimFilter = {
            _id: existingState._id,
            ...ctx.scopeFilter,
            automationMode: 'AUTO_SET',
            'setState.active': true,
            'setState.status': 'TRANSITION'
        };
        const claimed = await AuctionState.findOneAndUpdate(
            claimFilter,
            {
                $set: {
                    'setState.status': 'ADVANCING',
                    'setState.transitionEndsAt': null,
                    'setState.remainingTransitionTime': null
                }
            },
            { new: true, session }
        );

        if (!claimed) {
            await session.abortTransaction();
            return { advanced: false, reason: 'already_claimed' };
        }

        // Exclude any currently LIVE player if lingering and pick next eligible AVAILABLE player in set
        await Player.updateMany(
            { ...ctx.scopeFilter, status: 'LIVE' },
            { $set: { status: 'AVAILABLE' } },
            { session }
        );

        const setNumber = claimed.setState.currentSetNumber;
        const { player: nextPlayer, totalRemainingInSet } = await pickNextAvailablePlayerInSet(
            ctx,
            setNumber,
            claimed.setState.processedPlayerIds || [],
            session
        );

        if (!nextPlayer) {
            claimed.setState.active = false;
            claimed.setState.status = 'SET_COMPLETED';
            claimed.setState.completedAt = now;
            claimed.setState.remainingPlayersCount = 0;
            claimed.setState.pausedFromPhase = null;
            claimed.timerEndsAt = null;
            claimed.remainingTime = null;
            if (claimed.rtmState) {
                claimed.rtmState.active = false;
                claimed.rtmState.phase = 'NONE';
                claimed.rtmState.processing = false;
                claimed.rtmState.decisionEndsAt = null;
                claimed.rtmState.winnerTeamCode = null;
            }
            await claimed.save({ session });

            await session.commitTransaction();
            timerUpdater(null, roomName, ctx.seasonId);

            if (io) {
                const fullState = await fetchPopulatedAuctionStateById(AuctionState, ctx, claimed._id);
                const teams = await Team.find(ctx.scopeFilter);
                const payload = await buildAuctionPayload(fullState, teams, ctx);
                io.to(roomName).emit('auction:state', payload);
                io.to(roomName).emit('auction:set_completed', {
                    seasonId: ctx.seasonId ? String(ctx.seasonId) : null,
                    setState: payload.setState
                });
            }
            return { advanced: false, reason: 'set_completed' };
        }

        const hydratedNext = ctx.isSeasonOne ? nextPlayer : hydrateSeasonPlayer(nextPlayer);
        nextPlayer.status = 'LIVE';
        await nextPlayer.save({ session });

        const limits = resolveAcquisitionConfig(ctx, claimed);
        const bidDeadline = new Date(Date.now() + (limits.bidDuration * 1000));

        claimed.status = 'ACTIVE';
        claimed.currentPlayer = nextPlayer._id;
        claimed.currentBid = hydratedNext.basePrice;
        claimed.highestBidder = null;
        claimed.bidHistory = [];
        claimed.bidVersion = 0;
        claimed.roundVersion = Number(claimed.roundVersion || 0) + 1;
        claimed.bidDuration = limits.bidDuration;
        claimed.remainingTime = null;
        claimed.timerEndsAt = bidDeadline;
        claimed.setState.status = 'ACTIVE_BIDDING';
        claimed.setState.remainingPlayersCount = totalRemainingInSet;
        claimed.setState.pausedFromPhase = null;
        if (claimed.rtmState) {
            claimed.rtmState.active = false;
            claimed.rtmState.phase = 'NONE';
            claimed.rtmState.processing = false;
            claimed.rtmState.decisionEndsAt = null;
            claimed.rtmState.winnerTeamCode = null;
        }
        await claimed.save({ session });

        await session.commitTransaction();
        timerUpdater(bidDeadline, roomName, ctx.seasonId, { kind: 'BIDDING' });

        if (io) {
            const fullState = await fetchPopulatedAuctionStateById(AuctionState, ctx, claimed._id);
            const teams = await Team.find(ctx.scopeFilter);
            const payload = await buildAuctionPayload(fullState, teams, ctx);
            io.to(roomName).emit('auctionStart', {
                seasonId: ctx.seasonId ? String(ctx.seasonId) : null,
                setNumber,
                setName: getSetName(setNumber),
                currentPlayer: payload.currentPlayer,
                currentBid: fullState.currentBid,
                bidDuration: limits.bidDuration,
                timerEndsAt: bidDeadline,
                serverTime: Date.now()
            });
            io.to(roomName).emit('auction:state', payload);
        }

        return { advanced: true, playerId: String(nextPlayer._id), bidDeadline };
    } catch (error) {
        console.error('Error advancing set after transition:', error);
        try {
            await session.abortTransaction();
        } catch {
            // Already aborted
        }
        return { advanced: false, error };
    } finally {
        await session.endSession();
    }
}

/**
 * Stops automatic set progression safely or switches between MANUAL and AUTO_SET modes.
 * - If called during TRANSITION / PAUSED_TRANSITION -> immediately halts progression without cancelling completed sales.
 * - If called during ACTIVE / PAUSED bidding or pending RTM -> preserves current round and defers switch until turn finishes.
 */
export async function updateAutomationMode(ctx, desiredMode, deps = {}) {
    const normalized = String(desiredMode || '').toUpperCase();
    if (!['MANUAL', 'AUTO_SET'].includes(normalized)) {
        throw new AcquisitionError('mode must be MANUAL or AUTO_SET.', 400);
    }

    const { AuctionState, Team } = ctx.models;
    let state = await AuctionState.findOne(ctx.scopeFilter);
    if (!state) {
        const createPayload = { status: 'WAITING', timerEndsAt: null };
        if (!ctx.isSeasonOne) {
            createPayload.seasonId = ctx.seasonId;
            createPayload.tournamentId = ctx.parentTournamentId;
            createPayload.season = ctx.seasonNumber ?? ctx.season;
        }
        state = await AuctionState.create(createPayload);
    }

    const timerUpdater = deps.updateAuctionTimer || updateAuctionTimer;
    const isMidPlayerOrRtm =
        Boolean(state.rtmState?.active) ||
        (Boolean(state.currentPlayer) && (state.status === 'ACTIVE' || state.status === 'PAUSED' || state.status === 'RESOLVING'));

    let deferred = false;

    if (isMidPlayerOrRtm) {
        // Never cancel or disrupt an active bid or pending RTM; defer transition effect safely
        state.pendingModeSwitch = normalized === state.automationMode ? null : normalized;
        deferred = Boolean(state.pendingModeSwitch);
    } else if (normalized === 'MANUAL') {
        state.automationMode = 'MANUAL';
        state.pendingModeSwitch = null;
        if (!state.setState) state.setState = {};
        if (state.setState.status === 'TRANSITION' || state.setState.status === 'PAUSED_TRANSITION') {
            timerUpdater(null, ctx.roomName, ctx.seasonId);
        }
        state.setState.active = false;
        if (state.setState.status !== 'SET_COMPLETED' && state.setState.status !== 'IDLE') {
            state.setState.status = 'STOPPED';
        }
        state.setState.transitionEndsAt = null;
        state.setState.remainingTransitionTime = null;
        state.setState.pausedFromPhase = null;
    } else {
        state.automationMode = 'AUTO_SET';
        state.pendingModeSwitch = null;
    }

    await state.save();

    const fullState = await fetchPopulatedAuctionStateById(AuctionState, ctx, state._id);
    const teams = await Team.find(ctx.scopeFilter);
    const payload = await buildAuctionPayload(fullState, teams, ctx);

    const io = deps.io !== undefined ? deps.io : getIO();
    if (io) {
        io.to(ctx.roomName).emit('auction:state', payload);
    }

    return { state: payload, deferred };
}
