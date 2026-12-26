import mongoose from 'mongoose';
import Tournament from '../models/Tournament.js';
import Season from '../models/Season.js';
import Team from '../models/Team.js';
import Player from '../models/Player.js';
import AuctionState from '../models/AuctionState.js';
import Trade from '../models/Trade.js';
import SeasonTeam from '../models/SeasonTeam.js';
import SeasonPlayer from '../models/SeasonPlayer.js';
import SeasonAuctionState from '../models/SeasonAuctionState.js';
import SeasonTrade from '../models/SeasonTrade.js';
import PlayerReplacement from '../models/PlayerReplacement.js';
import {
    getSeasonContext,
    hydrateSeasonPlayer,
    resolveControllerContext,
    SEASON_PLAYER_POPULATE
} from '../utils/seasonContext.js';
import {
    assertTournamentWritable,
    recordTournamentAudit,
    TOURNAMENT_OPERATIONS
} from '../utils/tournamentPolicy.js';
import { COMPLETED_TRADE_STATUSES } from '../models/tradeSchemaFields.js';
import { resolveTeamLogo } from '../data/teams.js';

export class TradeError extends Error {
    constructor(message, statusCode = 400, details = null) {
        super(message);
        this.name = 'TradeError';
        this.statusCode = statusCode;
        this.details = details;
    }
}

export function roundCurrency(value) {
    return Math.round(Number(value) * 10000) / 10000;
}

function toUpperCode(value) {
    return String(value || '').trim().toUpperCase();
}

function getIdString(docOrId) {
    if (!docOrId) return '';
    if (typeof docOrId === 'object' && docOrId._id) return String(docOrId._id);
    return String(docOrId);
}

/**
 * Resolves authoritative squad, overseas, and purse limits for the season.
 */
export function resolveSeasonTradeLimits(ctx) {
    const seasonCfg = ctx?.seasonDoc?.auctionConfig || {};
    const parentCfg = ctx?.parentTournament?.config || {};

    const maxSquadSize = Number(seasonCfg.maxSquadSize ?? parentCfg.maxSquadSize ?? 25);
    const maxOverseas = Number(seasonCfg.maxOverseas ?? parentCfg.maxOverseas ?? 8);
    const minSquadSize = seasonCfg.minSquadSize != null
        ? Number(seasonCfg.minSquadSize)
        : (parentCfg.minSquadSize != null ? Number(parentCfg.minSquadSize) : 0);
    const defaultPurse = Number(seasonCfg.defaultPurse ?? parentCfg.defaultPurse ?? 120);
    const maxPurseCeiling = seasonCfg.maxPurseCeiling != null
        ? Number(seasonCfg.maxPurseCeiling)
        : (parentCfg.maxPurseCeiling != null ? Number(parentCfg.maxPurseCeiling) : null);

    return {
        maxSquadSize: Number.isFinite(maxSquadSize) && maxSquadSize > 0 ? maxSquadSize : 25,
        maxOverseas: Number.isFinite(maxOverseas) && maxOverseas >= 0 ? maxOverseas : 8,
        minSquadSize: Number.isFinite(minSquadSize) && minSquadSize > 0 ? minSquadSize : 0,
        defaultPurse: Number.isFinite(defaultPurse) && defaultPurse > 0 ? defaultPurse : 120,
        maxPurseCeiling: Number.isFinite(maxPurseCeiling) && maxPurseCeiling > 0 ? maxPurseCeiling : null
    };
}

function isValidObjectId(id, mongooseLib = mongoose) {
    return Boolean(id && mongooseLib.Types.ObjectId.isValid(String(id)));
}

function validateOptionalSideIds(rawIds, sideLabel, mongooseLib = mongoose) {
    if (rawIds === undefined || rawIds === null) {
        return [];
    }
    if (!Array.isArray(rawIds)) {
        throw new TradeError(`${sideLabel} must be an array of player IDs.`, 400);
    }

    const seen = new Set();
    const normalized = [];
    for (const rawId of rawIds) {
        const strId = getIdString(rawId);
        if (!isValidObjectId(strId, mongooseLib)) {
            throw new TradeError(`Invalid player ID in ${sideLabel}.`, 400);
        }
        if (seen.has(strId)) {
            throw new TradeError(`Duplicate player IDs are not allowed in ${sideLabel}.`, 400);
        }
        seen.add(strId);
        normalized.push(strId);
    }
    return normalized;
}

/**
 * Enforces mandatory positive purse compensation whenever a trade involves players
 * on only one side (buy-for-purse or sell-for-purse), and forbids purse-only transfers.
 */
export function assertOneSidedTradePursePolicy(offerIds = [], requestIds = [], purseAdjustment = {}) {
    const offerCount = Array.isArray(offerIds) ? offerIds.length : 0;
    const requestCount = Array.isArray(requestIds) ? requestIds.length : 0;

    if (offerCount === 0 && requestCount === 0) {
        throw new TradeError('Trade must include at least one player on either side. Purse-only transfers are not allowed.', 400);
    }

    const amount = Number(purseAdjustment?.amount || 0);
    const payerSide = String(purseAdjustment?.payerSide || 'NONE').toUpperCase();

    // Sender gives player(s), receives 0 players -> Receiving team MUST pay positive purse
    if (offerCount > 0 && requestCount === 0) {
        if (payerSide !== 'RECEIVER' || !(amount > 0)) {
            throw new TradeError(
                'One-sided outgoing player trades require positive purse compensation from the receiving team.',
                400
            );
        }
    }

    // Sender requests player(s), offers 0 players -> Proposing team (SENDER) MUST pay positive purse
    if (offerCount === 0 && requestCount > 0) {
        if (payerSide !== 'SENDER' || !(amount > 0)) {
            throw new TradeError(
                'One-sided player acquisitions require positive purse compensation from your team.',
                400
            );
        }
    }
}

/**
 * Normalizes and validates optional purse adjustment in either direction.
 */
export function parsePurseAdjustment(input, senderTeam, receiverTeam) {
    if (!input || input === null) {
        return {
            payerSide: 'NONE',
            payerTeamId: null,
            receiverTeamId: null,
            payerTeamCode: null,
            receiverTeamCode: null,
            amount: 0
        };
    }

    if (typeof input !== 'object') {
        throw new TradeError('Invalid purse adjustment format.', 400);
    }

    const rawAmount = input.amount === undefined || input.amount === null || input.amount === ''
        ? 0
        : Number(input.amount);

    if (!Number.isFinite(rawAmount) || rawAmount < 0) {
        throw new TradeError('Purse adjustment amount must be a valid non-negative number.', 400);
    }

    const amount = roundCurrency(rawAmount);
    const senderIdStr = String(senderTeam._id);
    const receiverIdStr = String(receiverTeam._id);
    const senderCode = toUpperCode(senderTeam.code);
    const receiverCode = toUpperCode(receiverTeam.code);

    let payerSide = input.payerSide ? String(input.payerSide).trim().toUpperCase() : null;

    if (!payerSide && input.payerTeamId) {
        const pId = String(input.payerTeamId);
        if (pId === senderIdStr) payerSide = 'SENDER';
        else if (pId === receiverIdStr) payerSide = 'RECEIVER';
        else throw new TradeError('Purse adjustment paying team is not part of this trade.', 400);
    }

    if (!payerSide && input.payerTeamCode) {
        const pCode = toUpperCode(input.payerTeamCode);
        if (pCode === senderCode) payerSide = 'SENDER';
        else if (pCode === receiverCode) payerSide = 'RECEIVER';
        else throw new TradeError('Purse adjustment paying team is not part of this trade.', 400);
    }

    if (!payerSide) {
        payerSide = 'NONE';
    }

    if (!['NONE', 'SENDER', 'RECEIVER'].includes(payerSide)) {
        throw new TradeError('Purse adjustment payerSide must be NONE, SENDER, or RECEIVER.', 400);
    }

    if (amount === 0) {
        if (payerSide !== 'NONE') {
            throw new TradeError('Purse adjustment amount must be greater than 0 when a paying team is specified.', 400);
        }
        return {
            payerSide: 'NONE',
            payerTeamId: null,
            receiverTeamId: null,
            payerTeamCode: null,
            receiverTeamCode: null,
            amount: 0
        };
    }

    if (payerSide === 'NONE') {
        throw new TradeError('Specify which team pays the purse adjustment when amount > 0.', 400);
    }

    const isSenderPaying = payerSide === 'SENDER';
    return {
        payerSide,
        payerTeamId: isSenderPaying ? senderTeam._id : receiverTeam._id,
        receiverTeamId: isSenderPaying ? receiverTeam._id : senderTeam._id,
        payerTeamCode: isSenderPaying ? senderCode : receiverCode,
        receiverTeamCode: isSenderPaying ? receiverCode : senderCode,
        amount
    };
}

function hydrateTradePlayer(ctx, doc) {
    if (!doc) return null;
    if (ctx && !ctx.isSeasonOne) {
        return hydrateSeasonPlayer(doc);
    }
    return typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
}

function toPlayerSummary(hydrated) {
    return {
        playerId: hydrated._id,
        name: hydrated.name || 'Unknown Player',
        role: hydrated.role || null,
        isOverseas: Boolean(hydrated.isOverseas),
        soldPrice: hydrated.soldPrice ?? null
    };
}

function attachSession(query, session) {
    if (session && query && typeof query.session === 'function') {
        return query.session(session);
    }
    return query;
}

async function fetchPlayersScoped(ctx, PlayerModel, ids, session = null) {
    if (!Array.isArray(ids) || ids.length === 0) return [];
    const objectIds = ids.map(id => new mongoose.Types.ObjectId(String(id)));
    let query = PlayerModel.find({
        ...ctx.scopeFilter,
        _id: { $in: objectIds }
    });
    if (!ctx.isSeasonOne) {
        query = query.populate(SEASON_PLAYER_POPULATE);
    }
    return attachSession(query, session);
}

function assertPlayerTradeableForTeam(rawDoc, hydrated, expectedTeam, activeRtmPlayerId) {
    const expectedCode = toUpperCode(expectedTeam.code);
    const actualOwnerCode = toUpperCode(rawDoc.soldToTeam);
    const playerName = hydrated?.name || String(rawDoc._id);

    if (actualOwnerCode !== expectedCode) {
        throw new TradeError(`Player ${playerName} is not owned by team ${expectedCode}.`, 400);
    }

    if (!['SOLD', 'RETAINED'].includes(rawDoc.status)) {
        throw new TradeError(`Player ${playerName} is not active in squad (status: ${rawDoc.status}).`, 400);
    }

    if (rawDoc.reservedForReplacementId) {
        throw new TradeError(`Player ${playerName} is reserved for a pending administrative replacement.`, 409);
    }

    if (activeRtmPlayerId && String(rawDoc._id) === String(activeRtmPlayerId)) {
        throw new TradeError(`Player ${playerName} is currently locked in an active RTM decision.`, 409);
    }

    if (rawDoc.hasBeenTraded === true) {
        throw new TradeError(
            `Player ${playerName} has already completed a trade in this season and cannot be traded again.`,
            409
        );
    }
}

export function calculateTradeProjections({
    senderTeam,
    receiverTeam,
    offeredHydrated,
    requestedHydrated,
    purseAdjustment
}) {
    const senderCurrentSquad = Number(senderTeam.squadSize ?? (senderTeam.playersBought?.length || 0));
    const receiverCurrentSquad = Number(receiverTeam.squadSize ?? (receiverTeam.playersBought?.length || 0));
    const senderCurrentOverseas = Number(senderTeam.overseasCount ?? 0);
    const receiverCurrentOverseas = Number(receiverTeam.overseasCount ?? 0);

    const offeredCount = offeredHydrated.length;
    const requestedCount = requestedHydrated.length;
    const offeredOverseas = offeredHydrated.filter(p => Boolean(p.isOverseas)).length;
    const requestedOverseas = requestedHydrated.filter(p => Boolean(p.isOverseas)).length;

    const senderProjectedSquad = senderCurrentSquad - offeredCount + requestedCount;
    const receiverProjectedSquad = receiverCurrentSquad - requestedCount + offeredCount;
    const senderProjectedOverseas = senderCurrentOverseas - offeredOverseas + requestedOverseas;
    const receiverProjectedOverseas = receiverCurrentOverseas - requestedOverseas + offeredOverseas;

    const amount = roundCurrency(purseAdjustment?.amount || 0);
    const payerSide = purseAdjustment?.payerSide || 'NONE';

    const senderPurseDelta = payerSide === 'SENDER' ? -amount : (payerSide === 'RECEIVER' ? amount : 0);
    const receiverPurseDelta = -senderPurseDelta;

    const senderCurrentPurse = roundCurrency(Number(senderTeam.remainingPurse ?? 0));
    const receiverCurrentPurse = roundCurrency(Number(receiverTeam.remainingPurse ?? 0));
    const senderProjectedPurse = roundCurrency(senderCurrentPurse + senderPurseDelta);
    const receiverProjectedPurse = roundCurrency(receiverCurrentPurse + receiverPurseDelta);

    return {
        sender: {
            code: toUpperCode(senderTeam.code),
            currentSquad: senderCurrentSquad,
            projectedSquad: senderProjectedSquad,
            currentOverseas: senderCurrentOverseas,
            projectedOverseas: senderProjectedOverseas,
            currentPurse: senderCurrentPurse,
            purseDelta: senderPurseDelta,
            projectedPurse: senderProjectedPurse
        },
        receiver: {
            code: toUpperCode(receiverTeam.code),
            currentSquad: receiverCurrentSquad,
            projectedSquad: receiverProjectedSquad,
            currentOverseas: receiverCurrentOverseas,
            projectedOverseas: receiverProjectedOverseas,
            currentPurse: receiverCurrentPurse,
            purseDelta: receiverPurseDelta,
            projectedPurse: receiverProjectedPurse
        }
    };
}

function assertProjectionsWithinLimits(projections, limits) {
    const pairs = [
        { label: projections.sender.code, proj: projections.sender },
        { label: projections.receiver.code, proj: projections.receiver }
    ];

    for (const { label, proj } of pairs) {
        if (proj.projectedSquad > limits.maxSquadSize) {
            throw new TradeError(
                `Trade violates maximum squad size for ${label} (${proj.projectedSquad}/${limits.maxSquadSize}).`,
                400
            );
        }
        if (limits.minSquadSize > 0 && proj.projectedSquad < limits.minSquadSize) {
            throw new TradeError(
                `Trade violates minimum squad size for ${label} (${proj.projectedSquad}/${limits.minSquadSize}).`,
                400
            );
        }
        if (proj.projectedOverseas > limits.maxOverseas) {
            throw new TradeError(
                `Trade violates overseas player limit for ${label} (${proj.projectedOverseas}/${limits.maxOverseas}).`,
                400
            );
        }
        if (proj.projectedPurse < 0) {
            throw new TradeError(
                `Insufficient purse for ${label}: trade would result in negative balance (₹${proj.projectedPurse} Cr).`,
                400
            );
        }
        if (limits.maxPurseCeiling != null && proj.projectedPurse > limits.maxPurseCeiling) {
            throw new TradeError(
                `Trade exceeds maximum season purse ceiling for ${label} (₹${proj.projectedPurse} Cr > ₹${limits.maxPurseCeiling} Cr).`,
                400
            );
        }
    }
}

/**
 * Validates trade window, ownership, eligibility, conflicting pending trades,
 * squad/overseas constraints, and purse adjustment. Safe to call standalone or inside a transaction.
 */
async function validateTradeTerms({
    ctx,
    senderTeam,
    receiverTeam,
    offerPlayerIds,
    requestPlayerIds,
    purseAdjustmentInput,
    excludeProposalId = null,
    checkPendingConflicts = true,
    session = null,
    mongooseLib = mongoose,
    PlayerReplacementModel = PlayerReplacement
}) {
    const { AuctionState: AuctionStateModel, Player: PlayerModel, Trade: TradeModel } = ctx.models;

    const auctionState = await attachSession(AuctionStateModel.findOne(ctx.scopeFilter), session);
    if (!auctionState || !auctionState.isTradingOpen) {
        throw new TradeError('Trading window is currently closed for this season.', 400);
    }

    if (!senderTeam || !receiverTeam) {
        throw new TradeError('One or both teams could not be found in this season.', 404);
    }

    if (String(senderTeam._id) === String(receiverTeam._id)) {
        throw new TradeError('Cannot trade with your own team.', 400);
    }

    const offerIds = validateOptionalSideIds(offerPlayerIds, 'offered players', mongooseLib);
    const requestIds = validateOptionalSideIds(requestPlayerIds, 'requested players', mongooseLib);

    if (offerIds.length === 0 && requestIds.length === 0) {
        throw new TradeError('Trade must include at least one player on either side. Purse-only transfers are not allowed.', 400);
    }

    const requestSet = new Set(requestIds);
    for (const id of offerIds) {
        if (requestSet.has(id)) {
            throw new TradeError('The same player cannot appear on both sides of a trade.', 400);
        }
    }

    const purseAdjustment = parsePurseAdjustment(purseAdjustmentInput, senderTeam, receiverTeam);
    assertOneSidedTradePursePolicy(offerIds, requestIds, purseAdjustment);

    const [offeredDocs, requestedDocs, senderCounts, receiverCounts] = await Promise.all([
        fetchPlayersScoped(ctx, PlayerModel, offerIds, session),
        fetchPlayersScoped(ctx, PlayerModel, requestIds, session),
        resolveAuthoritativeSquadCounts(ctx, PlayerModel, senderTeam, session),
        resolveAuthoritativeSquadCounts(ctx, PlayerModel, receiverTeam, session)
    ]);

    if (offeredDocs.length !== offerIds.length) {
        throw new TradeError('One or more offered players were not found in this season.', 404);
    }
    if (requestedDocs.length !== requestIds.length) {
        throw new TradeError('One or more requested players were not found in this season.', 404);
    }

    const activeRtmPlayerId = auctionState.rtmState?.active ? getIdString(auctionState.rtmState.playerId) : null;

    const offeredHydrated = offeredDocs.map(doc => {
        const h = hydrateTradePlayer(ctx, doc);
        assertPlayerTradeableForTeam(doc, h, senderTeam, activeRtmPlayerId);
        h.isOverseas = resolveAuthoritativeIsOverseas(ctx, doc, h);
        return h;
    });

    const requestedHydrated = requestedDocs.map(doc => {
        const h = hydrateTradePlayer(ctx, doc);
        assertPlayerTradeableForTeam(doc, h, receiverTeam, activeRtmPlayerId);
        h.isOverseas = resolveAuthoritativeIsOverseas(ctx, doc, h);
        return h;
    });

    if (checkPendingConflicts) {
        const now = new Date();
        if (!session) {
            await sweepExpiredProposalsInScope(ctx, TradeModel, null, now);
        }
        const allInvolvedObjectIds = [...offerIds, ...requestIds].map(id => new mongooseLib.Types.ObjectId(String(id)));
        const conflictFilter = {
            ...ctx.scopeFilter,
            status: 'PENDING',
            $and: [
                {
                    $or: [
                        { offerPlayers: { $in: allInvolvedObjectIds } },
                        { requestPlayers: { $in: allInvolvedObjectIds } }
                    ]
                },
                {
                    $or: [
                        { expiresAt: null },
                        { expiresAt: { $gt: now } }
                    ]
                }
            ]
        };
        if (excludeProposalId) {
            conflictFilter._id = { $ne: new mongooseLib.Types.ObjectId(String(excludeProposalId)) };
        }

        const conflictingTrade = await attachSession(TradeModel.findOne(conflictFilter), session);
        if (conflictingTrade) {
            throw new TradeError('One or more selected players are already part of an active pending trade proposal.', 409);
        }
    }

    // Always block trades (create, counter, and accept) if any involved player is locked by a PENDING replacement
    if (PlayerReplacementModel && typeof PlayerReplacementModel.findOne === 'function') {
        const allInvolvedObjectIds = [...offerIds, ...requestIds].map(id => new mongooseLib.Types.ObjectId(String(id)));
        const pendingReplacement = await attachSession(
            PlayerReplacementModel.findOne({
                seasonId: ctx.seasonId,
                status: 'PENDING',
                $or: [
                    { outgoingPlayerId: { $in: allInvolvedObjectIds } },
                    { incomingPlayerId: { $in: allInvolvedObjectIds } }
                ]
            }),
            session
        );
        if (pendingReplacement) {
            throw new TradeError(
                'One or more selected players are locked by a pending player replacement scheduled for next week.',
                409
            );
        }
    }

    const authoritativeSenderTeam = {
        ...(typeof senderTeam.toObject === 'function' ? senderTeam.toObject() : senderTeam),
        squadSize: senderCounts.squadSize,
        overseasCount: senderCounts.overseasCount
    };
    const authoritativeReceiverTeam = {
        ...(typeof receiverTeam.toObject === 'function' ? receiverTeam.toObject() : receiverTeam),
        squadSize: receiverCounts.squadSize,
        overseasCount: receiverCounts.overseasCount
    };

    const limits = resolveSeasonTradeLimits(ctx);
    const projections = calculateTradeProjections({
        senderTeam: authoritativeSenderTeam,
        receiverTeam: authoritativeReceiverTeam,
        offeredHydrated,
        requestedHydrated,
        purseAdjustment
    });

    assertProjectionsWithinLimits(projections, limits);

    return {
        offerIds,
        requestIds,
        offeredDocs,
        requestedDocs,
        offeredHydrated,
        requestedHydrated,
        purseAdjustment,
        limits,
        projections,
        auctionState
    };
}

export function hydratePopulatedTrade(ctx, tradeDoc) {
    if (!tradeDoc) return null;
    const obj = typeof tradeDoc.toObject === 'function' ? tradeDoc.toObject() : { ...tradeDoc };
    obj.offerPlayers = (obj.offerPlayers || []).map(p => hydrateTradePlayer(ctx, p));
    obj.requestPlayers = (obj.requestPlayers || []).map(p => hydrateTradePlayer(ctx, p));
    if (obj.senderTeam && typeof obj.senderTeam === 'object') {
        obj.senderTeam = {
            ...obj.senderTeam,
            logo: resolveTeamLogo(obj.senderTeam.code || obj.senderTeamCode, obj.senderTeam.logo)
        };
    }
    if (obj.receiverTeam && typeof obj.receiverTeam === 'object') {
        obj.receiverTeam = {
            ...obj.receiverTeam,
            logo: resolveTeamLogo(obj.receiverTeam.code || obj.receiverTeamCode, obj.receiverTeam.logo)
        };
    }
    return obj;
}

async function populateTradeDoc(ctx, TradeModel, tradeId, session = null) {
    const playerPopulate = ctx.isSeasonOne
        ? [{ path: 'offerPlayers' }, { path: 'requestPlayers' }]
        : [
              { path: 'offerPlayers', populate: SEASON_PLAYER_POPULATE },
              { path: 'requestPlayers', populate: SEASON_PLAYER_POPULATE }
          ];

    const query = TradeModel.findById(tradeId)
        .populate('senderTeam', 'code name logo remainingPurse squadSize overseasCount')
        .populate('receiverTeam', 'code name logo remainingPurse squadSize overseasCount')
        .populate(playerPopulate);

    const doc = await attachSession(query, session);
    return hydratePopulatedTrade(ctx, doc);
}

function emitScopedTradeEvent(io, ctx, eventName, payload) {
    if (!io || !ctx?.roomName) return;
    io.to(ctx.roomName).emit(eventName, {
        seasonId: ctx.seasonId ? String(ctx.seasonId) : null,
        tournamentId: ctx.parentTournamentId ? String(ctx.parentTournamentId) : null,
        ...payload
    });
}

function isProposalExpired(proposal, now = new Date()) {
    return Boolean(proposal?.expiresAt && new Date(proposal.expiresAt) <= now);
}

/**
 * Transitions due PENDING proposals in the current season scope to EXPIRED outside any aborted
 * transaction so EXPIRED status persists cleanly and stops blocking new proposals.
 */
async function sweepExpiredProposalsInScope(ctx, TradeModel, io = null, now = new Date()) {
    const dueDocs = await TradeModel.find({
        ...ctx.scopeFilter,
        status: 'PENDING',
        expiresAt: { $ne: null, $lte: now }
    }).select('_id senderTeamCode receiverTeamCode version');

    if (!dueDocs || dueDocs.length === 0) return 0;

    const dueIds = dueDocs.map(d => d._id);
    const res = await TradeModel.updateMany(
        {
            ...ctx.scopeFilter,
            _id: { $in: dueIds },
            status: 'PENDING',
            expiresAt: { $ne: null, $lte: now }
        },
        {
            $set: {
                status: 'EXPIRED',
                failureReason: 'Proposal expired before acceptance or response.'
            }
        }
    );

    if ((res?.modifiedCount ?? 0) > 0 && io) {
        for (const d of dueDocs) {
            emitScopedTradeEvent(io, ctx, 'trade:expired', {
                tradeId: String(d._id),
                senderTeamCode: d.senderTeamCode || null,
                receiverTeamCode: d.receiverTeamCode || null,
                status: 'EXPIRED',
                version: d.version || 1
            });
        }
    }

    return res?.modifiedCount ?? 0;
}

/**
 * Atomically transitions a single due PENDING proposal to EXPIRED outside any failing transaction.
 */
async function expireProposalIfDue(ctx, TradeModel, proposalId, io = null, now = new Date()) {
    const expired = await TradeModel.findOneAndUpdate(
        {
            _id: proposalId,
            ...ctx.scopeFilter,
            status: 'PENDING',
            expiresAt: { $ne: null, $lte: now }
        },
        {
            $set: {
                status: 'EXPIRED',
                failureReason: 'Proposal expired before acceptance or response.'
            }
        },
        { new: true }
    );

    if (expired && io) {
        emitScopedTradeEvent(io, ctx, 'trade:expired', {
            tradeId: String(expired._id),
            senderTeamCode: expired.senderTeamCode || null,
            receiverTeamCode: expired.receiverTeamCode || null,
            status: 'EXPIRED',
            version: expired.version || 1
        });
    }

    return expired;
}

/**
 * Resolves authoritative overseas classification without silently misclassifying unresolved Season 2+ identities.
 */
function resolveAuthoritativeIsOverseas(ctx, rawDoc, hydrated) {
    if (!ctx.isSeasonOne) {
        const hasIdentity = Boolean(
            (rawDoc?.globalPlayerId && (typeof rawDoc.globalPlayerId === 'object' ? rawDoc.globalPlayerId.name : rawDoc.globalPlayerId)) ||
            (rawDoc?.masterPlayerId && (typeof rawDoc.masterPlayerId === 'object' ? rawDoc.masterPlayerId.name : rawDoc.masterPlayerId))
        );
        const hasResolvedProfile = Boolean(
            (rawDoc?.globalPlayerId && typeof rawDoc.globalPlayerId === 'object' && rawDoc.globalPlayerId.name) ||
            (rawDoc?.masterPlayerId && typeof rawDoc.masterPlayerId === 'object' && rawDoc.masterPlayerId.name)
        );
        if (!hasResolvedProfile && typeof rawDoc?.isOverseas !== 'boolean' && !rawDoc?.country) {
            throw new TradeError(
                `Unresolved player identity metadata for player ${String(rawDoc?._id)}; cannot classify overseas status safely.`,
                409
            );
        }
        if (hasIdentity && hasResolvedProfile && typeof hydrated?.isOverseas === 'boolean') {
            return hydrated.isOverseas;
        }
    }

    if (typeof hydrated?.isOverseas === 'boolean') return hydrated.isOverseas;
    if (typeof rawDoc?.isOverseas === 'boolean') return rawDoc.isOverseas;
    if (rawDoc?.country) return String(rawDoc.country).trim().toLowerCase() !== 'india';
    throw new TradeError(
        `Missing overseas metadata for player ${hydrated?.name || String(rawDoc?._id)}.`,
        409
    );
}

/**
 * Computes authoritative squad & overseas counts for a team from current season-scoped Player/SeasonPlayer ownership.
 */
async function resolveAuthoritativeSquadCounts(ctx, PlayerModel, team, session = null) {
    const teamCode = toUpperCode(team.code);
    let query = PlayerModel.find({
        ...ctx.scopeFilter,
        soldToTeam: teamCode,
        status: { $in: ['SOLD', 'RETAINED'] }
    });
    if (!ctx.isSeasonOne) {
        query = query.populate(SEASON_PLAYER_POPULATE);
    }
    const ownedDocs = await attachSession(query, session);

    let overseasCount = 0;
    for (const rawDoc of ownedDocs) {
        const hydrated = hydrateTradePlayer(ctx, rawDoc);
        if (resolveAuthoritativeIsOverseas(ctx, rawDoc, hydrated)) {
            overseasCount += 1;
        }
    }

    return {
        squadSize: ownedDocs.length,
        overseasCount,
        ownedIds: ownedDocs.map(d => d._id)
    };
}

function resolveScopeModels(deps = {}) {
    return {
        Tournament: deps.Tournament || Tournament,
        Season: deps.Season || Season,
        Team: deps.Team || Team,
        Player: deps.Player || Player,
        AuctionState: deps.AuctionState || AuctionState,
        Trade: deps.Trade || Trade,
        SeasonTeam: deps.SeasonTeam || SeasonTeam,
        SeasonPlayer: deps.SeasonPlayer || SeasonPlayer,
        SeasonAuctionState: deps.SeasonAuctionState || SeasonAuctionState,
        SeasonTrade: deps.SeasonTrade || SeasonTrade,
        PlayerReplacement: deps.PlayerReplacement || PlayerReplacement,
        mongoose: deps.mongoose || mongoose
    };
}

/**
 * Resolves fresh Season + Parent Tournament inside a session to verify status/config at commit time.
 */
async function assertSeasonWritableInSession(ctx, models, actorUser, session) {
    if (!ctx.seasonId) {
        if (ctx.seasonDoc) {
            assertTournamentWritable(ctx.seasonDoc, TOURNAMENT_OPERATIONS.TRADE, {
                userRole: actorUser?.role,
                adminId: actorUser?.userId
            });
        }
        return ctx;
    }

    const freshSeason = await attachSession(models.Season.findById(ctx.seasonId), session);
    if (!freshSeason) {
        throw new TradeError('Season not found.', 404);
    }

    assertTournamentWritable(freshSeason, TOURNAMENT_OPERATIONS.TRADE, {
        userRole: actorUser?.role,
        adminId: actorUser?.userId
    });

    const freshParent = freshSeason.tournamentId
        ? await attachSession(models.Tournament.findById(freshSeason.tournamentId), session)
        : ctx.parentTournament;

    return {
        ...ctx,
        seasonDoc: freshSeason,
        tournament: freshSeason,
        parentTournament: freshParent
    };
}

/**
 * Create a new PENDING trade proposal.
 */
export async function createTradeProposal({
    reqOrCtx,
    actorUser,
    senderTeamCode,
    receiverTeamId,
    offerPlayerIds,
    requestPlayerIds,
    purseAdjustment = null,
    note = '',
    expiresAt = null,
    deps = {}
}) {
    const models = resolveScopeModels(deps);
    const ctx = reqOrCtx.models
        ? reqOrCtx
        : await resolveControllerContext(reqOrCtx, { operation: TOURNAMENT_OPERATIONS.TRADE }, models);

    const { Team: TeamModel, Trade: TradeModel } = ctx.models;

    const senderCode = toUpperCode(senderTeamCode || actorUser?.teamCode);
    if (!senderCode) {
        throw new TradeError('Only assigned team owners can propose trades.', 403);
    }

    const [senderTeam, receiverTeam] = await Promise.all([
        TeamModel.findOne({ ...ctx.scopeFilter, code: senderCode }),
        isValidObjectId(receiverTeamId, models.mongoose)
            ? TeamModel.findOne({ ...ctx.scopeFilter, _id: receiverTeamId })
            : TeamModel.findOne({ ...ctx.scopeFilter, code: toUpperCode(receiverTeamId) })
    ]);

    if (!senderTeam) {
        throw new TradeError('Sender team not found in this season.', 404);
    }
    if (!receiverTeam) {
        throw new TradeError('Receiving team not found in this season.', 404);
    }

    const validated = await validateTradeTerms({
        ctx,
        senderTeam,
        receiverTeam,
        offerPlayerIds,
        requestPlayerIds,
        purseAdjustmentInput: purseAdjustment,
        mongooseLib: models.mongoose,
        PlayerReplacementModel: models.PlayerReplacement
    });

    let parsedExpiry = null;
    if (expiresAt) {
        const d = new Date(expiresAt);
        if (Number.isNaN(d.getTime()) || d <= new Date()) {
            throw new TradeError('expiresAt must be a valid future timestamp.', 400);
        }
        parsedExpiry = d;
    }

    const tradeId = new models.mongoose.Types.ObjectId();
    const initialHistoryEntry = {
        version: 1,
        proposedByTeam: senderTeam._id,
        proposedByCode: toUpperCode(senderTeam.code),
        toTeam: receiverTeam._id,
        toTeamCode: toUpperCode(receiverTeam.code),
        offerPlayers: validated.offerIds,
        requestPlayers: validated.requestIds,
        offerPlayerSummaries: validated.offeredHydrated.map(toPlayerSummary),
        requestPlayerSummaries: validated.requestedHydrated.map(toPlayerSummary),
        purseAdjustment: validated.purseAdjustment,
        note: String(note || '').trim(),
        createdAt: new Date()
    };

    const payload = {
        _id: tradeId,
        senderTeam: senderTeam._id,
        receiverTeam: receiverTeam._id,
        senderTeamCode: toUpperCode(senderTeam.code),
        receiverTeamCode: toUpperCode(receiverTeam.code),
        offerPlayers: validated.offerIds,
        requestPlayers: validated.requestIds,
        purseAdjustment: validated.purseAdjustment,
        status: 'PENDING',
        version: 1,
        rootTradeId: tradeId,
        parentTradeId: null,
        counterOfferHistory: [initialHistoryEntry],
        note: String(note || '').trim(),
        proposedByUserId: actorUser?.userId || null,
        expiresAt: parsedExpiry
    };

    if (!ctx.isSeasonOne) {
        payload.seasonId = ctx.seasonId;
        payload.tournamentId = ctx.parentTournamentId;
        payload.season = ctx.seasonNumber ?? ctx.season;
    }

    const created = await TradeModel.create(payload);
    const hydratedTrade = await populateTradeDoc(ctx, TradeModel, created._id);

    emitScopedTradeEvent(deps.io, ctx, 'trade:proposed', {
        tradeId: String(created._id),
        senderTeamCode: toUpperCode(senderTeam.code),
        receiverTeamCode: toUpperCode(receiverTeam.code),
        status: 'PENDING',
        version: 1,
        trade: hydratedTrade
    });

    return {
        trade: hydratedTrade,
        projections: validated.projections,
        limits: validated.limits
    };
}

/**
 * Receiver submits a counteroffer to a PENDING proposal inside a MongoDB transaction.
 * Atomically marks the prior version COUNTERED and creates a versioned PENDING child.
 */
export async function counterTradeProposal({
    reqOrCtx,
    actorUser,
    proposalId,
    offerPlayerIds,
    requestPlayerIds,
    purseAdjustment = null,
    note = '',
    expectedVersion = null,
    deps = {}
}) {
    const models = resolveScopeModels(deps);
    if (!isValidObjectId(proposalId, models.mongoose)) {
        throw new TradeError('Invalid proposal ID.', 400);
    }

    const ctx = reqOrCtx.models
        ? reqOrCtx
        : await resolveControllerContext(reqOrCtx, { operation: TOURNAMENT_OPERATIONS.TRADE }, models);

    const actorCode = toUpperCode(actorUser?.teamCode);
    if (!actorCode) {
        throw new TradeError('Only assigned team owners can submit a counteroffer.', 403);
    }

    const { Team: TeamModel, Player: PlayerModel, Trade: TradeModel } = ctx.models;

    const preExpired = await expireProposalIfDue(ctx, TradeModel, proposalId, deps.io);
    if (preExpired) {
        throw new TradeError('Trade proposal has expired and can no longer be countered.', 409);
    }

    const session = await models.mongoose.startSession();
    let newTradeId = null;
    let expiredInsideTx = false;

    try {
        await session.withTransaction(async () => {
            const freshCtx = await assertSeasonWritableInSession(ctx, models, actorUser, session);

            const existing = await attachSession(
                TradeModel.findOne({ _id: proposalId, ...freshCtx.scopeFilter }),
                session
            );
            if (!existing) {
                throw new TradeError('Trade proposal not found in this season.', 404);
            }
            if (isProposalExpired(existing) && existing.status === 'PENDING') {
                await TradeModel.findOneAndUpdate(
                    { _id: existing._id, ...freshCtx.scopeFilter, status: 'PENDING' },
                    { $set: { status: 'EXPIRED', failureReason: 'Proposal expired before counteroffer.' } },
                    { session }
                );
                expiredInsideTx = true;
                return;
            }
            if (existing.status !== 'PENDING') {
                throw new TradeError(
                    `Cannot counteroffer a trade with status "${existing.status}".`,
                    409
                );
            }
            if (expectedVersion != null && Number(existing.version || 1) !== Number(expectedVersion)) {
                throw new TradeError('Stale proposal version. Please refresh before counteroffering.', 409);
            }

            const [oldSender, oldReceiver] = await Promise.all([
                attachSession(TeamModel.findOne({ _id: existing.senderTeam, ...freshCtx.scopeFilter }), session),
                attachSession(TeamModel.findOne({ _id: existing.receiverTeam, ...freshCtx.scopeFilter }), session)
            ]);

            if (!oldSender || !oldReceiver) {
                throw new TradeError('Participating teams no longer exist in this season.', 404);
            }

            const isOldSender = toUpperCode(oldSender.code) === actorCode;
            const isOldReceiver = toUpperCode(oldReceiver.code) === actorCode;

            if (!isOldSender && !isOldReceiver) {
                throw new TradeError('Only participating teams in this trade can counteroffer.', 403);
            }
            if (!isOldReceiver) {
                throw new TradeError('Wait for the receiving team to respond before countering again, or cancel this proposal.', 403);
            }

            // Receiver of old proposal becomes Sender (proposer) of the counteroffer
            const newSender = oldReceiver;
            const newReceiver = oldSender;

            const validated = await validateTradeTerms({
                ctx: freshCtx,
                senderTeam: newSender,
                receiverTeam: newReceiver,
                offerPlayerIds,
                requestPlayerIds,
                purseAdjustmentInput: purseAdjustment,
                excludeProposalId: existing._id,
                session,
                mongooseLib: models.mongoose,
                PlayerReplacementModel: models.PlayerReplacement
            });

            newTradeId = new models.mongoose.Types.ObjectId();
            const nextVersion = Number(existing.version || 1) + 1;

            const claimedOld = await TradeModel.findOneAndUpdate(
                {
                    _id: existing._id,
                    ...freshCtx.scopeFilter,
                    status: 'PENDING',
                    version: existing.version || 1
                },
                {
                    $set: {
                        status: 'COUNTERED',
                        supersededByTradeId: newTradeId,
                        respondedByUserId: actorUser?.userId || null
                    }
                },
                { new: true, session }
            );

            if (!claimedOld) {
                throw new TradeError('Proposal was modified concurrently before your counteroffer completed.', 409);
            }

            let priorHistory;
            if (Array.isArray(existing.counterOfferHistory) && existing.counterOfferHistory.length > 0) {
                priorHistory = existing.counterOfferHistory.map(item =>
                    (typeof item.toObject === 'function' ? item.toObject() : { ...item })
                );
            } else {
                const legacyOfferIds = (existing.offerPlayers || []).map(getIdString).filter(Boolean);
                const legacyRequestIds = (existing.requestPlayers || []).map(getIdString).filter(Boolean);
                const [legacyOfferDocs, legacyRequestDocs] = await Promise.all([
                    legacyOfferIds.length > 0 ? fetchPlayersScoped(freshCtx, PlayerModel, legacyOfferIds, session) : [],
                    legacyRequestIds.length > 0 ? fetchPlayersScoped(freshCtx, PlayerModel, legacyRequestIds, session) : []
                ]);
                priorHistory = [{
                    version: 1,
                    proposedByTeam: oldSender._id,
                    proposedByCode: toUpperCode(oldSender.code),
                    toTeam: oldReceiver._id,
                    toTeamCode: toUpperCode(oldReceiver.code),
                    offerPlayers: existing.offerPlayers,
                    requestPlayers: existing.requestPlayers,
                    offerPlayerSummaries: legacyOfferDocs.map(d => toPlayerSummary(hydrateTradePlayer(freshCtx, d))),
                    requestPlayerSummaries: legacyRequestDocs.map(d => toPlayerSummary(hydrateTradePlayer(freshCtx, d))),
                    purseAdjustment: existing.purseAdjustment || { payerSide: 'NONE', amount: 0 },
                    note: existing.note || '',
                    createdAt: existing.createdAt || new Date()
                }];
            }

            const nextHistoryEntry = {
                version: nextVersion,
                proposedByTeam: newSender._id,
                proposedByCode: toUpperCode(newSender.code),
                toTeam: newReceiver._id,
                toTeamCode: toUpperCode(newReceiver.code),
                offerPlayers: validated.offerIds,
                requestPlayers: validated.requestIds,
                offerPlayerSummaries: validated.offeredHydrated.map(toPlayerSummary),
                requestPlayerSummaries: validated.requestedHydrated.map(toPlayerSummary),
                purseAdjustment: validated.purseAdjustment,
                note: String(note || '').trim(),
                createdAt: new Date()
            };

            const childPayload = {
                _id: newTradeId,
                senderTeam: newSender._id,
                receiverTeam: newReceiver._id,
                senderTeamCode: toUpperCode(newSender.code),
                receiverTeamCode: toUpperCode(newReceiver.code),
                offerPlayers: validated.offerIds,
                requestPlayers: validated.requestIds,
                purseAdjustment: validated.purseAdjustment,
                status: 'PENDING',
                version: nextVersion,
                rootTradeId: existing.rootTradeId || existing._id,
                parentTradeId: existing._id,
                counterOfferHistory: [...priorHistory, nextHistoryEntry],
                note: String(note || '').trim(),
                proposedByUserId: actorUser?.userId || null
            };

            if (!freshCtx.isSeasonOne) {
                childPayload.seasonId = freshCtx.seasonId;
                childPayload.tournamentId = freshCtx.parentTournamentId;
                childPayload.season = freshCtx.seasonNumber ?? freshCtx.season;
            }

            await TradeModel.create([childPayload], { session });
        });
    } finally {
        await session.endSession();
    }

    if (expiredInsideTx) {
        emitScopedTradeEvent(deps.io, ctx, 'trade:expired', {
            tradeId: String(proposalId),
            status: 'EXPIRED'
        });
        throw new TradeError('Trade proposal has expired and can no longer be countered.', 409);
    }

    const hydratedCounter = await populateTradeDoc(ctx, TradeModel, newTradeId);
    emitScopedTradeEvent(deps.io, ctx, 'trade:countered', {
        tradeId: String(newTradeId),
        previousTradeId: String(proposalId),
        rootTradeId: String(hydratedCounter?.rootTradeId || proposalId),
        senderTeamCode: toUpperCode(hydratedCounter?.senderTeam?.code),
        receiverTeamCode: toUpperCode(hydratedCounter?.receiverTeam?.code),
        status: 'PENDING',
        version: hydratedCounter?.version || 2,
        trade: hydratedCounter
    });

    return hydratedCounter;
}

/**
 * Receiver responds to a PENDING proposal with ACCEPTED (atomic ACID completion) or REJECTED.
 */
export async function respondToTradeProposal({
    reqOrCtx,
    actorUser,
    proposalId,
    status,
    expectedVersion = null,
    deps = {}
}) {
    const normalizedAction = String(status || '').trim().toUpperCase();
    if (!['ACCEPTED', 'REJECTED'].includes(normalizedAction)) {
        throw new TradeError('Invalid response status. Expected ACCEPTED or REJECTED.', 400);
    }

    const models = resolveScopeModels(deps);
    if (!isValidObjectId(proposalId, models.mongoose)) {
        throw new TradeError('Invalid proposal ID.', 400);
    }

    const ctx = reqOrCtx.models
        ? reqOrCtx
        : await resolveControllerContext(reqOrCtx, { operation: TOURNAMENT_OPERATIONS.TRADE }, models);

    const actorCode = toUpperCode(actorUser?.teamCode);
    if (!actorCode) {
        throw new TradeError('Only assigned team owners can respond to trade proposals.', 403);
    }

    const { Team: TeamModel, Player: PlayerModel, AuctionState: AuctionStateModel, Trade: TradeModel } = ctx.models;

    const preExpired = await expireProposalIfDue(ctx, TradeModel, proposalId, deps.io);
    if (preExpired) {
        throw new TradeError('Trade proposal has expired.', 409);
    }

    // Handle REJECTED atomically
    if (normalizedAction === 'REJECTED') {
        const auctionState = await AuctionStateModel.findOne(ctx.scopeFilter);
        if (!auctionState || !auctionState.isTradingOpen) {
            throw new TradeError('Trading window is currently closed for this season.', 400);
        }

        const existing = await TradeModel.findOne({ _id: proposalId, ...ctx.scopeFilter })
            .populate('receiverTeam', 'code')
            .populate('senderTeam', 'code');
        if (!existing) {
            throw new TradeError('Trade proposal not found in this season.', 404);
        }
        if (toUpperCode(existing.receiverTeam?.code) !== actorCode) {
            throw new TradeError('Only the receiving team can reject this trade proposal.', 403);
        }
        if (isProposalExpired(existing) && existing.status === 'PENDING') {
            await expireProposalIfDue(ctx, TradeModel, existing._id, deps.io);
            throw new TradeError('Trade proposal has expired.', 409);
        }
        if (existing.status !== 'PENDING') {
            throw new TradeError(`Proposal has already been processed (status: ${existing.status}).`, 409);
        }
        if (expectedVersion != null && Number(existing.version || 1) !== Number(expectedVersion)) {
            throw new TradeError('Stale proposal version. Please refresh before responding.', 409);
        }

        const now = new Date();
        const rejected = await TradeModel.findOneAndUpdate(
            {
                _id: proposalId,
                ...ctx.scopeFilter,
                status: 'PENDING',
                version: existing.version || 1
            },
            {
                $set: {
                    status: 'REJECTED',
                    rejectedAt: now,
                    respondedByUserId: actorUser?.userId || null
                }
            },
            { new: true }
        );

        if (!rejected) {
            throw new TradeError('Proposal was modified concurrently.', 409);
        }

        const populatedRejected = await populateTradeDoc(ctx, TradeModel, rejected._id);
        emitScopedTradeEvent(deps.io, ctx, 'trade:rejected', {
            tradeId: String(rejected._id),
            senderTeamCode: toUpperCode(existing.senderTeam?.code),
            receiverTeamCode: toUpperCode(existing.receiverTeam?.code),
            status: 'REJECTED',
            trade: populatedRejected
        });

        return populatedRejected;
    }

    // Handle ACCEPTED -> COMPLETED strictly inside MongoDB ACID Transaction
    const session = await models.mongoose.startSession();
    let completedTradeId = null;
    let expiredInsideTx = false;

    try {
        await session.withTransaction(async () => {
            const freshCtx = await assertSeasonWritableInSession(ctx, models, actorUser, session);
            const now = new Date();

            // Step 1: Read proposal & verify receiver authorization + expiry + version inside transaction
            const existing = await attachSession(
                TradeModel.findOne({ _id: proposalId, ...freshCtx.scopeFilter }),
                session
            );
            if (!existing) {
                throw new TradeError('Trade proposal not found in this season.', 404);
            }

            if (isProposalExpired(existing, now) && existing.status === 'PENDING') {
                await TradeModel.findOneAndUpdate(
                    { _id: existing._id, ...freshCtx.scopeFilter, status: 'PENDING' },
                    { $set: { status: 'EXPIRED', failureReason: 'Proposal expired before acceptance.' } },
                    { session }
                );
                expiredInsideTx = true;
                return;
            }

            if (existing.status !== 'PENDING') {
                throw new TradeError(
                    `Proposal cannot be executed because its status is "${existing.status}".`,
                    409
                );
            }

            if (expectedVersion != null && Number(existing.version || 1) !== Number(expectedVersion)) {
                throw new TradeError('Stale proposal version cannot be executed.', 409);
            }

            const [senderTeam, receiverTeam] = await Promise.all([
                attachSession(TeamModel.findOne({ _id: existing.senderTeam, ...freshCtx.scopeFilter }), session),
                attachSession(TeamModel.findOne({ _id: existing.receiverTeam, ...freshCtx.scopeFilter }), session)
            ]);

            if (!senderTeam || !receiverTeam) {
                throw new TradeError('One or both teams no longer exist in this season.', 404);
            }
            if (toUpperCode(receiverTeam.code) !== actorCode) {
                throw new TradeError('Only the receiving team can accept this trade proposal.', 403);
            }

            // Step 2: Conditionally claim proposal status PENDING -> COMPLETED inside transaction
            const claimedTrade = await TradeModel.findOneAndUpdate(
                {
                    _id: existing._id,
                    ...freshCtx.scopeFilter,
                    status: 'PENDING',
                    version: existing.version || 1
                },
                {
                    $set: {
                        status: 'COMPLETED',
                        acceptedAt: now,
                        completedAt: now,
                        respondedByUserId: actorUser?.userId || null,
                        senderTeamCode: toUpperCode(senderTeam.code),
                        receiverTeamCode: toUpperCode(receiverTeam.code)
                    }
                },
                { new: true, session }
            );

            if (!claimedTrade) {
                throw new TradeError('Trade proposal was already accepted, countered, or cancelled concurrently.', 409);
            }

            // Step 3: Revalidate EVERY trade condition inside the active transaction
            const validated = await validateTradeTerms({
                ctx: freshCtx,
                senderTeam,
                receiverTeam,
                offerPlayerIds: existing.offerPlayers,
                requestPlayerIds: existing.requestPlayers,
                purseAdjustmentInput: existing.purseAdjustment,
                excludeProposalId: claimedTrade._id,
                checkPendingConflicts: false,
                session,
                mongooseLib: models.mongoose,
                PlayerReplacementModel: models.PlayerReplacement
            });

            const offerObjIds = validated.offerIds.map(id => new models.mongoose.Types.ObjectId(id));
            const requestObjIds = validated.requestIds.map(id => new models.mongoose.Types.ObjectId(id));
            const offerIdSet = new Set(validated.offerIds);
            const requestIdSet = new Set(validated.requestIds);

            // Step 4: Guarded bulk player ownership transfer + trade-once flag + Playing XI flags
            // NOTE: Preserves soldPrice, formerSoldPrice, retentionPrice, and globalPlayerId intact!
            if (offerObjIds.length > 0) {
                const offerClaimResult = await PlayerModel.updateMany(
                    {
                        ...freshCtx.scopeFilter,
                        _id: { $in: offerObjIds },
                        soldToTeam: senderTeam.code,
                        status: { $in: ['SOLD', 'RETAINED'] },
                        hasBeenTraded: { $ne: true }
                    },
                    {
                        $set: {
                            soldToTeam: receiverTeam.code,
                            hasBeenTraded: true,
                            tradedAt: now,
                            lastTradeId: claimedTrade._id,
                            acquiredVia: 'TRADE',
                            isInPlaying11: false,
                            isCaptain: false,
                            isViceCaptain: false
                        }
                    },
                    { session }
                );

                if ((offerClaimResult?.modifiedCount ?? 0) !== offerObjIds.length) {
                    throw new TradeError('Offered player ownership or trade eligibility changed concurrently.', 409);
                }
            }

            if (requestObjIds.length > 0) {
                const requestClaimResult = await PlayerModel.updateMany(
                    {
                        ...freshCtx.scopeFilter,
                        _id: { $in: requestObjIds },
                        soldToTeam: receiverTeam.code,
                        status: { $in: ['SOLD', 'RETAINED'] },
                        hasBeenTraded: { $ne: true }
                    },
                    {
                        $set: {
                            soldToTeam: senderTeam.code,
                            hasBeenTraded: true,
                            tradedAt: now,
                            lastTradeId: claimedTrade._id,
                            acquiredVia: 'TRADE',
                            isInPlaying11: false,
                            isCaptain: false,
                            isViceCaptain: false
                        }
                    },
                    { session }
                );

                if ((requestClaimResult?.modifiedCount ?? 0) !== requestObjIds.length) {
                    throw new TradeError('Requested player ownership or trade eligibility changed concurrently.', 409);
                }
            }

            // Step 5: Compute surgical Playing XI & Captaincy cleanup and updated squad/purse for BOTH teams
            const senderPlayersNext = [
                ...(senderTeam.playersBought || []).filter(id => !offerIdSet.has(String(id))),
                ...requestObjIds
            ];
            const receiverPlayersNext = [
                ...(receiverTeam.playersBought || []).filter(id => !requestIdSet.has(String(id))),
                ...offerObjIds
            ];

            const senderXINext = (senderTeam.playing11 || []).filter(id => !offerIdSet.has(String(id)));
            const receiverXINext = (receiverTeam.playing11 || []).filter(id => !requestIdSet.has(String(id)));

            const senderCaptainNext = senderTeam.captain && offerIdSet.has(String(senderTeam.captain))
                ? null
                : (senderTeam.captain || null);
            const senderViceNext = senderTeam.viceCaptain && offerIdSet.has(String(senderTeam.viceCaptain))
                ? null
                : (senderTeam.viceCaptain || null);

            const receiverCaptainNext = receiverTeam.captain && requestIdSet.has(String(receiverTeam.captain))
                ? null
                : (receiverTeam.captain || null);
            const receiverViceNext = receiverTeam.viceCaptain && requestIdSet.has(String(receiverTeam.viceCaptain))
                ? null
                : (receiverTeam.viceCaptain || null);

            const amount = validated.purseAdjustment.amount;
            const payerSide = validated.purseAdjustment.payerSide;

            const senderFilter = {
                _id: senderTeam._id,
                ...freshCtx.scopeFilter,
                ...(payerSide === 'SENDER' && amount > 0 ? { remainingPurse: { $gte: amount } } : {})
            };
            const receiverFilter = {
                _id: receiverTeam._id,
                ...freshCtx.scopeFilter,
                ...(payerSide === 'RECEIVER' && amount > 0 ? { remainingPurse: { $gte: amount } } : {})
            };

            const senderTotalSpentNext = roundCurrency(
                Math.max(0, Number(senderTeam.totalPurse ?? validated.limits.defaultPurse) - validated.projections.sender.projectedPurse)
            );
            const receiverTotalSpentNext = roundCurrency(
                Math.max(0, Number(receiverTeam.totalPurse ?? validated.limits.defaultPurse) - validated.projections.receiver.projectedPurse)
            );

            const updatedSender = await TeamModel.findOneAndUpdate(
                senderFilter,
                {
                    $set: {
                        playersBought: senderPlayersNext,
                        playing11: senderXINext,
                        captain: senderCaptainNext,
                        viceCaptain: senderViceNext,
                        squadSize: validated.projections.sender.projectedSquad,
                        overseasCount: validated.projections.sender.projectedOverseas,
                        remainingPurse: validated.projections.sender.projectedPurse,
                        totalSpent: senderTotalSpentNext
                    }
                },
                { new: true, session }
            );
            if (!updatedSender) {
                throw new TradeError(`Team ${senderTeam.code} purse or state changed concurrently.`, 409);
            }

            const updatedReceiver = await TeamModel.findOneAndUpdate(
                receiverFilter,
                {
                    $set: {
                        playersBought: receiverPlayersNext,
                        playing11: receiverXINext,
                        captain: receiverCaptainNext,
                        viceCaptain: receiverViceNext,
                        squadSize: validated.projections.receiver.projectedSquad,
                        overseasCount: validated.projections.receiver.projectedOverseas,
                        remainingPurse: validated.projections.receiver.projectedPurse,
                        totalSpent: receiverTotalSpentNext
                    }
                },
                { new: true, session }
            );
            if (!updatedReceiver) {
                throw new TradeError(`Team ${receiverTeam.code} purse or state changed concurrently.`, 409);
            }

            // Step 6: Cancel any other competing PENDING proposals involving these players
            const allInvolvedObjIds = [...offerObjIds, ...requestObjIds];
            await TradeModel.updateMany(
                {
                    ...freshCtx.scopeFilter,
                    _id: { $ne: claimedTrade._id },
                    status: 'PENDING',
                    $or: [
                        { offerPlayers: { $in: allInvolvedObjIds } },
                        { requestPlayers: { $in: allInvolvedObjIds } }
                    ]
                },
                {
                    $set: {
                        status: 'CANCELLED',
                        cancelledAt: now,
                        cancelledByRole: 'SYSTEM',
                        cancellationReason: 'Automatically cancelled: involved player(s) completed another trade.',
                        failureReason: 'Player became ineligible after completing another trade.'
                    }
                },
                { session }
            );

            completedTradeId = claimedTrade._id;
        });
    } finally {
        await session.endSession();
    }

    if (expiredInsideTx) {
        emitScopedTradeEvent(deps.io, ctx, 'trade:expired', {
            tradeId: String(proposalId),
            status: 'EXPIRED'
        });
        throw new TradeError('Trade proposal has expired.', 409);
    }

    const completedTrade = await populateTradeDoc(ctx, TradeModel, completedTradeId);
    emitScopedTradeEvent(deps.io, ctx, 'trade:completed', {
        tradeId: String(completedTradeId),
        senderTeamCode: toUpperCode(completedTrade?.senderTeam?.code),
        receiverTeamCode: toUpperCode(completedTrade?.receiverTeam?.code),
        status: 'COMPLETED',
        trade: completedTrade
    });

    return completedTrade;
}

/**
 * Proposer cancels their own PENDING proposal inside a MongoDB transaction.
 */
export async function cancelTradeProposal({
    reqOrCtx,
    actorUser,
    proposalId,
    reason = 'Cancelled by proposing team',
    deps = {}
}) {
    const models = resolveScopeModels(deps);
    if (!isValidObjectId(proposalId, models.mongoose)) {
        throw new TradeError('Invalid proposal ID.', 400);
    }

    const ctx = reqOrCtx.models
        ? reqOrCtx
        : await resolveControllerContext(reqOrCtx, { operation: TOURNAMENT_OPERATIONS.TRADE }, models);

    const actorCode = toUpperCode(actorUser?.teamCode);
    if (!actorCode) {
        throw new TradeError('Only assigned team owners can cancel proposals.', 403);
    }

    const { Team: TeamModel, Trade: TradeModel } = ctx.models;

    const preExpired = await expireProposalIfDue(ctx, TradeModel, proposalId, deps.io);
    if (preExpired) {
        throw new TradeError('Trade proposal has already expired.', 409);
    }

    const session = await models.mongoose.startSession();
    let cancelledId = null;
    let expiredInsideTx = false;

    try {
        await session.withTransaction(async () => {
            const freshCtx = await assertSeasonWritableInSession(ctx, models, actorUser, session);
            const existing = await attachSession(
                TradeModel.findOne({ _id: proposalId, ...freshCtx.scopeFilter }),
                session
            );
            if (!existing) {
                throw new TradeError('Trade proposal not found in this season.', 404);
            }

            const senderTeam = await attachSession(
                TeamModel.findOne({ _id: existing.senderTeam, ...freshCtx.scopeFilter }),
                session
            );
            if (!senderTeam || toUpperCode(senderTeam.code) !== actorCode) {
                throw new TradeError('Only the proposing team can cancel this trade proposal.', 403);
            }

            if (isProposalExpired(existing) && existing.status === 'PENDING') {
                await TradeModel.findOneAndUpdate(
                    { _id: existing._id, ...freshCtx.scopeFilter, status: 'PENDING' },
                    { $set: { status: 'EXPIRED', failureReason: 'Proposal expired before cancellation.' } },
                    { session }
                );
                expiredInsideTx = true;
                return;
            }

            if (existing.status !== 'PENDING') {
                throw new TradeError(`Cannot cancel a proposal with status "${existing.status}".`, 409);
            }

            const now = new Date();
            const cancelled = await TradeModel.findOneAndUpdate(
                {
                    _id: existing._id,
                    ...freshCtx.scopeFilter,
                    status: 'PENDING',
                    version: existing.version || 1
                },
                {
                    $set: {
                        status: 'CANCELLED',
                        cancelledAt: now,
                        cancelledByRole: 'PROPOSER',
                        cancelledByUserId: actorUser?.userId || null,
                        cancellationReason: String(reason || 'Cancelled by proposing team').trim()
                    }
                },
                { new: true, session }
            );
            if (!cancelled) {
                throw new TradeError('Proposal status changed concurrently.', 409);
            }
            cancelledId = cancelled._id;
        });
    } finally {
        await session.endSession();
    }

    if (expiredInsideTx) {
        emitScopedTradeEvent(deps.io, ctx, 'trade:expired', {
            tradeId: String(proposalId),
            status: 'EXPIRED'
        });
        throw new TradeError('Trade proposal has already expired.', 409);
    }

    const cancelledTrade = await populateTradeDoc(ctx, TradeModel, cancelledId);
    emitScopedTradeEvent(deps.io, ctx, 'trade:cancelled', {
        tradeId: String(cancelledId),
        senderTeamCode: toUpperCode(cancelledTrade?.senderTeam?.code),
        receiverTeamCode: toUpperCode(cancelledTrade?.receiverTeam?.code),
        status: 'CANCELLED',
        cancelledByRole: 'PROPOSER',
        trade: cancelledTrade
    });

    return cancelledTrade;
}

/**
 * Admin cancels any PENDING proposal in a season inside a transaction with mandatory audit logging.
 */
export async function adminCancelTradeProposal({
    reqOrCtx,
    actorUser,
    proposalId,
    reason,
    deps = {}
}) {
    if (String(actorUser?.role || '').toLowerCase() !== 'admin') {
        throw new TradeError('Admin authorization is required.', 403);
    }
    const trimmedReason = String(reason || '').trim();
    if (!trimmedReason) {
        throw new TradeError('A cancellation reason is required for admin intervention.', 400);
    }

    const models = resolveScopeModels(deps);
    if (!isValidObjectId(proposalId, models.mongoose)) {
        throw new TradeError('Invalid proposal ID.', 400);
    }

    const ctx = reqOrCtx.models
        ? reqOrCtx
        : await resolveControllerContext(reqOrCtx, { operation: TOURNAMENT_OPERATIONS.TRADE }, models);

    const { Trade: TradeModel } = ctx.models;
    const session = await models.mongoose.startSession();
    let cancelledId = null;

    try {
        await session.withTransaction(async () => {
            const freshCtx = await assertSeasonWritableInSession(ctx, models, actorUser, session);
            const existing = await attachSession(
                TradeModel.findOne({ _id: proposalId, ...freshCtx.scopeFilter }),
                session
            );
            if (!existing) {
                throw new TradeError('Trade proposal not found in this season.', 404);
            }
            if (existing.status !== 'PENDING') {
                throw new TradeError(`Only PENDING proposals can be cancelled by admin (current status: "${existing.status}").`, 409);
            }

            const now = new Date();
            const updated = await TradeModel.findOneAndUpdate(
                {
                    _id: existing._id,
                    ...freshCtx.scopeFilter,
                    status: 'PENDING',
                    version: existing.version || 1
                },
                {
                    $set: {
                        status: 'CANCELLED',
                        cancelledAt: now,
                        cancelledByRole: 'ADMIN',
                        cancelledByUserId: actorUser?.userId || null,
                        cancellationReason: trimmedReason
                    }
                },
                { new: true, session }
            );
            if (!updated) {
                throw new TradeError('Proposal status changed concurrently.', 409);
            }
            cancelledId = updated._id;

            const auditPayload = {
                adminId: actorUser.userId,
                operation: 'ADMIN_TRADE_CANCEL',
                reason: trimmedReason,
                affectedCollection: freshCtx.isSeasonOne ? 'Trade' : 'SeasonTrade',
                affectedIds: [String(updated._id)],
                before: {
                    status: existing.status,
                    version: existing.version || 1,
                    senderTeam: String(existing.senderTeam),
                    receiverTeam: String(existing.receiverTeam)
                },
                after: {
                    status: 'CANCELLED',
                    cancelledAt: now,
                    seasonId: freshCtx.seasonId ? String(freshCtx.seasonId) : null,
                    tournamentId: freshCtx.parentTournamentId ? String(freshCtx.parentTournamentId) : null
                },
                timestamp: now
            };

            if (freshCtx.seasonId && freshCtx.seasonDoc) {
                await models.Season.findByIdAndUpdate(
                    freshCtx.seasonId,
                    { $push: { auditLog: auditPayload } },
                    { session }
                );
            }

            if (freshCtx.parentTournamentId) {
                await recordTournamentAudit(models.Tournament, freshCtx.parentTournamentId, auditPayload, session);
            }
        });
    } finally {
        await session.endSession();
    }

    const cancelledTrade = await populateTradeDoc(ctx, TradeModel, cancelledId);
    emitScopedTradeEvent(deps.io, ctx, 'trade:cancelled', {
        tradeId: String(cancelledId),
        senderTeamCode: toUpperCode(cancelledTrade?.senderTeam?.code),
        receiverTeamCode: toUpperCode(cancelledTrade?.receiverTeam?.code),
        status: 'CANCELLED',
        cancelledByRole: 'ADMIN',
        cancellationReason: trimmedReason,
        trade: cancelledTrade
    });

    return cancelledTrade;
}

/**
 * Paginated completed trades reader (supports legacy ACCEPTED + new COMPLETED).
 */
export async function listCompletedTrades({
    ctx,
    page = 1,
    limit = 20,
    teamCode = null
}) {
    const { Trade: TradeModel, Team: TeamModel } = ctx.models;
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
    const skip = (safePage - 1) * safeLimit;

    const filter = {
        ...ctx.scopeFilter,
        status: { $in: COMPLETED_TRADE_STATUSES }
    };

    if (teamCode) {
        const team = await TeamModel.findOne({ ...ctx.scopeFilter, code: toUpperCode(teamCode) }).select('_id');
        if (team) {
            filter.$or = [{ senderTeam: team._id }, { receiverTeam: team._id }];
        } else {
            return { trades: [], total: 0, page: safePage, limit: safeLimit, totalPages: 1, hasMore: false };
        }
    }

    const playerPopulate = ctx.isSeasonOne
        ? [{ path: 'offerPlayers' }, { path: 'requestPlayers' }]
        : [
              { path: 'offerPlayers', populate: SEASON_PLAYER_POPULATE },
              { path: 'requestPlayers', populate: SEASON_PLAYER_POPULATE }
          ];

    const [docs, total] = await Promise.all([
        TradeModel.find(filter)
            .select('-__v')
            .populate('senderTeam', 'code name logo remainingPurse squadSize overseasCount')
            .populate('receiverTeam', 'code name logo remainingPurse squadSize overseasCount')
            .populate(playerPopulate)
            .sort({ completedAt: -1, updatedAt: -1 })
            .skip(skip)
            .limit(safeLimit),
        TradeModel.countDocuments(filter)
    ]);

    const trades = docs.map(d => hydratePopulatedTrade(ctx, d));
    const totalPages = Math.max(1, Math.ceil(total / safeLimit));

    return {
        trades,
        total,
        page: safePage,
        limit: safeLimit,
        totalPages,
        hasMore: safePage < totalPages
    };
}

/**
 * Paginated team Sent / Received proposals + season limits & window status.
 */
export async function listTeamProposals({
    ctx,
    teamCode,
    page = 1,
    limit = 20,
    status = null
}) {
    const { Trade: TradeModel, Team: TeamModel, AuctionState: AuctionStateModel } = ctx.models;
    await sweepExpiredProposalsInScope(ctx, TradeModel);
    const myTeam = await TeamModel.findOne({ ...ctx.scopeFilter, code: toUpperCode(teamCode) })
        .select('_id code name');

    if (!myTeam) {
        throw new TradeError('Team not found in this season.', 404);
    }

    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
    const skip = (safePage - 1) * safeLimit;

    const statusFilter = status && status !== 'ALL' ? { status: String(status).toUpperCase() } : {};
    const sentFilter = { ...ctx.scopeFilter, senderTeam: myTeam._id, ...statusFilter };
    const receivedFilter = { ...ctx.scopeFilter, receiverTeam: myTeam._id, ...statusFilter };

    const playerPopulate = ctx.isSeasonOne
        ? [{ path: 'offerPlayers' }, { path: 'requestPlayers' }]
        : [
              { path: 'offerPlayers', populate: SEASON_PLAYER_POPULATE },
              { path: 'requestPlayers', populate: SEASON_PLAYER_POPULATE }
          ];

    const [sentDocs, receivedDocs, totalSent, totalReceived, auctionState] = await Promise.all([
        TradeModel.find(sentFilter)
            .select('-__v')
            .populate('senderTeam', 'code name logo remainingPurse squadSize overseasCount')
            .populate('receiverTeam', 'code name logo remainingPurse squadSize overseasCount')
            .populate(playerPopulate)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(safeLimit),
        TradeModel.find(receivedFilter)
            .select('-__v')
            .populate('senderTeam', 'code name logo remainingPurse squadSize overseasCount')
            .populate('receiverTeam', 'code name logo remainingPurse squadSize overseasCount')
            .populate(playerPopulate)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(safeLimit),
        TradeModel.countDocuments(sentFilter),
        TradeModel.countDocuments(receivedFilter),
        AuctionStateModel.findOne(ctx.scopeFilter).select('isTradingOpen')
    ]);

    const activeSeasonDoc = ctx.seasonDoc || ctx.tournament;
    const seasonStatus = activeSeasonDoc?.status || 'OPEN';
    const seasonPhase = activeSeasonDoc?.seasonPhase || 'NOT_STARTED';
    const isReadOnly =
        seasonStatus === 'CLOSED' ||
        seasonStatus === 'ARCHIVED' ||
        seasonPhase === 'SEASON_ENDED';

    return {
        sent: sentDocs.map(d => hydratePopulatedTrade(ctx, d)),
        received: receivedDocs.map(d => hydratePopulatedTrade(ctx, d)),
        isTradingOpen: Boolean(auctionState?.isTradingOpen),
        isReadOnly,
        seasonStatus,
        seasonPhase,
        limits: resolveSeasonTradeLimits(ctx),
        pagination: {
            page: safePage,
            limit: safeLimit,
            totalSent,
            totalReceived,
            hasMoreSent: skip + sentDocs.length < totalSent,
            hasMoreReceived: skip + receivedDocs.length < totalReceived
        }
    };
}

/**
 * Admin Trade Monitor: season-scoped overview across all statuses with summary metrics and eligibility snapshot.
 */
export async function getAdminTradeMonitorData({
    ctx,
    status = 'ALL',
    teamCode = '',
    page = 1,
    limit = 25
}) {
    const { Trade: TradeModel, Team: TeamModel, Player: PlayerModel, AuctionState: AuctionStateModel } = ctx.models;
    await sweepExpiredProposalsInScope(ctx, TradeModel);
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 25));
    const skip = (safePage - 1) * safeLimit;

    const filter = { ...ctx.scopeFilter };
    const normalizedStatus = String(status || 'ALL').toUpperCase();
    if (normalizedStatus === 'COMPLETED') {
        filter.status = { $in: COMPLETED_TRADE_STATUSES };
    } else if (normalizedStatus !== 'ALL') {
        filter.status = normalizedStatus;
    }

    if (teamCode) {
        const team = await TeamModel.findOne({ ...ctx.scopeFilter, code: toUpperCode(teamCode) }).select('_id');
        if (team) {
            filter.$or = [{ senderTeam: team._id }, { receiverTeam: team._id }];
        } else {
            return {
                trades: [],
                summary: { PENDING: 0, COUNTERED: 0, COMPLETED: 0, REJECTED: 0, CANCELLED: 0, EXPIRED: 0 },
                tradedPlayersCount: 0,
                eligiblePlayersCount: 0,
                isTradingOpen: false,
                limits: resolveSeasonTradeLimits(ctx),
                pagination: { page: safePage, limit: safeLimit, total: 0, totalPages: 1 }
            };
        }
    }

    const playerPopulate = ctx.isSeasonOne
        ? [{ path: 'offerPlayers' }, { path: 'requestPlayers' }]
        : [
              { path: 'offerPlayers', populate: SEASON_PLAYER_POPULATE },
              { path: 'requestPlayers', populate: SEASON_PLAYER_POPULATE }
          ];

    const [
        docs,
        total,
        pendingCount,
        counteredCount,
        completedCount,
        rejectedCount,
        cancelledCount,
        expiredCount,
        tradedPlayersCount,
        eligiblePlayersCount,
        auctionState
    ] = await Promise.all([
        TradeModel.find(filter)
            .select('-__v')
            .populate('senderTeam', 'code name logo remainingPurse squadSize overseasCount')
            .populate('receiverTeam', 'code name logo remainingPurse squadSize overseasCount')
            .populate(playerPopulate)
            .sort({ updatedAt: -1, createdAt: -1 })
            .skip(skip)
            .limit(safeLimit),
        TradeModel.countDocuments(filter),
        TradeModel.countDocuments({ ...ctx.scopeFilter, status: 'PENDING' }),
        TradeModel.countDocuments({ ...ctx.scopeFilter, status: 'COUNTERED' }),
        TradeModel.countDocuments({ ...ctx.scopeFilter, status: { $in: COMPLETED_TRADE_STATUSES } }),
        TradeModel.countDocuments({ ...ctx.scopeFilter, status: 'REJECTED' }),
        TradeModel.countDocuments({ ...ctx.scopeFilter, status: 'CANCELLED' }),
        TradeModel.countDocuments({ ...ctx.scopeFilter, status: 'EXPIRED' }),
        PlayerModel.countDocuments({ ...ctx.scopeFilter, status: { $in: ['SOLD', 'RETAINED'] }, hasBeenTraded: true }),
        PlayerModel.countDocuments({ ...ctx.scopeFilter, status: { $in: ['SOLD', 'RETAINED'] }, hasBeenTraded: { $ne: true } }),
        AuctionStateModel.findOne(ctx.scopeFilter).select('isTradingOpen')
    ]);

    return {
        trades: docs.map(d => hydratePopulatedTrade(ctx, d)),
        summary: {
            PENDING: pendingCount,
            COUNTERED: counteredCount,
            COMPLETED: completedCount,
            REJECTED: rejectedCount,
            CANCELLED: cancelledCount,
            EXPIRED: expiredCount
        },
        tradedPlayersCount,
        eligiblePlayersCount,
        isTradingOpen: Boolean(auctionState?.isTradingOpen),
        limits: resolveSeasonTradeLimits(ctx),
        seasonStatus: ctx.seasonDoc?.status || 'ACTIVE',
        pagination: {
            page: safePage,
            limit: safeLimit,
            total,
            totalPages: Math.max(1, Math.ceil(total / safeLimit))
        }
    };
}
