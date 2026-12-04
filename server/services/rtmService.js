import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Season from '../models/Season.js';
import SeasonTeam from '../models/SeasonTeam.js';
import SeasonPlayer from '../models/SeasonPlayer.js';
import SeasonAuctionState from '../models/SeasonAuctionState.js';
import { getIO, updateAuctionTimer } from '../socketHandler.js';
import { getSeasonContext, hydrateSeasonPlayer } from '../utils/seasonContext.js';
import {
    assertTournamentWritable,
    recordTournamentAudit,
    TOURNAMENT_OPERATIONS
} from '../utils/tournamentPolicy.js';
import { computeAvailableRtmCards } from './retentionService.js';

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

function validateTeamAcquisitionConstraints(teamDoc, hydratedPlayer, price) {
    if (teamDoc.remainingPurse < price) {
        throw new RtmError(
            `Insufficient purse for ${teamDoc.code}: needs ₹${price} Cr but has ₹${teamDoc.remainingPurse} Cr.`,
            400
        );
    }
    if (teamDoc.squadSize >= 25) {
        throw new RtmError(`Squad size limit (25) reached for ${teamDoc.code}.`, 400);
    }
    const isOverseas = hydratedPlayer.country && hydratedPlayer.country !== 'India' && hydratedPlayer.country !== 'IND';
    if (isOverseas && teamDoc.overseasCount >= 8) {
        throw new RtmError(`Overseas player limit (8) reached for ${teamDoc.code}.`, 400);
    }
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
    session
) {
    if (Number(ctx.seasonNumber ?? ctx.season ?? 1) < 2) return { rtmOpened: false };
    if (!ctx.seasonDoc?.retentionLocked) return { rtmOpened: false };
    if (!playerDoc.rtmEligible || !playerDoc.formerTeamCode) return { rtmOpened: false };
    if (playerDoc.formerTeamCode === highestBidderCode) return { rtmOpened: false };

    const { Team: SeasonTeamModel, AuctionState: SeasonAuctionStateModel } = ctx.models;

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

    // Former team must actually be able to afford & fit the player at originalBid
    try {
        validateTeamAcquisitionConstraints(formerTeam, hydratedPlayer, originalBid);
    } catch {
        return { rtmOpened: false };
    }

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
        startedAt: new Date(),
        completedAt: null,
        decisionHistory: [{
            step: 'OPENED',
            actorUserId: null,
            teamCode: formerTeam.code,
            decision: 'RTM_OFFERED',
            amount: originalBid,
            timestamp: new Date()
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
                rtmState: rtmPayload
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
    }).populate('masterPlayerId').session(session);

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

    validateTeamAcquisitionConstraints(winningTeam, hydratedPlayer, finalPrice);

    if (consumeRtmCard) {
        if (!formerTeam || Number(formerTeam.remainingRtmCards || 0) < 1) {
            throw new RtmError(`Former team ${rtm.formerTeamCode} has no remaining RTM cards.`, 400);
        }
        formerTeam.usedRtmCards = Number(formerTeam.usedRtmCards || 0) + 1;
        const calc = computeAvailableRtmCards(formerTeam, tournament.retentionConfig);
        formerTeam.remainingRtmCards = calc.availableRtm;
    }

    // Deduct purse & update winning squad
    winningTeam.remainingPurse = Number((winningTeam.remainingPurse - finalPrice).toFixed(2));
    winningTeam.totalSpent = Number(((winningTeam.totalSpent || 0) + finalPrice).toFixed(2));
    winningTeam.squadSize = Number(winningTeam.squadSize || 0) + 1;
    const isOverseas = hydratedPlayer.country && hydratedPlayer.country !== 'India' && hydratedPlayer.country !== 'IND';
    if (isOverseas) {
        winningTeam.overseasCount = Number(winningTeam.overseasCount || 0) + 1;
    }
    winningTeam.playersBought.push(playerDoc._id);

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
                'rtmState.completedAt': completedAt
            }
        },
        { new: true, session }
    );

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
        player: hydrateSeasonPlayer(playerDoc),
        winningTeam: { id: winningTeam.code, name: winningTeam.name, logo: winningTeam.logo },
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
        .populate({ path: 'rtmState.playerId', populate: { path: 'masterPlayerId' } });
    if (!state) return { active: false, phase: 'NONE' };
    const rtmObj = state.rtmState?.toObject ? state.rtmState.toObject() : { ...state.rtmState };
    if (rtmObj?.playerId) {
        rtmObj.player = hydrateSeasonPlayer(rtmObj.playerId);
    }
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
            const lockedState = await SeasonAuctionStateModel.findOneAndUpdate(
                {
                    seasonId: ctx.seasonId,
                    'rtmState.active': true,
                    'rtmState.phase': 'AWAITING_FORMER_DECISION_1',
                    'rtmState.formerTeamCode': normalizedCode,
                    'rtmState.processing': false
                },
                { $set: { 'rtmState.processing': true } },
                { new: true, session }
            );

            if (!lockedState) {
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

            const nextState = await SeasonAuctionStateModel.findByIdAndUpdate(
                lockedState._id,
                {
                    $set: {
                        'rtmState.phase': 'AWAITING_HIGHEST_BIDDER_COUNTER',
                        'rtmState.processing': false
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

    const io = deps.io !== undefined ? deps.io : getIO();
    if (io) {
        if (outcomePayload.type === 'DECLINED_SALE') {
            updateAuctionTimer(null, ctx.roomName, ctx.seasonId);
            io.to(ctx.roomName).emit('rtm:former_decision_1', { decision: 'DECLINE', formerTeamCode: normalizedCode });
            io.to(ctx.roomName).emit('rtm:completed', outcomePayload);
            io.to(ctx.roomName).emit('playerSold', {
                player: outcomePayload.player,
                soldTo: outcomePayload.winningTeam,
                price: outcomePayload.finalPrice,
                isSold: true
            });
        } else {
            io.to(ctx.roomName).emit('rtm:former_decision_1', { decision: 'ACCEPT', formerTeamCode: normalizedCode });
            io.to(ctx.roomName).emit('rtm:counter_opportunity', { rtmState: outcomePayload.rtmState });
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
            const lockedState = await SeasonAuctionStateModel.findOneAndUpdate(
                {
                    seasonId: ctx.seasonId,
                    'rtmState.active': true,
                    'rtmState.phase': 'AWAITING_HIGHEST_BIDDER_COUNTER',
                    'rtmState.highestBidderCode': normalizedCode,
                    'rtmState.processing': false
                },
                { $set: { 'rtmState.processing': true } },
                { new: true, session }
            );

            if (!lockedState) {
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
            }).populate('masterPlayerId').session(session);

            if (!bidderTeam || !playerDoc) throw new RtmError('Team or player not found.', 404);
            validateTeamAcquisitionConstraints(bidderTeam, hydrateSeasonPlayer(playerDoc), parsedCounter);

            lockedState.rtmState.decisionHistory.push({
                step: 'HIGHEST_BIDDER_COUNTER',
                actorUserId: actorUser?.userId || null,
                teamCode: normalizedCode,
                decision: 'INCREASE',
                amount: parsedCounter,
                timestamp: new Date()
            });
            lockedState.rtmState.counterBidAmount = parsedCounter;
            lockedState.rtmState.phase = 'AWAITING_FORMER_FINAL_DECISION';
            lockedState.rtmState.processing = false;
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

    const io = deps.io !== undefined ? deps.io : getIO();
    if (io) {
        if (outcomePayload.type === 'FORMER_WON_AT_ORIGINAL') {
            updateAuctionTimer(null, ctx.roomName, ctx.seasonId);
            io.to(ctx.roomName).emit('rtm:completed', outcomePayload);
            io.to(ctx.roomName).emit('rtm:cards_updated', {
                seasonId: String(ctx.seasonId),
                tournamentId: String(ctx.seasonId),
                teamCode: outcomePayload.winningTeam.id,
                remainingRtmCards: outcomePayload.formerTeamRemainingRtmCards
            });
            io.to(ctx.roomName).emit('playerSold', {
                player: outcomePayload.player,
                soldTo: outcomePayload.winningTeam,
                price: outcomePayload.finalPrice,
                isSold: true
            });
        } else {
            io.to(ctx.roomName).emit('rtm:counter_submitted', { rtmState: outcomePayload.rtmState });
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
            const lockedState = await SeasonAuctionStateModel.findOneAndUpdate(
                {
                    seasonId: ctx.seasonId,
                    'rtmState.active': true,
                    'rtmState.phase': 'AWAITING_FORMER_FINAL_DECISION',
                    'rtmState.formerTeamCode': normalizedCode,
                    'rtmState.processing': false
                },
                { $set: { 'rtmState.processing': true } },
                { new: true, session }
            );

            if (!lockedState) {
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

    const io = deps.io !== undefined ? deps.io : getIO();
    if (io) {
        updateAuctionTimer(null, ctx.roomName, ctx.seasonId);
        io.to(ctx.roomName).emit('rtm:former_final_decision', {
            decision: normalizedDecision,
            formerTeamCode: normalizedCode,
            finalPrice: outcomePayload.finalPrice
        });
        io.to(ctx.roomName).emit('rtm:completed', outcomePayload);
        if (outcomePayload.rtmCardConsumed) {
            io.to(ctx.roomName).emit('rtm:cards_updated', {
                seasonId: String(ctx.seasonId),
                tournamentId: String(ctx.seasonId),
                teamCode: normalizedCode,
                remainingRtmCards: outcomePayload.formerTeamRemainingRtmCards
            });
        }
        io.to(ctx.roomName).emit('playerSold', {
            player: outcomePayload.player,
            soldTo: outcomePayload.winningTeam,
            price: outcomePayload.finalPrice,
            isSold: true
        });
    }

    return outcomePayload;
}
