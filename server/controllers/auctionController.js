import mongoose from 'mongoose';
import { getIO, updateAuctionTimer } from '../socketHandler.js';
import { TEAMS, resolveTeamLogo } from '../data/teams.js';
import {
    getSeasonContext,
    hydrateSeasonPlayer,
    SEASON_PLAYER_POPULATE,
    resolveControllerContext,
    SeasonContextError
} from '../utils/seasonContext.js';
import {
    assertTournamentWritable,
    TOURNAMENT_OPERATIONS,
    TournamentPolicyError
} from '../utils/tournamentPolicy.js';
import { openRtmOpportunityIfEligible } from '../services/rtmService.js';
import {
    buildAuctionPayload,
    pickNextAvailablePlayerInSet,
    recordPlayerCompletionAndMaybeStartTransition,
    startSetAuction,
    updateAutomationMode
} from '../services/auctionSetService.js';
import {
    AcquisitionError,
    resolveAcquisitionConfig,
    resolveAuthoritativePlayerOverseas,
    resolveAuthoritativeTeamCounts,
    resolveTransitionDurationSeconds,
    roundCurrency
} from '../utils/acquisitionConfig.js';
import { respondWithDomainError } from '../utils/errorResponse.js';

function handleControllerError(res, error) {
    return respondWithDomainError(res, error, 'Auction operation failed. Please try again.', {
        logLabel: '[AuctionController Error]',
        domainErrorClasses: [SeasonContextError, TournamentPolicyError, AcquisitionError]
    });
}

// Helper to get or create the scoped AuctionState
const getAuctionState = async (ctx) => {
    const { AuctionState } = ctx.models;
    let state = await AuctionState.findOne(ctx.scopeFilter);
    if (!state) {
        const createPayload = {
            status: 'WAITING',
            timerEndsAt: null
        };
        if (!ctx.isSeasonOne) {
            createPayload.seasonId = ctx.seasonId;
            createPayload.tournamentId = ctx.parentTournamentId;
            createPayload.season = ctx.seasonNumber ?? ctx.season;
        }
        state = await AuctionState.create(createPayload);
    }
    return state;
};

async function populateCurrentPlayer(ctx, state) {
    if (!state) return state;
    if (ctx.isSeasonOne) {
        await state.populate('currentPlayer');
    } else {
        await state.populate({ path: 'currentPlayer', populate: SEASON_PLAYER_POPULATE });
    }
    return state;
}

async function pickNextAvailablePlayer(ctx) {
    const { player } = await pickNextAvailablePlayerInSet(ctx, null, []);
    return player;
}

// --- STANDARDIZATION HELPER ---
const getStandardizedState = async (state, teams, ctx = null) =>
    buildAuctionPayload(state, teams, ctx);

export const endTurn = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.AUCTION_BID });
        const state = await getAuctionState(ctx);
        if (!state) return res.status(404).json({ message: 'Auction state not found' });
        if (state.rtmState?.active) {
            return res.status(409).json({ message: 'Cannot end turn while an RTM decision is pending.' });
        }

        const { winner, amount } = req.body;
        if (winner) {
            state.highestBidder = winner;
            state.currentBid = amount;
        } else {
            state.highestBidder = null;
        }
        state.timerEndsAt = null;
        state.status = 'RESOLVING';
        await state.save();
        updateAuctionTimer(null, ctx.roomName, ctx.seasonId);

        await resolveAuctionTurn(false, ctx.seasonId, ctx.roomName);
        res.json({ success: true });
    } catch (error) {
        handleControllerError(res, error);
    }
};

export const resetTimer = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.AUCTION_BID });
        const { AuctionState, Team } = ctx.models;
        const state = await getAuctionState(ctx);
        if (state.rtmState?.active) {
            return res.status(409).json({ message: 'Auction timer controls are disabled while an RTM decision is pending.' });
        }
        const io = getIO();
        const limits = resolveAcquisitionConfig(ctx, state);
        const durationMs = limits.bidDuration * 1000;
        let nextTimerDeadline = null;
        let nextTimerKind = 'BIDDING';

        if (req.query.action === 'pause') {
            if (state.setState?.active && state.setState?.status === 'TRANSITION') {
                const remainingTrans = state.setState.transitionEndsAt
                    ? Math.max(0, new Date(state.setState.transitionEndsAt) - new Date())
                    : 0;
                state.setState.remainingTransitionTime = remainingTrans;
                state.setState.transitionEndsAt = null;
                state.setState.status = 'PAUSED_TRANSITION';
                state.setState.pausedFromPhase = 'TRANSITION';
                nextTimerDeadline = null;
            } else {
                state.status = 'PAUSED';
                if (state.timerEndsAt) {
                    state.remainingTime = Math.max(0, new Date(state.timerEndsAt) - new Date());
                }
                state.timerEndsAt = null;
                if (state.setState?.active) {
                    state.setState.status = 'PAUSED_BIDDING';
                    state.setState.pausedFromPhase = 'ACTIVE_BIDDING';
                }
                nextTimerDeadline = null;
            }
        } else if (req.query.action === 'resume') {
            if (state.setState?.active && state.setState?.status === 'PAUSED_TRANSITION') {
                const transFallbackMs = resolveTransitionDurationSeconds(ctx, state) * 1000;
                const transToAdd = state.setState.remainingTransitionTime != null
                    ? Math.max(0, Number(state.setState.remainingTransitionTime))
                    : transFallbackMs;
                const deadline = new Date(Date.now() + transToAdd);
                state.setState.transitionEndsAt = deadline;
                state.setState.remainingTransitionTime = null;
                state.setState.status = 'TRANSITION';
                state.setState.pausedFromPhase = null;
                nextTimerDeadline = deadline;
                nextTimerKind = 'TRANSITION';
            } else {
                state.status = 'ACTIVE';
                state.bidDuration = limits.bidDuration;
                const durationToAdd = state.remainingTime != null ? Math.max(0, Number(state.remainingTime)) : durationMs;
                state.timerEndsAt = new Date(Date.now() + durationToAdd);
                state.remainingTime = null;
                if (state.setState?.active) {
                    state.setState.status = 'ACTIVE_BIDDING';
                    state.setState.pausedFromPhase = null;
                }
                nextTimerDeadline = state.timerEndsAt;
                nextTimerKind = 'BIDDING';
            }
        } else if (req.query.action === 'reset') {
            state.bidDuration = limits.bidDuration;
            state.timerEndsAt = new Date(Date.now() + durationMs);
            state.status = 'ACTIVE';
            state.remainingTime = null;
            state.highestBidder = null;
            state.bidHistory = [];
            state.bidVersion = 0;
            state.roundVersion = Number(state.roundVersion || 0) + 1;
            if (state.setState?.active) {
                state.setState.status = 'ACTIVE_BIDDING';
                state.setState.transitionEndsAt = null;
                state.setState.remainingTransitionTime = null;
                state.setState.pausedFromPhase = null;
            }
            if (state.rtmState) {
                state.rtmState.active = false;
                state.rtmState.phase = 'NONE';
                state.rtmState.processing = false;
                state.rtmState.decisionEndsAt = null;
                state.rtmState.winnerTeamCode = null;
            }
            await populateCurrentPlayer(ctx, state);
            const hydrated = hydrateSeasonPlayer(state.currentPlayer);
            state.currentBid = hydrated ? hydrated.basePrice : 0;
            nextTimerDeadline = state.timerEndsAt;
            nextTimerKind = 'BIDDING';
        }
        await state.save();

        updateAuctionTimer(nextTimerDeadline, ctx.roomName, ctx.seasonId, {
            kind: nextTimerKind,
            resetGeneration: Number(state.resetGeneration || 0)
        });

        const fullState = await populateCurrentPlayer(ctx, await AuctionState.findById(state._id));
        const teams = await Team.find(ctx.scopeFilter);
        const payload = await getStandardizedState(fullState, teams, ctx);

        if (io) {
            io.to(ctx.roomName).emit('auction:state', payload);
        }

        res.json({ success: true, state: payload });
    } catch (error) {
        handleControllerError(res, error);
    }
};

export const getAuctionStatus = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.READ });
        const { Team } = ctx.models;
        const state = await populateCurrentPlayer(ctx, await getAuctionState(ctx));
        const teams = await Team.find(ctx.scopeFilter);
        const payload = await getStandardizedState(state, teams, ctx);
        res.json(payload);
    } catch (error) {
        handleControllerError(res, error);
    }
};

export const startAuction = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.AUCTION_BID });
        const { AuctionState, Player, Team } = ctx.models;

        if (ctx.retentionSupported && !ctx.seasonDoc?.retentionLocked) {
            return res.status(409).json({ message: 'Retention must be locked before starting the Season 2+ auction.' });
        }

        let state = await getAuctionState(ctx);

        if (state.rtmState?.active) {
            return res.status(409).json({ message: 'Cannot start or advance auction while an RTM decision is pending.' });
        }

        if (state.status === 'ACTIVE' && state.currentPlayer) {
            return res.status(400).json({ message: 'Auction is already active' });
        }

        await Player.updateMany({ ...ctx.scopeFilter, status: 'LIVE' }, { $set: { status: 'AVAILABLE' } });

        const nextPlayer = await pickNextAvailablePlayer(ctx);
        if (!nextPlayer) {
            return res.status(404).json({ message: 'No available players left' });
        }

        const hydratedNext = hydrateSeasonPlayer(nextPlayer);
        nextPlayer.status = 'LIVE';
        await nextPlayer.save();

        const limits = resolveAcquisitionConfig(ctx, state);
        state.automationMode = 'MANUAL';
        state.pendingModeSwitch = null;
        state.status = 'ACTIVE';
        state.currentPlayer = nextPlayer._id;
        state.currentBid = hydratedNext.basePrice;
        state.highestBidder = null;
        state.bidHistory = [];
        state.bidVersion = 0;
        state.roundVersion = Number(state.roundVersion || 0) + 1;
        state.bidDuration = limits.bidDuration;
        state.remainingTime = null;
        state.timerEndsAt = new Date(Date.now() + (limits.bidDuration * 1000));
        if (state.setState) {
            state.setState.active = false;
            state.setState.transitionEndsAt = null;
            state.setState.remainingTransitionTime = null;
            state.setState.pausedFromPhase = null;
        }
        if (state.rtmState) {
            state.rtmState.active = false;
            state.rtmState.phase = 'NONE';
            state.rtmState.processing = false;
            state.rtmState.decisionEndsAt = null;
            state.rtmState.winnerTeamCode = null;
        }
        await state.save();

        updateAuctionTimer(state.timerEndsAt, ctx.roomName, ctx.seasonId, {
            kind: 'BIDDING',
            resetGeneration: Number(state.resetGeneration || 0)
        });

        const fullState = await populateCurrentPlayer(ctx, await AuctionState.findById(state._id));
        const teams = await Team.find(ctx.scopeFilter);
        const standardizedState = await getStandardizedState(fullState, teams, ctx);

        const io = getIO();
        if (io) {
            io.to(ctx.roomName).emit('auctionStart', {
                seasonId: ctx.seasonId ? String(ctx.seasonId) : null,
                currentPlayer: standardizedState.currentPlayer,
                currentBid: fullState.currentBid,
                bidDuration: limits.bidDuration,
                timerEndsAt: state.timerEndsAt
            });
            io.to(ctx.roomName).emit('auction:state', standardizedState);
        }

        res.json({ success: true, state: standardizedState });
    } catch (error) {
        handleControllerError(res, error);
    }
};

export const nextPlayer = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.AUCTION_BID });
        const { AuctionState, Player, Team } = ctx.models;

        if (ctx.retentionSupported && !ctx.seasonDoc?.retentionLocked) {
            return res.status(409).json({ message: 'Retention must be locked before starting the Season 2+ auction.' });
        }

        const existingState = await getAuctionState(ctx);
        if (existingState.rtmState?.active) {
            return res.status(409).json({ message: 'Cannot advance to next player while an RTM decision is pending.' });
        }

        // If a set transition was active, cancel pending transition cleanly before manual nomination
        const manualSetNumber =
            existingState.setState?.active && existingState.setState?.currentSetNumber != null
                ? existingState.setState.currentSetNumber
                : null;
        if (existingState.setState?.status === 'TRANSITION' || existingState.setState?.status === 'PAUSED_TRANSITION') {
            updateAuctionTimer(null, ctx.roomName, ctx.seasonId);
        }

        if ((existingState.status === 'ACTIVE' || existingState.status === 'PAUSED') && existingState.currentPlayer) {
            existingState.status = 'RESOLVING';
            existingState.timerEndsAt = null;
            existingState.remainingTime = null;
            await existingState.save();
            await resolveAuctionTurn(false, ctx.seasonId, ctx.roomName);
        }

        const postResolveState = await getAuctionState(ctx);
        if (postResolveState.rtmState?.active) {
            return res.status(409).json({ message: 'RTM opportunity opened for current player; resolve RTM before advancing.' });
        }

        await Player.updateMany(
            { ...ctx.scopeFilter, status: 'LIVE' },
            { $set: { status: 'AVAILABLE' } }
        );

        await AuctionState.updateOne(ctx.scopeFilter, {
            status: 'WAITING',
            currentPlayer: null,
            highestBidder: null,
            currentBid: 0,
            bidVersion: 0,
            timerEndsAt: null,
            remainingTime: null,
            bidHistory: [],
            automationMode: 'MANUAL',
            pendingModeSwitch: null,
            'setState.active': false,
            'setState.status': postResolveState.setState?.status === 'SET_COMPLETED' ? 'SET_COMPLETED' : 'IDLE',
            'setState.transitionEndsAt': null,
            'setState.remainingTransitionTime': null,
            'setState.pausedFromPhase': null,
            'rtmState.active': false,
            'rtmState.phase': 'NONE',
            'rtmState.processing': false,
            'rtmState.decisionEndsAt': null,
            'rtmState.winnerTeamCode': null
        });

        // Respect manual nomination order (prefer lowest set with available players; do not repeat processed)
        const nextPick = await pickNextAvailablePlayerInSet(ctx, manualSetNumber, []);
        const nextP = nextPick.player || (await pickNextAvailablePlayer(ctx));
        const hydratedNext = hydrateSeasonPlayer(nextP);
        console.log('[nextPlayer] Next Player Found:', hydratedNext ? hydratedNext.name : 'None');

        if (!nextP) {
            return res.status(404).json({ message: 'No more players available' });
        }

        nextP.status = 'LIVE';
        await nextP.save();

        const limits = resolveAcquisitionConfig(ctx, existingState);
        const newState = await AuctionState.findOneAndUpdate(
            ctx.scopeFilter,
            {
                status: 'ACTIVE',
                currentPlayer: nextP._id,
                currentBid: hydratedNext.basePrice,
                highestBidder: null,
                bidHistory: [],
                bidVersion: 0,
                $inc: { roundVersion: 1 },
                bidDuration: limits.bidDuration,
                remainingTime: null,
                timerEndsAt: new Date(Date.now() + (limits.bidDuration * 1000))
            },
            { new: true, upsert: true }
        );

        updateAuctionTimer(newState.timerEndsAt, ctx.roomName, ctx.seasonId, {
            kind: 'BIDDING',
            resetGeneration: Number(newState.resetGeneration || 0)
        });

        const fullState = await populateCurrentPlayer(ctx, await AuctionState.findById(newState._id));
        const teams = await Team.find(ctx.scopeFilter);
        const standardizedState = await getStandardizedState(fullState, teams, ctx);

        const io = getIO();
        if (io) {
            io.to(ctx.roomName).emit('auctionStart', {
                seasonId: ctx.seasonId ? String(ctx.seasonId) : null,
                currentPlayer: standardizedState.currentPlayer,
                currentBid: fullState.currentBid,
                bidDuration: limits.bidDuration,
                timerEndsAt: newState.timerEndsAt
            });
            io.to(ctx.roomName).emit('auction:state', standardizedState);
        }

        res.json({ success: true, message: `Started auction for ${hydratedNext.name}`, state: standardizedState });
    } catch (error) {
        console.error('[nextPlayer] Error:', error);
        handleControllerError(res, error);
    }
};

export const placeBid = async (req, res) => {
    try {
        if (!req.user) {
            return res.status(401).json({ message: 'Unauthorized. Please login.' });
        }

        const role = String(req.user.role || '').toLowerCase();
        if (role !== 'team') {
            return res.status(403).json({ message: 'Only participating teams can place bids.' });
        }

        const teamCode = req.user.teamCode;
        if (!teamCode) {
            return res.status(401).json({ message: 'Unauthorized. Please login.' });
        }

        const { amount, expectedPlayerId, expectedRoundVersion, expectedResetGeneration } = req.body || {};
        const newBidAmount = Math.round(parseFloat(amount) * 100) / 100;
        if (Number.isNaN(newBidAmount) || newBidAmount <= 0) {
            return res.status(400).json({ message: 'Invalid bid amount' });
        }

        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.AUCTION_BID });
        const { AuctionState, Player, Team } = ctx.models;
        const normalizedTeamId = teamCode.toUpperCase();

        // Parallelize independent team, live auction state, and authoritative squad/overseas count reads
        let teamQuery = Team.findOne({ ...ctx.scopeFilter, code: normalizedTeamId });
        if (teamQuery && typeof teamQuery.select === 'function') {
            teamQuery = teamQuery.select('code name logo remainingPurse squadSize overseasCount');
        }
        if (teamQuery && typeof teamQuery.lean === 'function') {
            teamQuery = teamQuery.lean();
        }

        let stateQuery = AuctionState.findOne(ctx.scopeFilter);
        if (stateQuery && typeof stateQuery.select === 'function') {
            stateQuery = stateQuery.select('status currentPlayer currentBid highestBidder timerEndsAt bidDuration setState.active setState.bidDurationSeconds rtmState.active bidVersion roundVersion resetGeneration');
        }
        if (stateQuery && typeof stateQuery.populate === 'function') {
            stateQuery = ctx.isSeasonOne
                ? stateQuery.populate('currentPlayer', 'country isOverseas name basePrice')
                : stateQuery.populate({ path: 'currentPlayer', populate: SEASON_PLAYER_POPULATE });
        }
        if (stateQuery && typeof stateQuery.lean === 'function') {
            stateQuery = stateQuery.lean();
        }

        const [team, loadedState, preloadedTeamCounts] = await Promise.all([
            teamQuery,
            stateQuery,
            resolveAuthoritativeTeamCounts(ctx, Player, { code: normalizedTeamId })
        ]);
        if (!team) {
            return res.status(404).json({ message: 'Team not found' });
        }

        let state = loadedState;
        if (!state) {
            return res.status(400).json({ message: 'No active auction' });
        }

        const currentResetGeneration = Number(state.resetGeneration || 0);
        if (
            expectedResetGeneration !== undefined &&
            expectedResetGeneration !== null &&
            Number(expectedResetGeneration) !== currentResetGeneration
        ) {
            return res.status(409).json({
                code: 'SEASON_RESET',
                message: 'This season was reset. Reloading fresh auction state.'
            });
        }

        if (state.rtmState?.active) {
            return res.status(409).json({ message: 'Bidding is paused while an RTM decision is pending.' });
        }
        if (state.status !== 'ACTIVE' || !state.currentPlayer) {
            return res.status(400).json({ message: 'No active auction' });
        }

        // Fallback population ONLY if caller passed a mock state without query.populate support
        if (state.currentPlayer && !state.currentPlayer.name && !state.currentPlayer.globalPlayerId && typeof state.populate === 'function') {
            if (state.rtmState) {
                state.rtmState.active = false;
                state.rtmState.phase = 'NONE';
                state.rtmState.processing = false;
                state.rtmState.decisionEndsAt = null;
                state.rtmState.winnerTeamCode = null;
            }
            await populateCurrentPlayer(ctx, state);
        }

        const rawPlayer = state.currentPlayer;
        const currentPlayerId = String(rawPlayer?._id || rawPlayer);
        if (expectedPlayerId && String(expectedPlayerId) !== currentPlayerId) {
            return res.status(409).json({
                code: 'PLAYER_CHANGED',
                message: 'Active player changed before your bid arrived. Syncing live auction state.'
            });
        }

        const currentRoundVersion = Number(state.roundVersion || 0);
        if (expectedRoundVersion !== undefined && expectedRoundVersion !== null && Number(expectedRoundVersion) !== currentRoundVersion) {
            return res.status(409).json({
                code: 'ROUND_CHANGED',
                message: 'Auction round or timer was reset before your bid arrived. Syncing live auction state.'
            });
        }

        const now = new Date();
        if (!state.timerEndsAt || new Date(state.timerEndsAt) <= now) {
            return res.status(409).json({
                code: 'TIMER_EXPIRED',
                message: 'Bidding timer has expired for this player.'
            });
        }

        if (state.highestBidder === team.code) {
            return res.status(400).json({ message: 'You already hold the highest bid' });
        }

        // Cheap increment & purse validations BEFORE hitting Player collection for squad/overseas counts
        const currentBid = state.currentBid || 0;
        let minIncrement = 0.05;
        if (currentBid >= 1 && currentBid < 2) minIncrement = 0.10;
        else if (currentBid >= 2 && currentBid < 5) minIncrement = 0.20;
        else if (currentBid >= 5) minIncrement = 0.25;

        if (state.highestBidder) {
            const requiredBid = Math.round((currentBid + minIncrement) * 100) / 100;
            if (newBidAmount < requiredBid) {
                return res.status(400).json({ message: `Bid must be at least ₹${requiredBid} Cr` });
            }
        } else if (newBidAmount < currentBid) {
            return res.status(400).json({ message: `Bid must be at least Base Price (₹${currentBid})` });
        }

        if (team.remainingPurse < newBidAmount) {
            return res.status(400).json({ message: `Insufficient purse. You need ₹${newBidAmount} but have ₹${team.remainingPurse}` });
        }

        const limits = resolveAcquisitionConfig(ctx, state);
        const player = hydrateSeasonPlayer(rawPlayer);
        const isOverseas = resolveAuthoritativePlayerOverseas(ctx, rawPlayer, player);
        const teamCounts = preloadedTeamCounts || (await resolveAuthoritativeTeamCounts(ctx, Player, team));

        if (teamCounts.squadSize >= limits.maxSquadSize) {
            return res.status(400).json({ message: `Maximum squad size of ${limits.maxSquadSize} reached` });
        }

        if (isOverseas && teamCounts.overseasCount >= limits.maxOverseas) {
            return res.status(400).json({ message: `Maximum overseas limit of ${limits.maxOverseas} reached` });
        }

        const bidTimestamp = new Date();
        if (!state.timerEndsAt || new Date(state.timerEndsAt) <= bidTimestamp) {
            return res.status(409).json({
                code: 'TIMER_EXPIRED',
                message: 'Bidding timer has expired for this player.'
            });
        }
        const nextTimerEndsAt = new Date(bidTimestamp.getTime() + (limits.bidDuration * 1000));

        let atomicQuery = AuctionState.findOneAndUpdate(
            {
                _id: state._id,
                ...ctx.scopeFilter,
                status: 'ACTIVE',
                currentPlayer: rawPlayer?._id || rawPlayer,
                'rtmState.active': { $ne: true },
                timerEndsAt: { $gt: bidTimestamp },
                highestBidder: { $ne: team.code },
                ...(currentRoundVersion === 0
                    ? { $or: [{ roundVersion: 0 }, { roundVersion: { $exists: false } }] }
                    : { roundVersion: currentRoundVersion }),
                $and: [
                    ...(currentResetGeneration === 0
                        ? [{ $or: [{ resetGeneration: 0 }, { resetGeneration: { $exists: false } }] }]
                        : [{ resetGeneration: currentResetGeneration }]),
                    { $expr: { $gt: ['$timerEndsAt', '$$NOW'] } },
                    {
                        $or: [
                            { highestBidder: { $ne: null }, currentBid: { $lt: newBidAmount } },
                            { highestBidder: null, currentBid: { $lte: newBidAmount } }
                        ]
                    }
                ]
            },
            {
                $set: {
                    currentBid: newBidAmount,
                    highestBidder: team.code,
                    bidDuration: limits.bidDuration,
                    remainingTime: null,
                    timerEndsAt: nextTimerEndsAt
                },
                $inc: {
                    bidVersion: 1
                },
                $push: {
                    bidHistory: {
                        $each: [{ team: team.code, amount: newBidAmount, timestamp: bidTimestamp }],
                        $position: 0
                    }
                }
            },
            { new: true }
        );
        if (atomicQuery && typeof atomicQuery.select === 'function') {
            atomicQuery = atomicQuery.select('_id currentPlayer currentBid highestBidder bidVersion roundVersion bidDuration timerEndsAt');
        }
        if (atomicQuery && typeof atomicQuery.lean === 'function') {
            atomicQuery = atomicQuery.lean();
        }

        const atomicUpdate = await atomicQuery;
        if (!atomicUpdate) {
            return res.status(400).json({ message: 'Bid rejected: Outbid or auction state changed concurrently' });
        }

        updateAuctionTimer(atomicUpdate.timerEndsAt || nextTimerEndsAt, ctx.roomName, ctx.seasonId, {
            kind: 'BIDDING',
            resetGeneration: currentResetGeneration
        });

        const staticTeamCfg = TEAMS.find((t) => String(t.id || '').toUpperCase() === team.code);
        const highestBidderObj = {
            id: team.code,
            name: team.name || staticTeamCfg?.name || team.code,
            logo: resolveTeamLogo(team.code, team.logo || staticTeamCfg?.logo)
        };
        const bidVersion = Number(atomicUpdate.bidVersion ?? ((Number(state.bidVersion || 0)) + 1));
        const roundVersion = Number(atomicUpdate.roundVersion ?? currentRoundVersion);
        const seasonIdStr = ctx.seasonId ? String(ctx.seasonId) : null;

        const io = getIO();
        if (io) {
            const bidUpdatePayload = {
                seasonId: seasonIdStr,
                tournamentId: ctx.parentTournamentId ? String(ctx.parentTournamentId) : null,
                playerId: currentPlayerId,
                status: 'ACTIVE',
                currentBid: newBidAmount,
                highestBidder: highestBidderObj,
                bidEntry: {
                    team: team.code,
                    amount: newBidAmount,
                    timestamp: bidTimestamp
                },
                bidVersion,
                roundVersion,
                resetGeneration: currentResetGeneration,
                bidDuration: limits.bidDuration,
                timer: limits.bidDuration,
                remainingTime: null,
                timerEndsAt: atomicUpdate.timerEndsAt || nextTimerEndsAt,
                serverTime: Date.now()
            };
            io.to(ctx.roomName).emit('auction:bid_update', bidUpdatePayload);
            io.to(ctx.roomName).emit('bidPlaced', {
                seasonId: seasonIdStr,
                playerId: currentPlayerId,
                team: team.code,
                amount: newBidAmount,
                bidVersion,
                roundVersion
            });
        }

        res.json({
            success: true,
            bid: newBidAmount,
            bidVersion,
            roundVersion,
            resetGeneration: currentResetGeneration,
            highestBidder: highestBidderObj,
            timerEndsAt: atomicUpdate.timerEndsAt || nextTimerEndsAt,
            serverTime: Date.now()
        });
    } catch (error) {
        handleControllerError(res, error);
    }
};

export const resolveAuctionTurn = async (
    triggeredByTimer = false,
    seasonIdParam = null,
    roomNameOverride = null,
    deps = {}
) => {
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
        const stateQuery = AuctionState.findOne(ctx.scopeFilter);
        let state = session && typeof stateQuery?.session === 'function'
            ? await stateQuery.session(session)
            : await stateQuery;
        if (!state) {
            state = await getAuctionState(ctx);
        }

        if (triggeredByTimer) {
            const now = new Date();
            if (!state.timerEndsAt || new Date(state.timerEndsAt) > now) {
                await session.abortTransaction();
                return;
            }
        }

        if (state.rtmState?.active) {
            await session.abortTransaction();
            return;
        }

        if ((state.status !== 'ACTIVE' && state.status !== 'RESOLVING') || !state.currentPlayer) {
            await session.abortTransaction();
            return;
        }
        if (
            deps.expectedResetGeneration != null &&
            Number(state.resetGeneration || 0) !== Number(deps.expectedResetGeneration)
        ) {
            await session.abortTransaction();
            return;
        }

        const io = deps.io !== undefined ? deps.io : getIO();
        const timerUpdater = deps.updateAuctionTimer || updateAuctionTimer;
        await populateCurrentPlayer(ctx, state);
        const rawPlayer = state.currentPlayer;
        const player = hydrateSeasonPlayer(rawPlayer);

        if (state.highestBidder) {
            const teamCode = String(state.highestBidder).trim().toUpperCase();
            const amount = Number(state.currentBid);
            const limits = resolveAcquisitionConfig(ctx, state);
            const isOverseas = resolveAuthoritativePlayerOverseas(ctx, rawPlayer, player);

            // Season 2+ RTM check before finalizing sale
            if (ctx.retentionSupported) {
                const rtmCheck = await openRtmOpportunityIfEligible(
                    ctx,
                    state,
                    rawPlayer,
                    player,
                    teamCode,
                    amount,
                    session,
                    deps
                );
                if (rtmCheck.rtmOpened) {
                    if (rtmCheck.state?.setState?.active && typeof rtmCheck.state.save === 'function') {
                        rtmCheck.state.setState.status = 'RTM_PENDING';
                        await rtmCheck.state.save({ session });
                    }
                    await session.commitTransaction();
                    if (rtmCheck.rtmState?.decisionEndsAt) {
                        timerUpdater(rtmCheck.rtmState.decisionEndsAt, roomName, ctx.seasonId, { kind: 'RTM_DECISION' });
                    } else {
                        timerUpdater(null, roomName, ctx.seasonId);
                    }

                    if (io) {
                        const rtmStateWithPlayer = {
                            ...(rtmCheck.rtmState?.toObject ? rtmCheck.rtmState.toObject() : rtmCheck.rtmState),
                            player: rtmCheck.player,
                            serverTime: Date.now()
                        };
                        io.to(roomName).emit('rtm:opportunity', {
                            seasonId: ctx.seasonId ? String(ctx.seasonId) : null,
                            playerId: rtmCheck.player?._id ? String(rtmCheck.player._id) : null,
                            txId: rtmCheck.rtmState?.txId || null,
                            roundVersion: Number(rtmCheck.state?.roundVersion || 0),
                            rtmState: rtmStateWithPlayer,
                            player: rtmCheck.player
                        });
                        // Ensure currentPlayer is populated before serializing auction:state (never emit bare ObjectId)
                        await populateCurrentPlayer(ctx, rtmCheck.state);
                        const teams = await Team.find(ctx.scopeFilter);
                        const standardizedState = await getStandardizedState(rtmCheck.state, teams, ctx);
                        if (standardizedState.rtmState?.active && !standardizedState.rtmState.player) {
                            standardizedState.rtmState = { ...standardizedState.rtmState, player: rtmCheck.player };
                        }
                        io.to(roomName).emit('auction:state', { ...standardizedState, timer: 0 });
                    }
                    return;
                }
            }

            const teamDocQuery = Team.findOne({ ...ctx.scopeFilter, code: teamCode });
            const teamDoc = session && typeof teamDocQuery?.session === 'function'
                ? await teamDocQuery.session(session)
                : await teamDocQuery;
            if (!teamDoc) throw new AcquisitionError('Winning team no longer exists', 404);

            const teamCounts = await resolveAuthoritativeTeamCounts(ctx, Player, teamDoc, session);
            if (teamCounts.squadSize >= limits.maxSquadSize) {
                throw new AcquisitionError(`Maximum squad size of ${limits.maxSquadSize} reached for ${teamCode}`, 400);
            }
            if (isOverseas && teamCounts.overseasCount >= limits.maxOverseas) {
                throw new AcquisitionError(`Maximum overseas limit of ${limits.maxOverseas} reached for ${teamCode}`, 400);
            }
            if (teamDoc.remainingPurse < amount) {
                throw new AcquisitionError('Insufficient purse for winning team', 400);
            }

            const success = await AuctionState.findOneAndUpdate(
                { _id: state._id, ...ctx.scopeFilter, status: { $in: ['ACTIVE', 'RESOLVING'] }, currentPlayer: rawPlayer._id },
                { status: 'SOLD', timerEndsAt: null, remainingTime: null },
                { new: true, session }
            );

            if (!success) {
                await session.abortTransaction();
                return;
            }
            state = success;

            teamDoc.remainingPurse = roundCurrency(teamDoc.remainingPurse - amount);
            teamDoc.totalSpent = roundCurrency((teamDoc.totalSpent || 0) + amount);
            teamDoc.squadSize = teamCounts.squadSize + 1;
            teamDoc.overseasCount = teamCounts.overseasCount + (isOverseas ? 1 : 0);

            const playerDocQuery = Player.findOne({ _id: rawPlayer._id, ...ctx.scopeFilter });
            const playerDoc = session && typeof playerDocQuery?.session === 'function'
                ? await playerDocQuery.session(session)
                : await playerDocQuery;
            if (!playerDoc) throw new AcquisitionError('Winning player no longer exists', 404);

            playerDoc.status = 'SOLD';
            playerDoc.soldPrice = amount;
            playerDoc.soldToTeam = teamCode;
            await playerDoc.save({ session });

            if (!Array.isArray(teamDoc.playersBought)) teamDoc.playersBought = [];
            if (!teamDoc.playersBought.some((id) => String(id) === String(playerDoc._id))) {
                teamDoc.playersBought.push(playerDoc._id);
            }
            await teamDoc.save({ session });

            const transitionInfo = await recordPlayerCompletionAndMaybeStartTransition({
                state,
                ctx,
                resultSummary: {
                    playerId: playerDoc._id,
                    playerName: player?.name || playerDoc.name,
                    role: player?.role || playerDoc.role || null,
                    country: player?.country || playerDoc.country || null,
                    outcome: 'SOLD',
                    winningTeamCode: teamCode,
                    winningTeamName: teamDoc.name,
                    finalPrice: amount,
                    viaRtm: false,
                    completedAt: new Date()
                },
                session
            });
            await state.save({ session });

            await session.commitTransaction();
            if (transitionInfo.phase === 'TRANSITION' && transitionInfo.transitionDeadline) {
                timerUpdater(transitionInfo.transitionDeadline, roomName, ctx.seasonId, { kind: 'TRANSITION' });
            } else {
                timerUpdater(null, roomName, ctx.seasonId);
            }

            if (io) {
                io.to(roomName).emit('playerSold', {
                    seasonId: ctx.seasonId ? String(ctx.seasonId) : null,
                    serverTime: Date.now(),
                    player,
                    soldTo: { id: teamCode, name: teamDoc.name, logo: teamDoc.logo },
                    price: amount,
                    isSold: true
                });
                const populatedState = await populateCurrentPlayer(ctx, state);
                const teams = await Team.find(ctx.scopeFilter);
                const standardizedState = await getStandardizedState(populatedState, teams, ctx);
                io.to(roomName).emit('auction:state', standardizedState);
                if (transitionInfo.phase === 'SET_COMPLETED') {
                    io.to(roomName).emit('auction:set_completed', {
                        seasonId: ctx.seasonId ? String(ctx.seasonId) : null,
                        setState: standardizedState.setState
                    });
                }
            }
        } else {
            const success = await AuctionState.findOneAndUpdate(
                { _id: state._id, ...ctx.scopeFilter, status: { $in: ['ACTIVE', 'RESOLVING'] }, currentPlayer: rawPlayer._id },
                { status: 'UNSOLD', timerEndsAt: null, remainingTime: null },
                { new: true, session }
            );

            if (!success) {
                await session.abortTransaction();
                return;
            }
            state = success;

            const playerDocQuery = Player.findOne({ _id: rawPlayer._id, ...ctx.scopeFilter });
            const playerDoc = session && typeof playerDocQuery?.session === 'function'
                ? await playerDocQuery.session(session)
                : await playerDocQuery;
            playerDoc.status = 'UNSOLD';
            await playerDoc.save({ session });

            const transitionInfo = await recordPlayerCompletionAndMaybeStartTransition({
                state,
                ctx,
                resultSummary: {
                    playerId: playerDoc._id,
                    playerName: player?.name || playerDoc.name,
                    role: player?.role || playerDoc.role || null,
                    country: player?.country || playerDoc.country || null,
                    outcome: 'UNSOLD',
                    winningTeamCode: null,
                    winningTeamName: null,
                    finalPrice: null,
                    viaRtm: false,
                    completedAt: new Date()
                },
                session
            });
            await state.save({ session });

            await session.commitTransaction();
            if (transitionInfo.phase === 'TRANSITION' && transitionInfo.transitionDeadline) {
                timerUpdater(transitionInfo.transitionDeadline, roomName, ctx.seasonId, { kind: 'TRANSITION' });
            } else {
                timerUpdater(null, roomName, ctx.seasonId);
            }

            if (io) {
                io.to(roomName).emit('playerSold', {
                    seasonId: ctx.seasonId ? String(ctx.seasonId) : null,
                    serverTime: Date.now(),
                    player,
                    soldTo: null
                });
                const populatedState = await populateCurrentPlayer(ctx, state);
                const teams = await Team.find(ctx.scopeFilter);
                const standardizedState = await getStandardizedState(populatedState, teams, ctx);
                io.to(roomName).emit('auction:state', standardizedState);
                if (transitionInfo.phase === 'SET_COMPLETED') {
                    io.to(roomName).emit('auction:set_completed', {
                        seasonId: ctx.seasonId ? String(ctx.seasonId) : null,
                        setState: standardizedState.setState
                    });
                }
            }
        }
    } catch (error) {
        console.error('Error resolving turn:', error);
        try {
            await session.abortTransaction();
        } catch {
            // Transaction may already be aborted or never started
        }
    } finally {
        session.endSession();
    }
};

export const requeueUnsoldPlayer = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.AUCTION_BID });
        const { Player } = ctx.models;
        const { playerId } = req.body;
        if (!playerId) return res.status(400).json({ message: 'Player ID required' });

        const player = await Player.findOne({ _id: playerId, ...ctx.scopeFilter });
        if (!player) return res.status(404).json({ message: 'Player not found' });

        if (player.status !== 'UNSOLD') {
            return res.status(400).json({ message: `Player status is ${player.status}, must be UNSOLD` });
        }

        player.status = 'AVAILABLE';
        await player.save();

        const hydrated = hydrateSeasonPlayer(
            ctx.isSeasonOne ? player : await player.populate(SEASON_PLAYER_POPULATE)
        );
        res.json({ success: true, message: `Player ${hydrated.name} added back to queue` });
    } catch (error) {
        handleControllerError(res, error);
    }
};

export const startSet = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.AUCTION_BID });
        const payload = await startSetAuction(ctx, {
            setNumber: req.body?.setNumber,
            bidDurationSeconds: req.body?.bidDurationSeconds ?? req.body?.bidDuration,
            transitionDurationSeconds: req.body?.transitionDurationSeconds ?? req.body?.transitionDuration,
            rtmDurationSeconds: req.body?.rtmDurationSeconds ?? req.body?.rtmDecisionDuration
        });
        res.json({ success: true, state: payload });
    } catch (error) {
        handleControllerError(res, error);
    }
};

export const setMode = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.AUCTION_BID });
        const { mode } = req.body || {};
        const result = await updateAutomationMode(ctx, mode);
        res.json({ success: true, ...result });
    } catch (error) {
        handleControllerError(res, error);
    }
};

export const stopAutoSet = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.AUCTION_BID });
        const result = await updateAutomationMode(ctx, 'MANUAL');
        res.json({ success: true, ...result });
    } catch (error) {
        handleControllerError(res, error);
    }
};

export const toggleTrading = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.TRADE });
        const state = await getAuctionState(ctx);
        state.isTradingOpen = !state.isTradingOpen;
        await state.save();

        const io = getIO();
        if (io && ctx?.roomName) {
            io.to(ctx.roomName).emit('trading:status', {
                isOpen: state.isTradingOpen,
                seasonId: ctx.seasonId ? String(ctx.seasonId) : null,
                tournamentId: ctx.parentTournamentId ? String(ctx.parentTournamentId) : null
            });
        }

        res.json({ success: true, isTradingOpen: state.isTradingOpen });
    } catch (error) {
        handleControllerError(res, error);
    }
};
