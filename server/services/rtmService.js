import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Season from '../models/Season.js';
import SeasonTeam from '../models/SeasonTeam.js';
import SeasonPlayer from '../models/SeasonPlayer.js';
import SeasonAuctionState from '../models/SeasonAuctionState.js';
import { getIO, updateAuctionTimer } from '../socketHandler.js';
import { getSeasonContext, hydrateSeasonPlayer, SEASON_PLAYER_POPULATE } from '../utils/seasonContext.js';
import {
    assertTournamentWritable,
    recordTournamentAudit,
    TOURNAMENT_OPERATIONS
} from '../utils/tournamentPolicy.js';
import { computeAvailableRtmCards } from './retentionService.js';
import {
    resolveAcquisitionConfig,
    resolveRtmDecisionDurationSeconds,
    resolveAuthoritativePlayerOverseas,
    resolveAuthoritativeTeamCounts,
    roundCurrency
} from '../utils/acquisitionConfig.js';
import { buildAuctionPayload, recordPlayerCompletionAndMaybeStartTransition } from './auctionSetService.js';
import { resolveTeamLogo } from '../data/teams.js';

export class RtmError extends Error {
    constructor(message, statusCode = 400) {
        super(message);
        this.name = 'RtmError';
        this.statusCode = statusCode;
    }
}

function isTransactionUnsupportedError(err) {
    const msg = err?.message || '';
    return (
        err?.code === 20 ||
        err?.codeName === 'IllegalOperation' ||
        msg.includes('Transaction numbers are only allowed on a replica set') ||
        msg.includes('replica set')
    );
}

function getMinIncrement(currentBid) {
    if (currentBid >= 5) return 0.25;
    if (currentBid >= 2) return 0.20;
    if (currentBid >= 1) return 0.10;
    return 0.05;
}

export function validateTeamAcquisitionConstraints(
    teamDoc,
    hydratedPlayer,
    price,
    ctxOrLimits = null,
    rawPlayerDoc = null,
    authoritativeCounts = null
) {
    const isCtx = Boolean(ctxOrLimits && (ctxOrLimits.seasonDoc || ctxOrLimits.parentTournament || ctxOrLimits.isSeasonOne !== undefined));
    const limits = isCtx ? resolveAcquisitionConfig(ctxOrLimits) : (ctxOrLimits?.maxSquadSize ? ctxOrLimits : resolveAcquisitionConfig(null));
    const effectiveCtx = isCtx ? ctxOrLimits : { isSeasonOne: false };
    const isOverseas = resolveAuthoritativePlayerOverseas(effectiveCtx, rawPlayerDoc || hydratedPlayer, hydratedPlayer);

    const squadSize = Number(authoritativeCounts ? authoritativeCounts.squadSize : (teamDoc.squadSize || 0));
    const overseasCount = Number(authoritativeCounts ? authoritativeCounts.overseasCount : (teamDoc.overseasCount || 0));

    if (teamDoc.remainingPurse < price) {
        throw new RtmError(
            `Insufficient purse for ${teamDoc.code}: needs ₹${price} Cr but has ₹${teamDoc.remainingPurse} Cr.`,
            400
        );
    }
    if (squadSize >= limits.maxSquadSize) {
        throw new RtmError(`Squad size limit (${limits.maxSquadSize}) reached for ${teamDoc.code}.`, 400);
    }
    if (isOverseas && overseasCount >= limits.maxOverseas) {
        throw new RtmError(`Overseas player limit (${limits.maxOverseas}) reached for ${teamDoc.code}.`, 400);
    }

    return { limits, isOverseas, squadSize, overseasCount };
}

/**
 * Step 1: Checks if the current auctioned player is eligible for RTM after bidding ends.
 * Runs inside resolveAuctionTurn's MongoDB transaction.
 */
export async function openRtmOpportunityIfEligible(
    ctx,
    state,
    playerDoc,
    hydratedPlayer,
    highestBidderCode,
    originalBid,
    session,
    deps = {}
) {
    if (Number(ctx.seasonNumber ?? ctx.season ?? 1) < 2) return { rtmOpened: false };
    if (!ctx.seasonDoc?.retentionLocked) return { rtmOpened: false };
    if (!playerDoc.rtmEligible || !playerDoc.formerTeamCode) return { rtmOpened: false };
    if (playerDoc.formerTeamCode === highestBidderCode) return { rtmOpened: false };

    const { Team: SeasonTeamModel, Player: SeasonPlayerModel, AuctionState: SeasonAuctionStateModel } = ctx.models;

    const formerTeam = await SeasonTeamModel.findOne({
        seasonId: ctx.seasonId,
        code: playerDoc.formerTeamCode
    }).session(session);
    const highestBidderTeam = await SeasonTeamModel.findOne({
        seasonId: ctx.seasonId,
        code: highestBidderCode
    }).session(session);

    if (!formerTeam || !highestBidderTeam) return { rtmOpened: false };
    if (Number(formerTeam.remainingRtmCards || 0) < 1) return { rtmOpened: false };

    const formerCounts = await resolveAuthoritativeTeamCounts(
        ctx,
        deps.SeasonPlayer || SeasonPlayerModel,
        formerTeam,
        session
    );

    // Former team must actually be able to afford & fit the player at originalBid
    try {
        validateTeamAcquisitionConstraints(formerTeam, hydratedPlayer, originalBid, ctx, playerDoc, formerCounts);
    } catch (err) {
        if (err?.statusCode === 409) throw err;
        return { rtmOpened: false };
    }

    const now = new Date();
    const decisionDurationSeconds = resolveRtmDecisionDurationSeconds(ctx, state);
    const decisionEndsAt = new Date(now.getTime() + (decisionDurationSeconds * 1000));
    const txId = crypto.randomUUID();
    const rtmPayload = {
        active: true,
        phase: 'AWAITING_FORMER_DECISION_1',
        processing: false,
        txId,
        rtmAppliedTxId: null,
        playerId: playerDoc._id,
        formerTeamId: formerTeam._id,
        formerTeamCode: formerTeam.code,
        highestBidderTeamId: highestBidderTeam._id,
        highestBidderCode: highestBidderTeam.code,
        originalBid,
        counterBidAmount: null,
        finalPrice: null,
        winnerTeamCode: null,
        rtmCardConsumed: false,
        decisionDurationSeconds,
        stageStartedAt: now,
        decisionEndsAt,
        roundVersion: Number(state?.roundVersion || 0),
        startedAt: now,
        completedAt: null,
        decisionHistory: [{
            step: 'OPENED',
            actorUserId: null,
            teamCode: formerTeam.code,
            decision: 'RTM_OFFERED',
            amount: originalBid,
            timestamp: now
        }]
    };

    const updatedState = await SeasonAuctionStateModel.findOneAndUpdate(
        {
            _id: state._id,
            seasonId: ctx.seasonId,
            status: { $in: ['ACTIVE', 'RESOLVING'] },
            currentPlayer: playerDoc._id
        },
        {
            $set: {
                status: 'PAUSED',
                timerEndsAt: null,
                rtmState: rtmPayload,
                ...(state?.setState?.active ? { 'setState.status': 'RTM_PENDING' } : {})
            }
        },
        { new: true, session }
    );

    if (!updatedState) return { rtmOpened: false };

    return {
        rtmOpened: true,
        state: updatedState,
        rtmState: updatedState.rtmState,
        player: hydratedPlayer
    };
}

/**
 * Shared atomic completion inside an active MongoDB transaction.
 * Consumes 1 RTM card ONLY when winnerTeamCode === formerTeamCode via RTM.
 */
async function completeRtmSale({
    ctx,
    tournament,
    stateDoc,
    winnerTeamCode,
    finalPrice,
    consumeRtmCard,
    outcomeForFormer,
    SeasonTeamModel,
    SeasonPlayerModel,
    SeasonAuctionStateModel,
    TournamentModel,
    actorUserId,
    session
}) {
    const rtm = stateDoc.rtmState;
    const playerDoc = await SeasonPlayerModel.findOne({
        _id: rtm.playerId,
        seasonId: tournament._id
    }).populate(SEASON_PLAYER_POPULATE).session(session);

    if (!playerDoc) throw new RtmError('RTM player no longer exists.', 404);
    if (playerDoc.status === 'SOLD' || playerDoc.rtmAppliedTxId === rtm.txId) {
        throw new RtmError('RTM sale already applied for this player.', 409);
    }

    const hydratedPlayer = hydrateSeasonPlayer(playerDoc);
    const winningTeam = await SeasonTeamModel.findOne({
        seasonId: tournament._id,
        code: winnerTeamCode
    }).session(session);
    if (!winningTeam) throw new RtmError(`Winning team ${winnerTeamCode} not found.`, 404);

    const formerTeam = String(rtm.formerTeamCode) === String(winnerTeamCode)
        ? winningTeam
        : await SeasonTeamModel.findOne({
            seasonId: tournament._id,
            code: rtm.formerTeamCode
        }).session(session);

    const effectiveCtx = ctx || {
        isSeasonOne: false,
        seasonId: tournament._id,
        seasonDoc: tournament,
        parentTournament: null,
        scopeFilter: { seasonId: tournament._id }
    };
    const winningCounts = await resolveAuthoritativeTeamCounts(effectiveCtx, SeasonPlayerModel, winningTeam, session);
    const { isOverseas } = validateTeamAcquisitionConstraints(
        winningTeam,
        hydratedPlayer,
        finalPrice,
        effectiveCtx,
        playerDoc,
        winningCounts
    );

    if (consumeRtmCard) {
        if (!formerTeam || Number(formerTeam.remainingRtmCards || 0) < 1) {
            throw new RtmError(`Former team ${rtm.formerTeamCode} has no remaining RTM cards.`, 400);
        }
        formerTeam.usedRtmCards = Number(formerTeam.usedRtmCards || 0) + 1;
        const calc = computeAvailableRtmCards(formerTeam, tournament.retentionConfig);
        formerTeam.remainingRtmCards = calc.availableRtm;
    }

    // Deduct purse & update winning squad using authoritative counts
    winningTeam.remainingPurse = roundCurrency(winningTeam.remainingPurse - finalPrice);
    winningTeam.totalSpent = roundCurrency((winningTeam.totalSpent || 0) + finalPrice);
    winningTeam.squadSize = winningCounts.squadSize + 1;
    winningTeam.overseasCount = winningCounts.overseasCount + (isOverseas ? 1 : 0);
    if (!Array.isArray(winningTeam.playersBought)) winningTeam.playersBought = [];
    if (!winningTeam.playersBought.some((id) => String(id) === String(playerDoc._id))) {
        winningTeam.playersBought.push(playerDoc._id);
    }

    if (formerTeam) {
        formerTeam.rtmHistory.push({
            txId: rtm.txId,
            player: playerDoc._id,
            initialBid: rtm.originalBid,
            counterBid: rtm.counterBidAmount ?? null,
            finalPrice,
            outcome: outcomeForFormer,
            rtmCardConsumed: Boolean(consumeRtmCard),
            timestamp: new Date()
        });
    }

    await winningTeam.save({ session });
    if (formerTeam && String(formerTeam._id) !== String(winningTeam._id)) {
        await formerTeam.save({ session });
    }

    // Update SeasonPlayer ownership
    playerDoc.status = 'SOLD';
    playerDoc.soldToTeam = winningTeam.code;
    playerDoc.soldPrice = finalPrice;
    playerDoc.rtmAppliedTxId = rtm.txId;
    await playerDoc.save({ session });

    // Complete SeasonAuctionState RTM state
    const completedAt = new Date();
    const updatedAuctionState = await SeasonAuctionStateModel.findByIdAndUpdate(
        stateDoc._id,
        {
            $set: {
                status: 'SOLD',
                highestBidder: winningTeam.code,
                currentBid: finalPrice,
                timerEndsAt: null,
                'rtmState.active': false,
                'rtmState.phase': 'COMPLETED',
                'rtmState.processing': false,
                'rtmState.rtmAppliedTxId': rtm.txId,
                'rtmState.finalPrice': finalPrice,
                'rtmState.winnerTeamCode': winningTeam.code,
                'rtmState.rtmCardConsumed': Boolean(consumeRtmCard),
                'rtmState.decisionEndsAt': null,
                'rtmState.completedAt': completedAt
            }
        },
        { new: true, session }
    );

    // Record player completion & start inter-player transition (or SET_COMPLETED) when set automation is active
    const transitionOutcome = await recordPlayerCompletionAndMaybeStartTransition({
        state: updatedAuctionState,
        ctx: effectiveCtx,
        resultSummary: {
            playerId: playerDoc._id,
            playerName: hydratedPlayer?.name || 'Unknown Player',
            role: hydratedPlayer?.role || null,
            country: hydratedPlayer?.country || null,
            outcome: 'SOLD',
            winningTeamCode: winningTeam.code,
            winningTeamName: winningTeam.name,
            finalPrice,
            viaRtm: Boolean(consumeRtmCard),
            completedAt
        },
        session
    });
    await updatedAuctionState.save({ session });

    if (actorUserId) {
        await recordTournamentAudit(TournamentModel, tournament._id, {
            adminId: actorUserId,
            operation: 'RTM_SALE_COMPLETED',
            reason: `RTM ${outcomeForFormer}: ${hydratedPlayer.name} sold to ${winningTeam.code} for ₹${finalPrice} Cr`,
            affectedCollection: 'SeasonPlayer',
            affectedIds: [String(playerDoc._id), String(winningTeam._id)],
            after: {
                txId: rtm.txId,
                winnerTeamCode: winningTeam.code,
                finalPrice,
                rtmCardConsumed: Boolean(consumeRtmCard),
                outcomeForFormer
            }
        }, session);
    }

    return {
        auctionState: updatedAuctionState,
        transitionOutcome,
        player: hydrateSeasonPlayer(playerDoc),
        winningTeam: { id: winningTeam.code, name: winningTeam.name, logo: resolveTeamLogo(winningTeam.code, winningTeam.logo) },
        formerTeamRemainingRtmCards: formerTeam ? formerTeam.remainingRtmCards : null,
        finalPrice,
        rtmCardConsumed: Boolean(consumeRtmCard),
        outcomeForFormer
    };
}

/**
 * View active RTM state for a tournament.
 */
export async function getActiveRtmState(seasonId, deps = {}) {
    const SeasonAuctionStateModel = deps.SeasonAuctionState || SeasonAuctionState;
    const ctx = await getSeasonContext(seasonId, deps);
    if (Number(ctx.seasonNumber ?? ctx.season ?? 1) < 2) {
        throw new RtmError('RTM is only available on Season 2+ editions.', 400);
    }
    const state = await SeasonAuctionStateModel.findOne({ seasonId: ctx.seasonId })
        .populate({ path: 'rtmState.playerId', populate: SEASON_PLAYER_POPULATE });
    if (!state) return { active: false, phase: 'NONE' };
    const rtmObj = state.rtmState?.toObject ? state.rtmState.toObject() : { ...state.rtmState };
    if (rtmObj?.playerId) {
        rtmObj.player = hydrateSeasonPlayer(rtmObj.playerId);
    }
    rtmObj.serverTime = Date.now();
    return rtmObj;
}

/**
 * Step 2: Former team submits first RTM decision (ACCEPT | DECLINE).
 */
export async function submitFormerDecision1(seasonId, teamCode, decision, actorUser, deps = {}) {
    const normalizedDecision = String(decision || '').toUpperCase();
    if (!['ACCEPT', 'DECLINE'].includes(normalizedDecision)) {
        throw new RtmError('Decision must be ACCEPT or DECLINE.', 400);
    }

    const mongooseLib = deps.mongoose || mongoose;
    const SeasonModel = deps.Season || deps.Tournament || Season;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;
    const SeasonAuctionStateModel = deps.SeasonAuctionState || SeasonAuctionState;

    const ctx = await getSeasonContext(seasonId, deps);
    if (Number(ctx.seasonNumber ?? ctx.season ?? 1) < 2) throw new RtmError('RTM is only supported on Season 2+ editions.', 400);
    assertTournamentWritable(ctx.seasonDoc, TOURNAMENT_OPERATIONS.RTM, {
        userRole: actorUser?.role,
        adminId: actorUser?.userId
    });

    const normalizedCode = String(teamCode || '').toUpperCase();
    const session = await mongooseLib.startSession();
    let outcomePayload = null;

    try {
        await session.withTransaction(async () => {
            const now = new Date();
            const lockedState = await SeasonAuctionStateModel.findOneAndUpdate(
                {
                    seasonId: ctx.seasonId,
                    'rtmState.active': true,
                    'rtmState.phase': 'AWAITING_FORMER_DECISION_1',
                    'rtmState.formerTeamCode': normalizedCode,
                    'rtmState.processing': false,
                    $or: [
                        { 'rtmState.decisionEndsAt': null },
                        { 'rtmState.decisionEndsAt': { $gt: now } }
                    ]
                },
                { $set: { 'rtmState.processing': true } },
                { new: true, session }
            );

            if (!lockedState) {
                const current = await SeasonAuctionStateModel.findOne({ seasonId: ctx.seasonId }).session(session);
                if (current?.rtmState?.decisionEndsAt && new Date(current.rtmState.decisionEndsAt) <= now) {
                    throw new RtmError('RTM decision window expired.', 409);
                }
                throw new RtmError('No pending first RTM decision for your team, or decision already submitted.', 409);
            }

            lockedState.rtmState.decisionHistory.push({
                step: 'FORMER_DECISION_1',
                actorUserId: actorUser?.userId || null,
                teamCode: normalizedCode,
                decision: normalizedDecision,
                amount: lockedState.rtmState.originalBid,
                timestamp: new Date()
            });
            await lockedState.save({ session });

            if (normalizedDecision === 'DECLINE') {
                const saleRes = await completeRtmSale({
                    ctx,
                    tournament: ctx.seasonDoc,
                    stateDoc: lockedState,
                    winnerTeamCode: lockedState.rtmState.highestBidderCode,
                    finalPrice: lockedState.rtmState.originalBid,
                    consumeRtmCard: false,
                    outcomeForFormer: 'DECLINED',
                    SeasonTeamModel,
                    SeasonPlayerModel,
                    SeasonAuctionStateModel,
                    TournamentModel: SeasonModel,
                    actorUserId: actorUser?.userId,
                    session
                });
                outcomePayload = { type: 'DECLINED_SALE', ...saleRes };
                return;
            }

            // ACCEPT -> validate former team still has RTM card & purse, then move to Step 3
            const formerTeam = await SeasonTeamModel.findOne({
                seasonId: ctx.seasonId,
                code: normalizedCode
            }).session(session);
            if (!formerTeam || Number(formerTeam.remainingRtmCards || 0) < 1) {
                throw new RtmError('Insufficient RTM cards remaining.', 400);
            }
            if (formerTeam.remainingPurse < lockedState.rtmState.originalBid) {
                throw new RtmError('Insufficient purse to match original bid.', 400);
            }

            const rtmDurationSeconds = Number(
                lockedState.rtmState?.decisionDurationSeconds ||
                resolveRtmDecisionDurationSeconds(ctx, lockedState)
            );
            const nextStageStart = new Date();
            const nextDecisionEndsAt = new Date(nextStageStart.getTime() + (rtmDurationSeconds * 1000));

            const nextState = await SeasonAuctionStateModel.findByIdAndUpdate(
                lockedState._id,
                {
                    $set: {
                        'rtmState.phase': 'AWAITING_HIGHEST_BIDDER_COUNTER',
                        'rtmState.processing': false,
                        'rtmState.decisionDurationSeconds': rtmDurationSeconds,
                        'rtmState.stageStartedAt': nextStageStart,
                        'rtmState.decisionEndsAt': nextDecisionEndsAt
                    }
                },
                { new: true, session }
            );
            outcomePayload = {
                type: 'AWAITING_COUNTER',
                rtmState: nextState.rtmState
            };
        });
    } catch (err) {
        if (isTransactionUnsupportedError(err)) {
            throw new RtmError('MongoDB replica set transactions are required for RTM.', 503);
        }
        throw err;
    } finally {
        await session.endSession();
    }

    const timerUpdater = deps.updateAuctionTimer || updateAuctionTimer;
    if (outcomePayload.type === 'DECLINED_SALE') {
        const trans = outcomePayload.transitionOutcome;
        if (trans?.phase === 'TRANSITION' && trans?.transitionDeadline) {
            timerUpdater(trans.transitionDeadline, ctx.roomName, ctx.seasonId, { kind: 'TRANSITION' });
        } else {
            timerUpdater(null, ctx.roomName, ctx.seasonId);
        }
    } else if (outcomePayload.rtmState?.decisionEndsAt) {
        timerUpdater(outcomePayload.rtmState.decisionEndsAt, ctx.roomName, ctx.seasonId, { kind: 'RTM_DECISION' });
    }

    const io = deps.io !== undefined ? deps.io : getIO();
    if (io) {
        if (outcomePayload.type === 'DECLINED_SALE') {
            io.to(ctx.roomName).emit('rtm:former_decision_1', {
                seasonId: String(ctx.seasonId),
                playerId: outcomePayload.player?._id ? String(outcomePayload.player._id) : null,
                txId: outcomePayload.auctionState?.rtmState?.txId || null,
                roundVersion: Number(outcomePayload.auctionState?.roundVersion || 0),
                decision: 'DECLINE',
                formerTeamCode: normalizedCode
            });
            io.to(ctx.roomName).emit('rtm:completed', {
                seasonId: String(ctx.seasonId),
                playerId: outcomePayload.player?._id ? String(outcomePayload.player._id) : null,
                txId: outcomePayload.auctionState?.rtmState?.txId || null,
                roundVersion: Number(outcomePayload.auctionState?.roundVersion || 0),
                ...outcomePayload
            });
            io.to(ctx.roomName).emit('playerSold', {
                seasonId: String(ctx.seasonId),
                player: outcomePayload.player,
                soldTo: outcomePayload.winningTeam,
                price: outcomePayload.finalPrice,
                isSold: true
            });
            const teams = await SeasonTeamModel.find(ctx.scopeFilter);
            const stateDoc = await SeasonAuctionStateModel.findById(outcomePayload.auctionState._id)
                .populate({ path: 'currentPlayer', populate: SEASON_PLAYER_POPULATE });
            const payload = await buildAuctionPayload(stateDoc, teams, ctx);
            io.to(ctx.roomName).emit('auction:state', payload);
            if (outcomePayload.transitionOutcome?.phase === 'SET_COMPLETED') {
                io.to(ctx.roomName).emit('auction:set_completed', { seasonId: String(ctx.seasonId), setState: payload.setState });
            }
        } else {
            const rtmObj = outcomePayload.rtmState?.toObject ? outcomePayload.rtmState.toObject() : outcomePayload.rtmState;
            let hydratedRtmPlayer = null;
            if (rtmObj?.playerId) {
                const pDoc = await SeasonPlayerModel.findOne({ _id: rtmObj.playerId, seasonId: ctx.seasonId })
                    .populate(SEASON_PLAYER_POPULATE)
                    .lean();
                hydratedRtmPlayer = pDoc ? hydrateSeasonPlayer(pDoc) : null;
            }
            const enrichedRtmState = {
                ...rtmObj,
                ...(hydratedRtmPlayer ? { player: hydratedRtmPlayer } : {}),
                serverTime: Date.now()
            };
            io.to(ctx.roomName).emit('rtm:former_decision_1', {
                seasonId: String(ctx.seasonId),
                playerId: rtmObj?.playerId ? String(rtmObj.playerId) : null,
                txId: rtmObj?.txId || null,
                roundVersion: Number(rtmObj?.roundVersion || 0),
                decision: 'ACCEPT',
                formerTeamCode: normalizedCode,
                ...(hydratedRtmPlayer ? { player: hydratedRtmPlayer } : {}),
                rtmState: enrichedRtmState
            });
            io.to(ctx.roomName).emit('rtm:counter_opportunity', {
                seasonId: String(ctx.seasonId),
                playerId: rtmObj?.playerId ? String(rtmObj.playerId) : null,
                txId: rtmObj?.txId || null,
                roundVersion: Number(rtmObj?.roundVersion || 0),
                ...(hydratedRtmPlayer ? { player: hydratedRtmPlayer } : {}),
                rtmState: enrichedRtmState
            });
        }
    }

    return outcomePayload;
}

/**
 * Step 3: Highest bidder submits one counter increase or declines (INCREASE | DECLINE).
 */
export async function submitHighestBidderCounter(
    seasonId,
    teamCode,
    action,
    counterBidAmount,
    actorUser,
    deps = {}
) {
    const normalizedAction = String(action || '').toUpperCase();
    if (!['INCREASE', 'DECLINE'].includes(normalizedAction)) {
        throw new RtmError('Action must be INCREASE or DECLINE.', 400);
    }

    const mongooseLib = deps.mongoose || mongoose;
    const SeasonModel = deps.Season || deps.Tournament || Season;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;
    const SeasonAuctionStateModel = deps.SeasonAuctionState || SeasonAuctionState;

    const ctx = await getSeasonContext(seasonId, deps);
    if (Number(ctx.seasonNumber ?? ctx.season ?? 1) < 2) throw new RtmError('RTM is only supported on Season 2+ editions.', 400);
    assertTournamentWritable(ctx.seasonDoc, TOURNAMENT_OPERATIONS.RTM, {
        userRole: actorUser?.role,
        adminId: actorUser?.userId
    });

    const normalizedCode = String(teamCode || '').toUpperCase();
    const session = await mongooseLib.startSession();
    let outcomePayload = null;

    try {
        await session.withTransaction(async () => {
            const now = new Date();
            const lockedState = await SeasonAuctionStateModel.findOneAndUpdate(
                {
                    seasonId: ctx.seasonId,
                    'rtmState.active': true,
                    'rtmState.phase': 'AWAITING_HIGHEST_BIDDER_COUNTER',
                    'rtmState.highestBidderCode': normalizedCode,
                    'rtmState.processing': false,
                    $or: [
                        { 'rtmState.decisionEndsAt': null },
                        { 'rtmState.decisionEndsAt': { $gt: now } }
                    ]
                },
                { $set: { 'rtmState.processing': true } },
                { new: true, session }
            );

            if (!lockedState) {
                const current = await SeasonAuctionStateModel.findOne({ seasonId: ctx.seasonId }).session(session);
                if (current?.rtmState?.decisionEndsAt && new Date(current.rtmState.decisionEndsAt) <= now) {
                    throw new RtmError('Counter-bid decision window expired.', 409);
                }
                throw new RtmError('No pending counter opportunity for your team, or counter already submitted.', 409);
            }

            if (normalizedAction === 'DECLINE') {
                lockedState.rtmState.decisionHistory.push({
                    step: 'HIGHEST_BIDDER_COUNTER',
                    actorUserId: actorUser?.userId || null,
                    teamCode: normalizedCode,
                    decision: 'DECLINE',
                    amount: lockedState.rtmState.originalBid,
                    timestamp: new Date()
                });
                await lockedState.save({ session });

                const saleRes = await completeRtmSale({
                    ctx,
                    tournament: ctx.seasonDoc,
                    stateDoc: lockedState,
                    winnerTeamCode: lockedState.rtmState.formerTeamCode,
                    finalPrice: lockedState.rtmState.originalBid,
                    consumeRtmCard: true,
                    outcomeForFormer: 'WON',
                    SeasonTeamModel,
                    SeasonPlayerModel,
                    SeasonAuctionStateModel,
                    TournamentModel: SeasonModel,
                    actorUserId: actorUser?.userId,
                    session
                });
                outcomePayload = { type: 'FORMER_WON_AT_ORIGINAL', ...saleRes };
                return;
            }

            // INCREASE -> validate new counter bid
            const parsedCounter = Math.round(parseFloat(counterBidAmount) * 100) / 100;
            const originalBid = Number(lockedState.rtmState.originalBid);
            const minRequired = Math.round((originalBid + getMinIncrement(originalBid)) * 100) / 100;

            if (!Number.isFinite(parsedCounter) || parsedCounter < minRequired) {
                throw new RtmError(`Counter bid must be at least ₹${minRequired} Cr.`, 400);
            }

            const bidderTeam = await SeasonTeamModel.findOne({
                seasonId: ctx.seasonId,
                code: normalizedCode
            }).session(session);
            const playerDoc = await SeasonPlayerModel.findOne({
                _id: lockedState.rtmState.playerId,
                seasonId: ctx.seasonId
            }).populate(SEASON_PLAYER_POPULATE).session(session);

            if (!bidderTeam || !playerDoc) throw new RtmError('Team or player not found.', 404);
            const bidderCounts = await resolveAuthoritativeTeamCounts(ctx, SeasonPlayerModel, bidderTeam, session);
            validateTeamAcquisitionConstraints(bidderTeam, hydrateSeasonPlayer(playerDoc), parsedCounter, ctx, playerDoc, bidderCounts);

            const rtmDurationSeconds = Number(
                lockedState.rtmState?.decisionDurationSeconds ||
                resolveRtmDecisionDurationSeconds(ctx, lockedState)
            );
            const nextStageStart = new Date();
            const nextDecisionEndsAt = new Date(nextStageStart.getTime() + (rtmDurationSeconds * 1000));

            lockedState.rtmState.decisionHistory.push({
                step: 'HIGHEST_BIDDER_COUNTER',
                actorUserId: actorUser?.userId || null,
                teamCode: normalizedCode,
                decision: 'INCREASE',
                amount: parsedCounter,
                timestamp: nextStageStart
            });
            lockedState.rtmState.counterBidAmount = parsedCounter;
            lockedState.rtmState.phase = 'AWAITING_FORMER_FINAL_DECISION';
            lockedState.rtmState.processing = false;
            lockedState.rtmState.decisionDurationSeconds = rtmDurationSeconds;
            lockedState.rtmState.stageStartedAt = nextStageStart;
            lockedState.rtmState.decisionEndsAt = nextDecisionEndsAt;
            await lockedState.save({ session });

            outcomePayload = {
                type: 'AWAITING_FORMER_FINAL',
                rtmState: lockedState.rtmState
            };
        });
    } catch (err) {
        if (isTransactionUnsupportedError(err)) {
            throw new RtmError('MongoDB replica set transactions are required for RTM.', 503);
        }
        throw err;
    } finally {
        await session.endSession();
    }

    const timerUpdater = deps.updateAuctionTimer || updateAuctionTimer;
    if (outcomePayload.type === 'FORMER_WON_AT_ORIGINAL') {
        const trans = outcomePayload.transitionOutcome;
        if (trans?.phase === 'TRANSITION' && trans?.transitionDeadline) {
            timerUpdater(trans.transitionDeadline, ctx.roomName, ctx.seasonId, { kind: 'TRANSITION' });
        } else {
            timerUpdater(null, ctx.roomName, ctx.seasonId);
        }
    } else if (outcomePayload.rtmState?.decisionEndsAt) {
        timerUpdater(outcomePayload.rtmState.decisionEndsAt, ctx.roomName, ctx.seasonId, { kind: 'RTM_DECISION' });
    }

    const io = deps.io !== undefined ? deps.io : getIO();
    if (io) {
        if (outcomePayload.type === 'FORMER_WON_AT_ORIGINAL') {
            io.to(ctx.roomName).emit('rtm:completed', {
                seasonId: String(ctx.seasonId),
                playerId: outcomePayload.player?._id ? String(outcomePayload.player._id) : null,
                txId: outcomePayload.auctionState?.rtmState?.txId || null,
                roundVersion: Number(outcomePayload.auctionState?.roundVersion || 0),
                ...outcomePayload
            });
            io.to(ctx.roomName).emit('rtm:cards_updated', {
                seasonId: String(ctx.seasonId),
                tournamentId: String(ctx.seasonId),
                teamCode: outcomePayload.winningTeam.id,
                remainingRtmCards: outcomePayload.formerTeamRemainingRtmCards
            });
            io.to(ctx.roomName).emit('playerSold', {
                seasonId: String(ctx.seasonId),
                player: outcomePayload.player,
                soldTo: outcomePayload.winningTeam,
                price: outcomePayload.finalPrice,
                isSold: true
            });
            const teams = await SeasonTeamModel.find(ctx.scopeFilter);
            const stateDoc = await SeasonAuctionStateModel.findById(outcomePayload.auctionState._id)
                .populate({ path: 'currentPlayer', populate: SEASON_PLAYER_POPULATE });
            const payload = await buildAuctionPayload(stateDoc, teams, ctx);
            io.to(ctx.roomName).emit('auction:state', payload);
            if (outcomePayload.transitionOutcome?.phase === 'SET_COMPLETED') {
                io.to(ctx.roomName).emit('auction:set_completed', { seasonId: String(ctx.seasonId), setState: payload.setState });
            }
        } else {
            const rtmObj = outcomePayload.rtmState?.toObject ? outcomePayload.rtmState.toObject() : outcomePayload.rtmState;
            let hydratedRtmPlayer = null;
            if (rtmObj?.playerId) {
                const pDoc = await SeasonPlayerModel.findOne({ _id: rtmObj.playerId, seasonId: ctx.seasonId })
                    .populate(SEASON_PLAYER_POPULATE)
                    .lean();
                hydratedRtmPlayer = pDoc ? hydrateSeasonPlayer(pDoc) : null;
            }
            const enrichedRtmState = {
                ...rtmObj,
                ...(hydratedRtmPlayer ? { player: hydratedRtmPlayer } : {}),
                serverTime: Date.now()
            };
            io.to(ctx.roomName).emit('rtm:counter_submitted', {
                seasonId: String(ctx.seasonId),
                playerId: rtmObj?.playerId ? String(rtmObj.playerId) : null,
                txId: rtmObj?.txId || null,
                roundVersion: Number(rtmObj?.roundVersion || 0),
                ...(hydratedRtmPlayer ? { player: hydratedRtmPlayer } : {}),
                rtmState: enrichedRtmState
            });
        }
    }

    return outcomePayload;
}

/**
 * Step 4: Former team submits final decision on increased counter bid (ACCEPT | REJECT).
 */
export async function submitFormerFinalDecision(seasonId, teamCode, decision, actorUser, deps = {}) {
    const normalizedDecision = String(decision || '').toUpperCase();
    if (!['ACCEPT', 'REJECT'].includes(normalizedDecision)) {
        throw new RtmError('Final decision must be ACCEPT or REJECT.', 400);
    }

    const mongooseLib = deps.mongoose || mongoose;
    const SeasonModel = deps.Season || deps.Tournament || Season;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;
    const SeasonAuctionStateModel = deps.SeasonAuctionState || SeasonAuctionState;

    const ctx = await getSeasonContext(seasonId, deps);
    if (Number(ctx.seasonNumber ?? ctx.season ?? 1) < 2) throw new RtmError('RTM is only supported on Season 2+ editions.', 400);
    assertTournamentWritable(ctx.seasonDoc, TOURNAMENT_OPERATIONS.RTM, {
        userRole: actorUser?.role,
        adminId: actorUser?.userId
    });

    const normalizedCode = String(teamCode || '').toUpperCase();
    const session = await mongooseLib.startSession();
    let outcomePayload = null;

    try {
        await session.withTransaction(async () => {
            const now = new Date();
            const lockedState = await SeasonAuctionStateModel.findOneAndUpdate(
                {
                    seasonId: ctx.seasonId,
                    'rtmState.active': true,
                    'rtmState.phase': 'AWAITING_FORMER_FINAL_DECISION',
                    'rtmState.formerTeamCode': normalizedCode,
                    'rtmState.processing': false,
                    $or: [
                        { 'rtmState.decisionEndsAt': null },
                        { 'rtmState.decisionEndsAt': { $gt: now } }
                    ]
                },
                { $set: { 'rtmState.processing': true } },
                { new: true, session }
            );

            if (!lockedState) {
                const current = await SeasonAuctionStateModel.findOne({ seasonId: ctx.seasonId }).session(session);
                if (current?.rtmState?.decisionEndsAt && new Date(current.rtmState.decisionEndsAt) <= now) {
                    throw new RtmError('Final RTM decision window expired.', 409);
                }
                throw new RtmError('No pending final RTM decision for your team, or decision already submitted.', 409);
            }

            const counterPrice = Number(lockedState.rtmState.counterBidAmount);
            lockedState.rtmState.decisionHistory.push({
                step: 'FORMER_FINAL_DECISION',
                actorUserId: actorUser?.userId || null,
                teamCode: normalizedCode,
                decision: normalizedDecision,
                amount: counterPrice,
                timestamp: new Date()
            });
            await lockedState.save({ session });

            if (normalizedDecision === 'ACCEPT') {
                const saleRes = await completeRtmSale({
                    ctx,
                    tournament: ctx.seasonDoc,
                    stateDoc: lockedState,
                    winnerTeamCode: lockedState.rtmState.formerTeamCode,
                    finalPrice: counterPrice,
                    consumeRtmCard: true,
                    outcomeForFormer: 'WON',
                    SeasonTeamModel,
                    SeasonPlayerModel,
                    SeasonAuctionStateModel,
                    TournamentModel: SeasonModel,
                    actorUserId: actorUser?.userId,
                    session
                });
                outcomePayload = { type: 'FORMER_WON_AT_COUNTER', ...saleRes };
            } else {
                const saleRes = await completeRtmSale({
                    ctx,
                    tournament: ctx.seasonDoc,
                    stateDoc: lockedState,
                    winnerTeamCode: lockedState.rtmState.highestBidderCode,
                    finalPrice: counterPrice,
                    consumeRtmCard: false,
                    outcomeForFormer: 'LOST',
                    SeasonTeamModel,
                    SeasonPlayerModel,
                    SeasonAuctionStateModel,
                    TournamentModel: SeasonModel,
                    actorUserId: actorUser?.userId,
                    session
                });
                outcomePayload = { type: 'HIGHEST_BIDDER_WON_AT_COUNTER', ...saleRes };
            }
        });
    } catch (err) {
        if (isTransactionUnsupportedError(err)) {
            throw new RtmError('MongoDB replica set transactions are required for RTM.', 503);
        }
        throw err;
    } finally {
        await session.endSession();
    }

    const timerUpdater = deps.updateAuctionTimer || updateAuctionTimer;
    const trans = outcomePayload.transitionOutcome;
    if (trans?.phase === 'TRANSITION' && trans?.transitionDeadline) {
        timerUpdater(trans.transitionDeadline, ctx.roomName, ctx.seasonId, { kind: 'TRANSITION' });
    } else {
        timerUpdater(null, ctx.roomName, ctx.seasonId);
    }

    const io = deps.io !== undefined ? deps.io : getIO();
    if (io) {
        io.to(ctx.roomName).emit('rtm:former_final_decision', {
            seasonId: String(ctx.seasonId),
            playerId: outcomePayload.player?._id ? String(outcomePayload.player._id) : null,
            txId: outcomePayload.auctionState?.rtmState?.txId || null,
            roundVersion: Number(outcomePayload.auctionState?.roundVersion || 0),
            decision: normalizedDecision,
            formerTeamCode: normalizedCode,
            finalPrice: outcomePayload.finalPrice
        });
        io.to(ctx.roomName).emit('rtm:completed', {
            seasonId: String(ctx.seasonId),
            playerId: outcomePayload.player?._id ? String(outcomePayload.player._id) : null,
            txId: outcomePayload.auctionState?.rtmState?.txId || null,
            roundVersion: Number(outcomePayload.auctionState?.roundVersion || 0),
            ...outcomePayload
        });
        if (outcomePayload.rtmCardConsumed) {
            io.to(ctx.roomName).emit('rtm:cards_updated', {
                seasonId: String(ctx.seasonId),
                tournamentId: String(ctx.seasonId),
                teamCode: normalizedCode,
                remainingRtmCards: outcomePayload.formerTeamRemainingRtmCards
            });
        }
        io.to(ctx.roomName).emit('playerSold', {
            seasonId: String(ctx.seasonId),
            player: outcomePayload.player,
            soldTo: outcomePayload.winningTeam,
            price: outcomePayload.finalPrice,
            isSold: true
        });
        const teams = await SeasonTeamModel.find(ctx.scopeFilter);
        const stateDoc = await SeasonAuctionStateModel.findById(outcomePayload.auctionState._id)
            .populate({ path: 'currentPlayer', populate: SEASON_PLAYER_POPULATE });
        const payload = await buildAuctionPayload(stateDoc, teams, ctx);
        io.to(ctx.roomName).emit('auction:state', payload);
        if (outcomePayload.transitionOutcome?.phase === 'SET_COMPLETED') {
            io.to(ctx.roomName).emit('auction:set_completed', { seasonId: String(ctx.seasonId), setState: payload.setState });
        }
    }

    return outcomePayload;
}

/**
 * Resolves an expired active RTM stage atomically inside a MongoDB transaction.
 * Timeout rules:
 *  - AWAITING_FORMER_DECISION_1 -> Former team declines RTM (Highest bidder wins at originalBid, 0 RTM consumed)
 *  - AWAITING_HIGHEST_BIDDER_COUNTER -> Highest bidder keeps valid original price (Former team wins via RTM at originalBid, 1 RTM consumed)
 *  - AWAITING_FORMER_FINAL_DECISION -> Former team declines counter price (Highest bidder wins at counterBidAmount, 0 RTM consumed)
 */
export async function resolveExpiredRtmDecision(
    triggeredByTimer = false,
    seasonIdParam = null,
    roomNameOverride = null,
    deps = {}
) {
    const mongooseLib = deps.mongoose || mongoose;
    const SeasonModel = deps.Season || deps.Tournament || Season;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;
    const SeasonAuctionStateModel = deps.SeasonAuctionState || SeasonAuctionState;

    const ctx = seasonIdParam ? await getSeasonContext(seasonIdParam, deps) : null;
    if (!ctx || Number(ctx.seasonNumber ?? ctx.season ?? 1) < 2) {
        return { resolved: false, reason: 'invalid_context' };
    }
    if (ctx.seasonDoc?.status === 'CLOSED' || ctx.seasonDoc?.status === 'ARCHIVED' || ctx.seasonDoc?.seasonPhase === 'SEASON_ENDED') {
        return { resolved: false, reason: 'read_only_season' };
    }

    const roomName = roomNameOverride || ctx.roomName;
    const session = await mongooseLib.startSession();
    let outcomePayload = null;
    let timedOutPhase = null;

    try {
        await session.withTransaction(async () => {
            const now = deps.now ? new Date(deps.now) : new Date();
            const claimFilter = {
                seasonId: ctx.seasonId,
                'rtmState.active': true,
                'rtmState.processing': false,
                ...(deps.expectedResetGeneration != null
                    ? Number(deps.expectedResetGeneration) === 0
                        ? { $or: [{ resetGeneration: 0 }, { resetGeneration: { $exists: false } }] }
                        : { resetGeneration: Number(deps.expectedResetGeneration) }
                    : {}),
                ...(triggeredByTimer ? { 'rtmState.decisionEndsAt': { $ne: null, $lte: now } } : {})
            };

            const lockedState = await SeasonAuctionStateModel.findOneAndUpdate(
                claimFilter,
                { $set: { 'rtmState.processing': true } },
                { new: true, session }
            );

            if (!lockedState || !lockedState.rtmState?.active) {
                return;
            }

            timedOutPhase = lockedState.rtmState.phase;

            if (timedOutPhase === 'AWAITING_FORMER_DECISION_1') {
                lockedState.rtmState.decisionHistory.push({
                    step: 'FORMER_DECISION_1',
                    actorUserId: null,
                    teamCode: lockedState.rtmState.formerTeamCode,
                    decision: 'TIMEOUT_DECLINE',
                    amount: lockedState.rtmState.originalBid,
                    timestamp: now
                });
                await lockedState.save({ session });

                const saleRes = await completeRtmSale({
                    ctx,
                    tournament: ctx.seasonDoc,
                    stateDoc: lockedState,
                    winnerTeamCode: lockedState.rtmState.highestBidderCode,
                    finalPrice: lockedState.rtmState.originalBid,
                    consumeRtmCard: false,
                    outcomeForFormer: 'DECLINED',
                    SeasonTeamModel,
                    SeasonPlayerModel,
                    SeasonAuctionStateModel,
                    TournamentModel: SeasonModel,
                    actorUserId: null,
                    session
                });
                outcomePayload = { resolved: true, timedOut: true, type: 'TIMEOUT_DECLINED_SALE', timedOutPhase, ...saleRes };
                return;
            }

            if (timedOutPhase === 'AWAITING_HIGHEST_BIDDER_COUNTER') {
                lockedState.rtmState.decisionHistory.push({
                    step: 'HIGHEST_BIDDER_COUNTER',
                    actorUserId: null,
                    teamCode: lockedState.rtmState.highestBidderCode,
                    decision: 'TIMEOUT_KEEP_PRICE',
                    amount: lockedState.rtmState.originalBid,
                    timestamp: now
                });
                await lockedState.save({ session });

                const saleRes = await completeRtmSale({
                    ctx,
                    tournament: ctx.seasonDoc,
                    stateDoc: lockedState,
                    winnerTeamCode: lockedState.rtmState.formerTeamCode,
                    finalPrice: lockedState.rtmState.originalBid,
                    consumeRtmCard: true,
                    outcomeForFormer: 'WON',
                    SeasonTeamModel,
                    SeasonPlayerModel,
                    SeasonAuctionStateModel,
                    TournamentModel: SeasonModel,
                    actorUserId: null,
                    session
                });
                outcomePayload = { resolved: true, timedOut: true, type: 'TIMEOUT_FORMER_WON_AT_ORIGINAL', timedOutPhase, ...saleRes };
                return;
            }

            if (timedOutPhase === 'AWAITING_FORMER_FINAL_DECISION') {
                const counterPrice = Number(lockedState.rtmState.counterBidAmount);
                lockedState.rtmState.decisionHistory.push({
                    step: 'FORMER_FINAL_DECISION',
                    actorUserId: null,
                    teamCode: lockedState.rtmState.formerTeamCode,
                    decision: 'TIMEOUT_REJECT',
                    amount: counterPrice,
                    timestamp: now
                });
                await lockedState.save({ session });

                const saleRes = await completeRtmSale({
                    ctx,
                    tournament: ctx.seasonDoc,
                    stateDoc: lockedState,
                    winnerTeamCode: lockedState.rtmState.highestBidderCode,
                    finalPrice: counterPrice,
                    consumeRtmCard: false,
                    outcomeForFormer: 'LOST',
                    SeasonTeamModel,
                    SeasonPlayerModel,
                    SeasonAuctionStateModel,
                    TournamentModel: SeasonModel,
                    actorUserId: null,
                    session
                });
                outcomePayload = { resolved: true, timedOut: true, type: 'TIMEOUT_HIGHEST_BIDDER_WON_AT_COUNTER', timedOutPhase, ...saleRes };
            }
        });
    } catch (err) {
        if (isTransactionUnsupportedError(err)) {
            throw new RtmError('MongoDB replica set transactions are required for RTM timeout resolution.', 503);
        }
        throw err;
    } finally {
        await session.endSession();
    }

    if (!outcomePayload?.resolved) {
        return { resolved: false, reason: 'already_resolved_or_not_due' };
    }

    const timerUpdater = deps.updateAuctionTimer || updateAuctionTimer;
    const trans = outcomePayload.transitionOutcome;
    if (trans?.phase === 'TRANSITION' && trans?.transitionDeadline) {
        timerUpdater(trans.transitionDeadline, roomName, ctx.seasonId, { kind: 'TRANSITION' });
    } else {
        timerUpdater(null, roomName, ctx.seasonId);
    }

    const io = deps.io !== undefined ? deps.io : getIO();
    if (io) {
        io.to(roomName).emit('rtm:timeout', {
            seasonId: String(ctx.seasonId),
            timedOutPhase,
            playerId: outcomePayload.player?._id ? String(outcomePayload.player._id) : null,
            txId: outcomePayload.auctionState?.rtmState?.txId || null,
            roundVersion: Number(outcomePayload.auctionState?.roundVersion || 0),
            winnerTeamCode: outcomePayload.winningTeam?.id,
            finalPrice: outcomePayload.finalPrice
        });
        io.to(roomName).emit('rtm:completed', {
            seasonId: String(ctx.seasonId),
            playerId: outcomePayload.player?._id ? String(outcomePayload.player._id) : null,
            txId: outcomePayload.auctionState?.rtmState?.txId || null,
            roundVersion: Number(outcomePayload.auctionState?.roundVersion || 0),
            ...outcomePayload
        });
        if (outcomePayload.rtmCardConsumed) {
            io.to(roomName).emit('rtm:cards_updated', {
                seasonId: String(ctx.seasonId),
                tournamentId: String(ctx.seasonId),
                teamCode: outcomePayload.winningTeam?.id,
                remainingRtmCards: outcomePayload.formerTeamRemainingRtmCards
            });
        }
        io.to(roomName).emit('playerSold', {
            seasonId: String(ctx.seasonId),
            player: outcomePayload.player,
            soldTo: outcomePayload.winningTeam,
            price: outcomePayload.finalPrice,
            isSold: true
        });
        const teams = await SeasonTeamModel.find(ctx.scopeFilter);
        const stateDoc = await SeasonAuctionStateModel.findById(outcomePayload.auctionState._id)
            .populate({ path: 'currentPlayer', populate: SEASON_PLAYER_POPULATE });
        const payload = await buildAuctionPayload(stateDoc, teams, ctx);
        io.to(roomName).emit('auction:state', payload);
        if (outcomePayload.transitionOutcome?.phase === 'SET_COMPLETED') {
            io.to(roomName).emit('auction:set_completed', { seasonId: String(ctx.seasonId), setState: payload.setState });
        }
    }

    return outcomePayload;
}
