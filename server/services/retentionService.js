import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Season from '../models/Season.js';
import SeasonTeam from '../models/SeasonTeam.js';
import SeasonPlayer from '../models/SeasonPlayer.js';
import { getIO } from '../socketHandler.js';
import { getSeasonContext, hydrateSeasonPlayer, SEASON_PLAYER_POPULATE } from '../utils/seasonContext.js';
import {
    assertTournamentWritable,
    recordTournamentAudit,
    TOURNAMENT_OPERATIONS,
    TournamentPolicyError
} from '../utils/tournamentPolicy.js';
import { validateRetentionConfig } from './seasonSeeder.js';
import { resolveAcquisitionConfig, resolveAuthoritativePlayerOverseas } from '../utils/acquisitionConfig.js';
import { resolveTeamLogo } from '../data/teams.js';

export class RetentionError extends Error {
    constructor(message, statusCode = 400, code = null) {
        super(message);
        this.name = 'RetentionError';
        this.statusCode = statusCode;
        if (code) this.code = code;
    }
}

export function computeRetentionConfigVersion(seasonDoc) {
    const cfg = seasonDoc?.retentionConfig || {};
    const acq = seasonDoc?.auctionConfig || {};
    const retentionEndAt = seasonDoc?.schedules?.retentionEndAt
        ? new Date(seasonDoc.schedules.retentionEndAt).toISOString()
        : null;
    const fingerprintObj = {
        maxRetentions: Number(cfg.maxRetentions ?? 0),
        baseRtmCards: Number(cfg.baseRtmCards ?? 0),
        pricingMode: cfg.pricingMode || null,
        predefinedSlotPrices: Array.isArray(cfg.predefinedSlotPrices) ? cfg.predefinedSlotPrices.map(Number) : [],
        retentionEndAt,
        maxOverseas: Number(acq.maxOverseas ?? 8),
        maxSquadSize: Number(acq.maxSquadSize ?? 25),
        defaultPurse: Number(acq.defaultPurse ?? 120)
    };
    return crypto.createHash('sha256').update(JSON.stringify(fingerprintObj)).digest('hex').slice(0, 16);
}

const activeLockOperations = new Set();

function isTransactionUnsupportedError(err) {
    const msg = err?.message || '';
    return (
        err?.code === 20 ||
        err?.codeName === 'IllegalOperation' ||
        msg.includes('Transaction numbers are only allowed on a replica set') ||
        msg.includes('replica set')
    );
}

/**
 * Computes Available RTM = Base RTM + Unused Retention Slots + Admin Bonus RTM - Used RTM.
 */
export function computeAvailableRtmCards(team, retentionConfig) {
    const maxRetentions = Number(retentionConfig?.maxRetentions || 0);
    const actualRetentions = Array.isArray(team.retainedPlayers) ? team.retainedPlayers.length : 0;
    const unusedSlots = Math.max(0, maxRetentions - actualRetentions);
    const baseRtm = Number(team.baseRtmCards ?? retentionConfig?.baseRtmCards ?? 0);
    const bonusRtm = Number(team.adminBonusRtmCards || 0);
    const usedRtm = Number(team.usedRtmCards || 0);

    return {
        maxRetentions,
        actualRetentions,
        unusedSlots,
        baseRtm,
        bonusRtm,
        usedRtm,
        availableRtm: Math.max(0, baseRtm + unusedSlots + bonusRtm - usedRtm)
    };
}

/**
 * Calculates retention price for a 1-based retention order.
 */
export function calculateRetentionPrice(retentionConfig, order, playerDoc) {
    if (!retentionConfig) {
        throw new RetentionError('Tournament retentionConfig is not configured.', 400);
    }

    if (retentionConfig.pricingMode === 'PREDEFINED_SLOTS') {
        const slotPrice = retentionConfig.predefinedSlotPrices?.[order - 1];
        if (!Number.isFinite(Number(slotPrice)) || Number(slotPrice) <= 0) {
            throw new RetentionError(`Missing or invalid predefined slot price for retention order ${order}.`, 400);
        }
        return Number(slotPrice);
    }

    if (retentionConfig.pricingMode === 'PREVIOUS_PRICE') {
        const prevPrice = Number(playerDoc?.formerSoldPrice);
        if (!Number.isFinite(prevPrice) || prevPrice <= 0) {
            const hydrated = hydrateSeasonPlayer(playerDoc);
            const playerName = hydrated?.name || String(playerDoc?._id || 'unknown');
            throw new RetentionError(
                `Player "${playerName}" is missing a valid previous-season auction purchase price (formerSoldPrice) required for PREVIOUS_PRICE mode.`,
                400
            );
        }
        return prevPrice;
    }

    throw new RetentionError(`Unsupported pricingMode: ${retentionConfig.pricingMode}`, 400);
}

function assertSeasonTwoPlusContext(ctx) {
    if (Number(ctx.seasonNumber ?? ctx.season ?? 1) < 2) {
        throw new RetentionError('Retention & RTM are only supported on Season 2+ editions.', 400);
    }
}

/**
 * Admin: Get season retention configuration.
 */
export async function getRetentionConfig(seasonId, deps = {}) {
    const ctx = await getSeasonContext(seasonId, deps);
    assertSeasonTwoPlusContext(ctx);
    return {
        seasonId: ctx.seasonId,
        tournamentId: ctx.seasonId,
        parentTournamentId: ctx.parentTournamentId,
        season: ctx.seasonNumber,
        status: ctx.seasonDoc.status,
        retentionLocked: Boolean(ctx.seasonDoc.retentionLocked),
        retentionConversionAppliedAt: ctx.seasonDoc.retentionConversionAppliedAt || null,
        retentionConfig: ctx.seasonDoc.retentionConfig,
        rtmLockSummaries: ctx.seasonDoc.rtmLockSummaries || []
    };
}

/**
 * Admin: Update retention configuration before locking or retention selection starts.
 */
export async function updateRetentionConfig(seasonId, newConfig, adminUser, options = {}, deps = {}) {
    if (adminUser?.role !== 'admin') {
        throw new RetentionError('Only admins can update retention configuration.', 403);
    }

    const SeasonModel = deps.Season || deps.Tournament || Season;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const ctx = await getSeasonContext(seasonId, deps);
    assertSeasonTwoPlusContext(ctx);

    assertTournamentWritable(ctx.seasonDoc, TOURNAMENT_OPERATIONS.RETENTION_CONFIG, {
        userRole: adminUser.role,
        adminId: adminUser.userId
    });

    const teamsWithRetentions = await SeasonTeamModel.countDocuments({
        seasonId: ctx.seasonId,
        $or: [
            { 'retainedPlayers.0': { $exists: true } },
            { retentionSubmitted: true }
        ]
    });
    if (teamsWithRetentions > 0) {
        throw new RetentionError(
            'Cannot modify retention configuration after retention selection has already started.',
            409
        );
    }

    const validated = validateRetentionConfig(newConfig);
    const beforeConfig = ctx.seasonDoc.retentionConfig
        ? (typeof ctx.seasonDoc.retentionConfig.toObject === 'function'
            ? ctx.seasonDoc.retentionConfig.toObject()
            : { ...ctx.seasonDoc.retentionConfig })
        : null;

    ctx.seasonDoc.retentionConfig = validated;
    await ctx.seasonDoc.save();

    await recordTournamentAudit(SeasonModel, ctx.seasonId, {
        adminId: adminUser.userId,
        operation: 'UPDATE_RETENTION_CONFIG',
        reason: options.reason || 'Admin updated retention configuration',
        affectedCollection: 'Season',
        affectedIds: [String(ctx.seasonId)],
        before: beforeConfig,
        after: validated
    });

    const SeasonTeamDocs = await SeasonTeamModel.find({ seasonId: ctx.seasonId });
    for (const team of SeasonTeamDocs) {
        team.baseRtmCards = validated.baseRtmCards;
        const rtmCalc = computeAvailableRtmCards(team, validated);
        team.remainingRtmCards = rtmCalc.availableRtm;
        await team.save();
    }

    return {
        seasonId: ctx.seasonId,
        tournamentId: ctx.seasonId,
        retentionConfig: validated,
        configVersion: computeRetentionConfigVersion(ctx.seasonDoc)
    };
}

/**
 * Team: View eligible former players, selected retained players, pricing & RTM summary.
 */
export async function getTeamRetentionState(seasonId, teamCode, deps = {}) {
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;
    const ctx = await getSeasonContext(seasonId, deps);
    assertSeasonTwoPlusContext(ctx);

    const normalizedCode = String(teamCode || '').toUpperCase();
    const team = await SeasonTeamModel.findOne({ seasonId: ctx.seasonId, code: normalizedCode });
    if (!team) {
        throw new RetentionError(`Team ${normalizedCode} not found in this season.`, 404);
    }

    const eligibleRaw = await SeasonPlayerModel.find({
        seasonId: ctx.seasonId,
        formerTeamCode: normalizedCode
    }).populate(SEASON_PLAYER_POPULATE);

    const retainedRaw = await SeasonPlayerModel.find({
        seasonId: ctx.seasonId,
        _id: { $in: (team.retainedPlayers || []).map(r => r.player) }
    }).populate(SEASON_PLAYER_POPULATE);

    const config = ctx.seasonDoc.retentionConfig;
    const limits = resolveAcquisitionConfig(ctx);
    const maxRetentions = Number(config?.maxRetentions || 0);
    const retainedCount = (team.retainedPlayers || []).length;
    const nextOrder = retainedCount + 1;
    const retentionEndAt = ctx.seasonDoc.schedules?.retentionEndAt || null;
    const deadlinePassed = Boolean(retentionEndAt && new Date(retentionEndAt) <= new Date());
    const retentionLocked = Boolean(ctx.tournament.retentionLocked);
    const seasonPhase = ctx.seasonDoc.seasonPhase || 'NOT_STARTED';
    const isPhaseActive = !retentionLocked && seasonPhase === 'RETENTION_STARTED' && !deadlinePassed;
    const isPhaseClosed = Boolean(retentionLocked || seasonPhase !== 'RETENTION_STARTED' || deadlinePassed);

    const eligiblePlayers = eligibleRaw.map(sp => {
        const hydrated = hydrateSeasonPlayer(sp);
        let projectedPrice = null;
        let priceError = null;
        if (!hydrated.isRetained && nextOrder <= maxRetentions) {
            try {
                projectedPrice = calculateRetentionPrice(config, nextOrder, sp);
            } catch (err) {
                priceError = err.message;
            }
        }
        return {
            ...hydrated,
            projectedRetentionPrice: projectedPrice,
            priceError
        };
    });

    const retainedMap = new Map(retainedRaw.map(sp => [String(sp._id), hydrateSeasonPlayer(sp)]));
    const selectedRetentions = (team.retainedPlayers || []).map(r => ({
        order: r.order,
        price: r.price,
        player: retainedMap.get(String(r.player)) || { _id: r.player }
    }));

    const rtmSummary = computeAvailableRtmCards(team, config);
    const initialPurse = Number(team.totalPurse || 120);
    const retentionSpend = Number(team.retentionCost || 0);
    const postRetentionPurse = Number((initialPurse - retentionSpend).toFixed(2));
    const lockSummary = (ctx.seasonDoc.rtmLockSummaries || []).find(
        (s) => String(s.teamCode || '').toUpperCase() === String(team.code || '').toUpperCase()
    ) || null;
    const allocatedRtmAtRetention = lockSummary
        ? Number(lockSummary.totalAllocatedRtmCards ?? 0)
        : Math.max(0, rtmSummary.baseRtm + rtmSummary.unusedSlots + rtmSummary.bonusRtm);
    const liveRemainingPurse = Number(team.remainingPurse);

    return {
        seasonId: ctx.seasonId,
        tournamentId: ctx.tournament._id,
        parentTournamentId: ctx.parentTournamentId,
        seasonName: ctx.seasonDoc.seasonName || null,
        teamCode: team.code,
        teamName: team.name,
        teamLogo: resolveTeamLogo(team.code, team.logo),
        retentionLocked,
        seasonPhase,
        retentionEndAt,
        deadlinePassed,
        isPhaseActive,
        isPhaseClosed,
        configVersion: computeRetentionConfigVersion(ctx.seasonDoc),
        retentionSubmitted: Boolean(team.retentionSubmitted),
        retentionSubmittedAt: team.retentionSubmittedAt || null,
        isLegacyPartial: Boolean(!team.retentionSubmitted && retainedCount > 0),
        maxOverseas: limits.maxOverseas,
        retentionConfig: config,
        maxRetentions,
        remainingSlots: Math.max(0, maxRetentions - retainedCount),
        retentionCost: retentionSpend,
        totalPurse: initialPurse,
        postRetentionPurse,
        remainingPurse: liveRemainingPurse,
        expectedRtmCards: rtmSummary.availableRtm,
        rtmBreakdown: rtmSummary,
        retentionSummary: {
            retainedCount,
            unusedSlots: Math.max(0, maxRetentions - retainedCount),
            initialPurse,
            retentionCost: retentionSpend,
            postRetentionPurse,
            allocatedRtmCards: allocatedRtmAtRetention,
            rtmSnapshotSource: lockSummary ? 'LOCK_SNAPSHOT' : 'DERIVED_FROM_RETENTION_COUNTS'
        },
        currentBalances: {
            remainingPurse: liveRemainingPurse,
            totalSpent: Number(team.totalSpent || 0),
            squadSize: Number(team.squadSize || 0),
            usedRtmCards: Number(team.usedRtmCards || 0),
            remainingRtmCards: rtmSummary.availableRtm
        },
        selectedRetentions,
        eligiblePlayers
    };
}

/**
 * Recalculates retention orders, prices, and team purse atomically inside a session.
 * Guarantees Remaining Purse = Initial Purse - Total Retention Cost (never double-deducted).
 */
async function recalculateAndPersistRetentions(team, orderedEntries, config, SeasonPlayerModel, session) {
    const newRetainedList = [];
    let totalRetentionCost = 0;

    for (let i = 0; i < orderedEntries.length; i++) {
        const order = i + 1;
        const playerDoc = orderedEntries[i];
        const price = calculateRetentionPrice(config, order, playerDoc);
        totalRetentionCost += price;

        playerDoc.status = 'RETAINED';
        playerDoc.soldToTeam = team.code;
        playerDoc.soldPrice = price;
        playerDoc.isRetained = true;
        playerDoc.retentionOrder = order;
        playerDoc.retentionPrice = price;
        await playerDoc.save({ session });

        newRetainedList.push({
            player: playerDoc._id,
            order,
            price
        });
    }

    const initialPurse = Number(team.totalPurse || 120);
    if (totalRetentionCost > initialPurse) {
        throw new RetentionError(
            `Insufficient purse for retention: total cost ₹${totalRetentionCost} Cr exceeds initial purse ₹${initialPurse} Cr.`,
            400
        );
    }

    const retainedIds = orderedEntries.map(p => p._id);
    const nonRetainedBoughtIds = (team.playersBought || []).filter(
        id => !retainedIds.some(rid => String(rid) === String(id)) &&
              !(team.retainedPlayers || []).some(old => String(old.player) === String(id))
    );

    const overseasRetained = orderedEntries.filter(p => {
        const h = hydrateSeasonPlayer(p);
        return resolveAuthoritativePlayerOverseas({ isSeasonOne: false }, p, h);
    }).length;

    team.retainedPlayers = newRetainedList;
    team.playersBought = [...nonRetainedBoughtIds, ...retainedIds];
    team.retentionCost = Number(totalRetentionCost.toFixed(2));
    team.totalSpent = Number(totalRetentionCost.toFixed(2));
    team.remainingPurse = Number((initialPurse - totalRetentionCost).toFixed(2));
    team.squadSize = team.playersBought.length;
    team.overseasCount = overseasRetained;
    await team.save({ session });
}

/**
 * Team: Select a former player for retention inside a MongoDB transaction.
 */
export async function selectRetentionPlayer(seasonId, teamCode, seasonPlayerId, actorUser, deps = {}) {
    const mongooseLib = deps.mongoose || mongoose;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;

    const ctx = await getSeasonContext(seasonId, deps);
    assertSeasonTwoPlusContext(ctx);
    assertTournamentWritable(ctx.seasonDoc, TOURNAMENT_OPERATIONS.RETENTION_SELECT, {
        userRole: actorUser?.role,
        adminId: actorUser?.userId
    });

    const normalizedCode = String(teamCode || '').toUpperCase();
    const config = ctx.seasonDoc.retentionConfig;
    const maxRetentions = Number(config?.maxRetentions || 0);

    const session = await mongooseLib.startSession();
    let updatedState = null;

    try {
        await session.withTransaction(async () => {
            const team = await SeasonTeamModel.findOne({
                seasonId: ctx.seasonId,
                code: normalizedCode
            }).session(session);
            if (!team) throw new RetentionError(`Team ${normalizedCode} not found.`, 404);
            if (team.retentionSubmitted) {
                throw new RetentionError(
                    'Final retention decision has already been submitted and locked for your franchise.',
                    409,
                    'RETENTION_ALREADY_SUBMITTED'
                );
            }

            const player = await SeasonPlayerModel.findOne({
                _id: seasonPlayerId,
                seasonId: ctx.seasonId
            }).populate(SEASON_PLAYER_POPULATE).session(session);
            if (!player) throw new RetentionError('Season player not found.', 404);

            if (player.formerTeamCode !== normalizedCode) {
                throw new RetentionError(
                    `Eligibility error: player belongs to former team "${player.formerTeamCode || 'NONE'}", not ${normalizedCode}.`,
                    403
                );
            }
            if (!player.rtmEligible && !player.formerTeamCode) {
                throw new RetentionError('Player is not eligible for retention.', 400);
            }
            if (player.isRetained || player.status === 'RETAINED') {
                throw new RetentionError('Player is already retained.', 409);
            }
            if (player.status !== 'AVAILABLE') {
                throw new RetentionError(`Player status is ${player.status}, cannot retain.`, 409);
            }

            const existingIds = (team.retainedPlayers || []).map(r => r.player);
            if (existingIds.length >= maxRetentions) {
                throw new RetentionError(`Maximum retention limit of ${maxRetentions} reached.`, 400);
            }

            const existingPlayerDocs = existingIds.length > 0
                ? await SeasonPlayerModel.find({
                    seasonId: ctx.seasonId,
                    _id: { $in: existingIds }
                }).populate(SEASON_PLAYER_POPULATE).session(session)
                : [];

            const orderedDocs = [...existingPlayerDocs, player];
            await recalculateAndPersistRetentions(team, orderedDocs, config, SeasonPlayerModel, session);
            updatedState = {
                teamCode: team.code,
                retainedCount: team.retainedPlayers.length,
                retentionCost: team.retentionCost,
                remainingPurse: team.remainingPurse,
                retainedPlayers: team.retainedPlayers
            };
        });
    } catch (err) {
        if (isTransactionUnsupportedError(err)) {
            throw new RetentionError('MongoDB replica set transactions are required for retention selection.', 503);
        }
        throw err;
    } finally {
        await session.endSession();
    }

    const io = deps.io !== undefined ? deps.io : getIO();
    if (io) {
        io.to(ctx.roomName).emit('retention:updated', {
            seasonId: String(ctx.seasonId),
            tournamentId: String(ctx.seasonId),
            ...updatedState
        });
    }

    return updatedState;
}

/**
 * Team: Remove a retained player before locking and recalculate order + purse atomically.
 */
export async function removeRetentionPlayer(seasonId, teamCode, seasonPlayerId, actorUser, deps = {}) {
    const mongooseLib = deps.mongoose || mongoose;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;

    const ctx = await getSeasonContext(seasonId, deps);
    assertSeasonTwoPlusContext(ctx);
    assertTournamentWritable(ctx.seasonDoc, TOURNAMENT_OPERATIONS.RETENTION_SELECT, {
        userRole: actorUser?.role,
        adminId: actorUser?.userId
    });

    const normalizedCode = String(teamCode || '').toUpperCase();
    const config = ctx.seasonDoc.retentionConfig;

    const session = await mongooseLib.startSession();
    let updatedState = null;

    try {
        await session.withTransaction(async () => {
            const team = await SeasonTeamModel.findOne({
                seasonId: ctx.seasonId,
                code: normalizedCode
            }).session(session);
            if (!team) throw new RetentionError(`Team ${normalizedCode} not found.`, 404);
            if (team.retentionSubmitted) {
                throw new RetentionError(
                    'Final retention decision has already been submitted and locked for your franchise.',
                    409,
                    'RETENTION_ALREADY_SUBMITTED'
                );
            }

            const isSelected = (team.retainedPlayers || []).some(r => String(r.player) === String(seasonPlayerId));
            if (!isSelected) {
                throw new RetentionError('Player is not in your retained list.', 404);
            }

            const playerToRemove = await SeasonPlayerModel.findOne({
                _id: seasonPlayerId,
                seasonId: ctx.seasonId
            }).session(session);
            if (playerToRemove) {
                playerToRemove.status = 'AVAILABLE';
                playerToRemove.soldToTeam = null;
                playerToRemove.soldPrice = null;
                playerToRemove.isRetained = false;
                playerToRemove.retentionOrder = null;
                playerToRemove.retentionPrice = null;
                await playerToRemove.save({ session });
            }

            const remainingIds = (team.retainedPlayers || [])
                .filter(r => String(r.player) !== String(seasonPlayerId))
                .sort((a, b) => a.order - b.order)
                .map(r => r.player);

            const remainingDocs = remainingIds.length > 0
                ? await SeasonPlayerModel.find({
                    seasonId: ctx.seasonId,
                    _id: { $in: remainingIds }
                }).populate(SEASON_PLAYER_POPULATE).session(session)
                : [];

            // Preserve original selection order
            const docMap = new Map(remainingDocs.map(d => [String(d._id), d]));
            const orderedRemaining = remainingIds.map(id => docMap.get(String(id))).filter(Boolean);

            await recalculateAndPersistRetentions(team, orderedRemaining, config, SeasonPlayerModel, session);
            updatedState = {
                teamCode: team.code,
                retainedCount: team.retainedPlayers.length,
                retentionCost: team.retentionCost,
                remainingPurse: team.remainingPurse,
                retainedPlayers: team.retainedPlayers
            };
        });
    } catch (err) {
        if (isTransactionUnsupportedError(err)) {
            throw new RetentionError('MongoDB replica set transactions are required for retention removal.', 503);
        }
        throw err;
    } finally {
        await session.endSession();
    }

    const io = deps.io !== undefined ? deps.io : getIO();
    if (io) {
        io.to(ctx.roomName).emit('retention:updated', {
            seasonId: String(ctx.seasonId),
            tournamentId: String(ctx.seasonId),
            ...updatedState
        });
    }

    return updatedState;
}

/**
 * Team: Atomically submit the franchise's one-time final retention decision inside a MongoDB transaction.
 * Supports empty selections (0 retentions), preserves exact ordered slot selection, recalculates
 * prices & purse on the server, locks the team's retention state permanently, and handles idempotent retries.
 */
export async function submitFinalRetention(seasonId, teamCode, payload = {}, actorUser = null, deps = {}) {
    const mongooseLib = deps.mongoose || mongoose;
    const SeasonModel = deps.Season || deps.Tournament || Season;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;

    const rawList = payload?.retainedPlayerIds;
    if (!Array.isArray(rawList)) {
        throw new RetentionError('retainedPlayerIds must be an array.', 400, 'INVALID_RETENTION_PAYLOAD');
    }

    const orderedIds = rawList.map((id) => String(id || '').trim()).filter(Boolean);
    if (orderedIds.length !== rawList.length) {
        throw new RetentionError('Each selected player ID must be a valid non-empty string.', 400, 'INVALID_RETENTION_PAYLOAD');
    }
    const uniqueSet = new Set(orderedIds);
    if (uniqueSet.size !== orderedIds.length) {
        throw new RetentionError('Duplicate players cannot appear multiple times in a final retention submission.', 400, 'DUPLICATE_PLAYERS');
    }

    for (const id of orderedIds) {
        if (!mongoose.Types.ObjectId.isValid(id)) {
            throw new RetentionError(`Invalid player identifier: ${id}`, 400, 'INVALID_PLAYER_ID');
        }
    }

    const ctx = await getSeasonContext(seasonId, deps);
    assertSeasonTwoPlusContext(ctx);
    assertTournamentWritable(ctx.seasonDoc, TOURNAMENT_OPERATIONS.RETENTION_SELECT, {
        userRole: actorUser?.role,
        adminId: actorUser?.userId
    });

    const retentionEndAt = ctx.seasonDoc.schedules?.retentionEndAt || null;
    if (retentionEndAt && new Date(retentionEndAt) <= new Date()) {
        throw new RetentionError('The retention submission deadline has passed.', 409, 'RETENTION_DEADLINE_PASSED');
    }

    const currentConfigVersion = computeRetentionConfigVersion(ctx.seasonDoc);
    if (payload?.expectedConfigVersion && String(payload.expectedConfigVersion) !== currentConfigVersion) {
        throw new RetentionError(
            'Retention rules or pricing were updated by the admin. Refresh to review updated values before confirming.',
            409,
            'RETENTION_CONFIG_CHANGED'
        );
    }

    const normalizedCode = String(teamCode || '').toUpperCase();
    const idempotencyKey = payload?.idempotencyKey ? String(payload.idempotencyKey).trim() : null;
    const limits = resolveAcquisitionConfig(ctx);

    const session = await mongooseLib.startSession();
    let result = null;
    let isIdempotentReplay = false;

    try {
        await session.withTransaction(async () => {
            const freshSeason = await SeasonModel.findById(ctx.seasonId).session(session);
            if (!freshSeason) {
                throw new RetentionError('Season not found.', 404);
            }
            if (freshSeason.retentionLocked || freshSeason.seasonPhase !== 'RETENTION_STARTED') {
                throw new RetentionError('Retention phase is closed and no longer accepting submissions.', 409, 'RETENTION_PHASE_CLOSED');
            }
            const freshDeadline = freshSeason.schedules?.retentionEndAt || null;
            if (freshDeadline && new Date(freshDeadline) <= new Date()) {
                throw new RetentionError('The retention submission deadline has passed.', 409, 'RETENTION_DEADLINE_PASSED');
            }

            const config = freshSeason.retentionConfig;
            const maxRetentions = Number(config?.maxRetentions || 0);
            if (!config || !config.pricingMode) {
                throw new RetentionError('Retention rules have not been configured by the admin yet.', 400, 'RETENTION_NOT_CONFIGURED');
            }

            const team = await SeasonTeamModel.findOne({
                seasonId: ctx.seasonId,
                code: normalizedCode
            }).session(session);
            if (!team) {
                throw new RetentionError(`Team ${normalizedCode} not found in this season.`, 404);
            }

            if (team.retentionSubmitted) {
                const existingOrderedIds = [...(team.retainedPlayers || [])]
                    .sort((a, b) => Number(a.order) - Number(b.order))
                    .map((r) => String(r.player));
                const sameSelection =
                    existingOrderedIds.length === orderedIds.length &&
                    existingOrderedIds.every((id, idx) => id === orderedIds[idx]);

                if (idempotencyKey && team.retentionSubmissionTxId === idempotencyKey && sameSelection) {
                    const rtmSummary = computeAvailableRtmCards(team, config);
                    isIdempotentReplay = true;
                    result = {
                        idempotentReplay: true,
                        seasonId: String(ctx.seasonId),
                        teamCode: team.code,
                        retainedCount: existingOrderedIds.length,
                        retentionCost: Number(team.retentionCost || 0),
                        remainingPurse: Number(team.remainingPurse),
                        retainedPlayers: team.retainedPlayers,
                        expectedRtmCards: rtmSummary.availableRtm,
                        rtmBreakdown: rtmSummary,
                        retentionSubmitted: true,
                        retentionSubmittedAt: team.retentionSubmittedAt,
                        configVersion: computeRetentionConfigVersion(freshSeason)
                    };
                    return;
                }

                throw new RetentionError(
                    'Final retention decision has already been submitted and locked for your franchise.',
                    409,
                    'RETENTION_ALREADY_SUBMITTED'
                );
            }

            if (orderedIds.length > maxRetentions) {
                throw new RetentionError(
                    `Maximum retention limit of ${maxRetentions} players exceeded (selected ${orderedIds.length}).`,
                    400,
                    'MAX_RETENTIONS_EXCEEDED'
                );
            }

            const candidateDocs = orderedIds.length > 0
                ? await SeasonPlayerModel.find({
                    seasonId: ctx.seasonId,
                    _id: { $in: orderedIds }
                }).populate(SEASON_PLAYER_POPULATE).session(session)
                : [];

            if (candidateDocs.length !== orderedIds.length) {
                throw new RetentionError(
                    'One or more selected players were not found in this season.',
                    404,
                    'PLAYER_NOT_IN_SEASON'
                );
            }

            const docById = new Map(candidateDocs.map((d) => [String(d._id), d]));
            const orderedDocs = orderedIds.map((id) => docById.get(id)).filter(Boolean);

            const newRetainedList = [];
            let totalRetentionCost = 0;
            let overseasRetained = 0;

            for (let i = 0; i < orderedDocs.length; i++) {
                const playerDoc = orderedDocs[i];
                const hydrated = hydrateSeasonPlayer(playerDoc);
                const playerLabel = hydrated?.name || String(playerDoc._id);

                if (String(playerDoc.formerTeamCode || '').toUpperCase() !== normalizedCode) {
                    throw new RetentionError(
                        `Eligibility error: ${playerLabel} belongs to "${playerDoc.formerTeamCode || 'NONE'}", not ${normalizedCode}.`,
                        403,
                        'PLAYER_NOT_ELIGIBLE_FOR_TEAM'
                    );
                }

                if (playerDoc.auctionEligible === false) {
                    throw new RetentionError(`Player ${playerLabel} is marked ineligible for this season.`, 400, 'PLAYER_INELIGIBLE');
                }

                const ownedByOtherTeam =
                    (playerDoc.isRetained || playerDoc.status === 'RETAINED') &&
                    String(playerDoc.soldToTeam || '').toUpperCase() !== normalizedCode;
                if (playerDoc.status === 'SOLD' || ownedByOtherTeam || (playerDoc.status !== 'AVAILABLE' && playerDoc.status !== 'RETAINED')) {
                    throw new RetentionError(
                        `Player ${playerLabel} is no longer available for retention (status: ${playerDoc.status}).`,
                        409,
                        'PLAYER_UNAVAILABLE'
                    );
                }

                if (resolveAuthoritativePlayerOverseas(ctx, playerDoc, hydrated)) {
                    overseasRetained += 1;
                }

                const order = i + 1;
                const price = calculateRetentionPrice(config, order, playerDoc);
                totalRetentionCost += price;

                newRetainedList.push({
                    player: playerDoc._id,
                    order,
                    price
                });
            }

            totalRetentionCost = Number(totalRetentionCost.toFixed(2));
            if (overseasRetained > limits.maxOverseas) {
                throw new RetentionError(
                    `Overseas player limit exceeded: selected ${overseasRetained} overseas players (max allowed ${limits.maxOverseas}).`,
                    400,
                    'MAX_OVERSEAS_EXCEEDED'
                );
            }

            const initialPurse = Number(team.totalPurse || limits.defaultPurse || 120);
            if (totalRetentionCost > initialPurse) {
                throw new RetentionError(
                    `Insufficient purse: total retention cost ₹${totalRetentionCost} Cr exceeds available purse ₹${initialPurse} Cr.`,
                    400,
                    'INSUFFICIENT_PURSE'
                );
            }

            // Release any prior unsubmitted legacy retained players for this team that were NOT included in final submission
            const retainedObjectIds = orderedDocs.map((p) => p._id);
            await SeasonPlayerModel.updateMany(
                {
                    seasonId: ctx.seasonId,
                    soldToTeam: normalizedCode,
                    isRetained: true,
                    ...(retainedObjectIds.length > 0 ? { _id: { $nin: retainedObjectIds } } : {})
                },
                {
                    $set: {
                        status: 'AVAILABLE',
                        soldToTeam: null,
                        soldPrice: null,
                        isRetained: false,
                        retentionOrder: null,
                        retentionPrice: null
                    }
                },
                { session }
            );

            // Persist all selected players atomically
            for (let i = 0; i < orderedDocs.length; i++) {
                const playerDoc = orderedDocs[i];
                const price = newRetainedList[i].price;
                playerDoc.status = 'RETAINED';
                playerDoc.soldToTeam = team.code;
                playerDoc.soldPrice = price;
                playerDoc.isRetained = true;
                playerDoc.retentionOrder = i + 1;
                playerDoc.retentionPrice = price;
                await playerDoc.save({ session });
            }

            const existingRetainedIds = new Set((team.retainedPlayers || []).map((r) => String(r.player)));
            const selectedIdSet = new Set(orderedIds);
            const nonRetainedBoughtIds = (team.playersBought || []).filter(
                (id) => !selectedIdSet.has(String(id)) && !existingRetainedIds.has(String(id))
            );
            const nextPlayersBought = [...nonRetainedBoughtIds, ...retainedObjectIds];

            const unusedSlots = Math.max(0, maxRetentions - orderedDocs.length);
            const baseRtmCards = Number(team.baseRtmCards ?? config?.baseRtmCards ?? 0);
            const bonusRtmCards = Number(team.adminBonusRtmCards || 0);
            const usedRtmCards = Number(team.usedRtmCards || 0);
            const expectedAvailableRtm = Math.max(0, baseRtmCards + unusedSlots + bonusRtmCards - usedRtmCards);

            const submittedAt = new Date();
            const txId = idempotencyKey || crypto.randomUUID();
            const remainingPurse = Number((initialPurse - totalRetentionCost).toFixed(2));

            const claimedTeam = await SeasonTeamModel.findOneAndUpdate(
                { _id: team._id, seasonId: ctx.seasonId, retentionSubmitted: { $ne: true } },
                {
                    $set: {
                        retainedPlayers: newRetainedList,
                        playersBought: nextPlayersBought,
                        retentionCost: totalRetentionCost,
                        totalSpent: totalRetentionCost,
                        remainingPurse,
                        squadSize: nextPlayersBought.length,
                        overseasCount: overseasRetained,
                        baseRtmCards,
                        unusedRetentionRtmBonus: unusedSlots,
                        remainingRtmCards: expectedAvailableRtm,
                        retentionSubmitted: true,
                        retentionSubmittedAt: submittedAt,
                        retentionSubmittedBy: actorUser?.userId || null,
                        retentionSubmissionTxId: txId
                    }
                },
                { session, new: true }
            );

            if (!claimedTeam) {
                throw new RetentionError(
                    'Final retention decision has already been submitted and locked for your franchise.',
                    409,
                    'RETENTION_ALREADY_SUBMITTED'
                );
            }

            const rtmBreakdown = {
                maxRetentions,
                actualRetentions: orderedDocs.length,
                unusedSlots,
                baseRtm: baseRtmCards,
                bonusRtm: bonusRtmCards,
                usedRtm: usedRtmCards,
                availableRtm: expectedAvailableRtm
            };

            await recordTournamentAudit(SeasonModel, ctx.seasonId, {
                adminId: actorUser?.userId || actorUser?._id || normalizedCode,
                operation: 'FINAL_RETENTION_SUBMITTED',
                reason: `Franchise ${team.code} submitted final retention (${orderedDocs.length} player(s), ₹${totalRetentionCost} Cr)`,
                affectedCollection: 'SeasonTeam',
                affectedIds: [String(team._id)],
                after: {
                    teamCode: team.code,
                    txId,
                    retainedPlayerIds: orderedIds,
                    retentionCost: totalRetentionCost,
                    remainingPurse,
                    expectedRtmCards: expectedAvailableRtm
                }
            }, session);

            result = {
                idempotentReplay: false,
                seasonId: String(ctx.seasonId),
                teamCode: claimedTeam.code,
                retainedCount: orderedDocs.length,
                retentionCost: totalRetentionCost,
                remainingPurse,
                retainedPlayers: claimedTeam.retainedPlayers,
                expectedRtmCards: expectedAvailableRtm,
                rtmBreakdown,
                retentionSubmitted: true,
                retentionSubmittedAt: claimedTeam.retentionSubmittedAt,
                configVersion: computeRetentionConfigVersion(freshSeason)
            };
        });
    } catch (err) {
        if (isTransactionUnsupportedError(err)) {
            throw new RetentionError('MongoDB replica set transactions are required for final retention submission.', 503);
        }
        throw err;
    } finally {
        await session.endSession();
    }

    if (!isIdempotentReplay && result) {
        const io = deps.io !== undefined ? deps.io : getIO();
        if (io) {
            const socketPayload = {
                seasonId: String(ctx.seasonId),
                tournamentId: String(ctx.seasonId),
                teamCode: result.teamCode,
                retainedCount: result.retainedCount,
                retentionCost: result.retentionCost,
                remainingPurse: result.remainingPurse,
                retainedPlayers: result.retainedPlayers,
                expectedRtmCards: result.expectedRtmCards,
                retentionSubmitted: true,
                retentionSubmittedAt: result.retentionSubmittedAt
            };
            io.to(ctx.roomName).emit('retention:submitted', socketPayload);
            io.to(ctx.roomName).emit('retention:updated', socketPayload);
        }
    }

    return result;
}

/**
 * Admin: Idempotently locks retention and converts unused retention slots into RTM cards
 * for every SeasonTeam inside the same MongoDB transaction.
 */
export async function lockRetentionAndAllocateRtm(seasonId, adminUser, deps = {}) {
    if (adminUser?.role !== 'admin') {
        throw new RetentionError('Only admins can lock retention.', 403);
    }

    const mongooseLib = deps.mongoose || mongoose;
    const SeasonModel = deps.Season || deps.Tournament || Season;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const ctx = await getSeasonContext(seasonId, deps);
    assertSeasonTwoPlusContext(ctx);

    // Idempotent fast-path if already locked
    if (ctx.seasonDoc.retentionLocked) {
        return {
            alreadyLocked: true,
            seasonId: ctx.seasonId,
            tournamentId: ctx.seasonId,
            retentionLocked: true,
            retentionConversionAppliedAt: ctx.seasonDoc.retentionConversionAppliedAt,
            rtmLockSummaries: ctx.seasonDoc.rtmLockSummaries || []
        };
    }

    assertTournamentWritable(ctx.seasonDoc, TOURNAMENT_OPERATIONS.RETENTION_CONFIG, {
        userRole: adminUser.role,
        adminId: adminUser.userId
    });

    const lockKey = String(ctx.seasonId);
    if (activeLockOperations.has(lockKey)) {
        throw new RetentionError('Retention locking is already in progress for this season.', 409);
    }
    activeLockOperations.add(lockKey);

    const txId = crypto.randomUUID();
    const session = await mongooseLib.startSession();
    let summaries = [];
    let lockedAt = null;

    try {
        await session.withTransaction(async () => {
            const lockedSeason = await SeasonModel.findOneAndUpdate(
                { _id: ctx.seasonId, retentionLocked: false },
                { $set: { retentionLocked: true, retentionConversionAppliedAt: new Date() } },
                { session, new: true }
            );

            if (!lockedSeason) {
                const current = await SeasonModel.findById(ctx.seasonId).session(session);
                summaries = current?.rtmLockSummaries || [];
                lockedAt = current?.retentionConversionAppliedAt || new Date();
                return;
            }

            lockedAt = lockedSeason.retentionConversionAppliedAt;
            const config = lockedSeason.retentionConfig;
            const teams = await SeasonTeamModel.find({ seasonId: ctx.seasonId }).session(session);

            summaries = [];
            for (const team of teams) {
                const actualRetentions = (team.retainedPlayers || []).length;
                if (actualRetentions > Number(config?.maxRetentions || 0)) {
                    throw new RetentionError(
                        `Team ${team.code} exceeds maxRetentions (${actualRetentions} > ${config.maxRetentions}).`,
                        400
                    );
                }
                if (team.remainingPurse < 0) {
                    throw new RetentionError(`Team ${team.code} has negative remaining purse.`, 400);
                }

                const calc = computeAvailableRtmCards(team, config);
                team.baseRtmCards = calc.baseRtm;
                team.unusedRetentionRtmBonus = calc.unusedSlots;
                team.remainingRtmCards = calc.availableRtm;
                await team.save({ session });

                summaries.push({
                    teamCode: team.code,
                    maxRetentions: calc.maxRetentions,
                    actualRetentions: calc.actualRetentions,
                    unusedRetentionSlots: calc.unusedSlots,
                    baseRtmCards: calc.baseRtm,
                    adminBonusRtmCards: calc.bonusRtm,
                    totalAllocatedRtmCards: calc.availableRtm,
                    lockingAdminId: adminUser.userId,
                    txId,
                    timestamp: lockedAt
                });
            }

            lockedSeason.rtmLockSummaries = summaries;
            await lockedSeason.save({ session });

            await recordTournamentAudit(SeasonModel, ctx.seasonId, {
                adminId: adminUser.userId,
                operation: 'LOCK_RETENTION_AND_CONVERT_RTM',
                reason: 'Admin locked retention and allocated unused-slot RTM cards',
                affectedCollection: 'SeasonTeam',
                affectedIds: teams.map(t => String(t._id)),
                after: { txId, summaries }
            }, session);
        });
    } catch (err) {
        if (isTransactionUnsupportedError(err)) {
            throw new RetentionError('MongoDB replica set transactions are required for retention locking.', 503);
        }
        throw err;
    } finally {
        await session.endSession();
        activeLockOperations.delete(lockKey);
    }

    const io = deps.io !== undefined ? deps.io : getIO();
    if (io) {
        io.to(ctx.roomName).emit('retention:locked', {
            seasonId: String(ctx.seasonId),
            tournamentId: String(ctx.seasonId),
            retentionLocked: true,
            summaries
        });
        io.to(ctx.roomName).emit('rtm:cards_updated', {
            seasonId: String(ctx.seasonId),
            tournamentId: String(ctx.seasonId),
            summaries
        });
    }

    return {
        alreadyLocked: false,
        seasonId: ctx.seasonId,
        tournamentId: ctx.seasonId,
        retentionLocked: true,
        retentionConversionAppliedAt: lockedAt,
        rtmLockSummaries: summaries
    };
}

/**
 * Admin: Award additional bonus RTM cards to a specific team (audited + idempotent via txId).
 */
export async function awardBonusRtmCards(seasonId, teamCode, amount, reason, adminUser, txId = null, deps = {}) {
    if (adminUser?.role !== 'admin') {
        throw new RetentionError('Only admins can award bonus RTM cards.', 403);
    }
    if (!Number.isInteger(amount) || amount < 0) {
        throw new RetentionError('Bonus RTM card amount must be a non-negative integer.', 400);
    }
    if (!reason || typeof reason !== 'string' || !reason.trim()) {
        throw new RetentionError('A non-empty reason is required when awarding bonus RTM cards.', 400);
    }

    const mongooseLib = deps.mongoose || mongoose;
    const SeasonModel = deps.Season || deps.Tournament || Season;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const ctx = await getSeasonContext(seasonId, deps);
    assertSeasonTwoPlusContext(ctx);

    const status = ctx.seasonDoc.status;
    if (!['OPEN', 'ACTIVE', 'RUNNING'].includes(status)) {
        throw new TournamentPolicyError(
            `Cannot award bonus RTM cards when season status is "${status}".`,
            409
        );
    }

    const normalizedCode = String(teamCode || '').toUpperCase();
    const effectiveTxId = txId ? String(txId) : crypto.randomUUID();
    const session = await mongooseLib.startSession();
    let result = null;

    try {
        await session.withTransaction(async () => {
            const team = await SeasonTeamModel.findOne({
                seasonId: ctx.seasonId,
                code: normalizedCode
            }).session(session);
            if (!team) throw new RetentionError(`Team ${normalizedCode} not found.`, 404);
            if (team.retentionSubmitted) {
                throw new RetentionError(
                    'Final retention decision has already been submitted and locked for your franchise.',
                    409,
                    'RETENTION_ALREADY_SUBMITTED'
                );
            }

            if ((team.awardedBonusTxIds || []).includes(effectiveTxId)) {
                result = {
                    alreadyApplied: true,
                    teamCode: team.code,
                    adminBonusRtmCards: team.adminBonusRtmCards,
                    remainingRtmCards: team.remainingRtmCards,
                    txId: effectiveTxId
                };
                return;
            }

            const beforeBonus = Number(team.adminBonusRtmCards || 0);
            const beforeRemaining = Number(team.remainingRtmCards || 0);

            team.adminBonusRtmCards = beforeBonus + amount;
            team.awardedBonusTxIds = [...(team.awardedBonusTxIds || []), effectiveTxId];

            const calc = computeAvailableRtmCards(team, ctx.seasonDoc.retentionConfig);
            team.remainingRtmCards = calc.availableRtm;
            await team.save({ session });

            await recordTournamentAudit(SeasonModel, ctx.seasonId, {
                adminId: adminUser.userId,
                operation: 'AWARD_BONUS_RTM_CARDS',
                reason: reason.trim(),
                affectedCollection: 'SeasonTeam',
                affectedIds: [String(team._id)],
                before: { teamCode: team.code, adminBonusRtmCards: beforeBonus, remainingRtmCards: beforeRemaining },
                after: { teamCode: team.code, adminBonusRtmCards: team.adminBonusRtmCards, remainingRtmCards: team.remainingRtmCards, txId: effectiveTxId }
            }, session);

            result = {
                alreadyApplied: false,
                teamCode: team.code,
                amount,
                adminBonusRtmCards: team.adminBonusRtmCards,
                remainingRtmCards: team.remainingRtmCards,
                txId: effectiveTxId
            };
        });
    } catch (err) {
        if (isTransactionUnsupportedError(err)) {
            throw new RetentionError('MongoDB replica set transactions are required for awarding bonus RTM cards.', 503);
        }
        throw err;
    } finally {
        await session.endSession();
    }

    const io = deps.io !== undefined ? deps.io : getIO();
    if (io && !result.alreadyApplied) {
        io.to(ctx.roomName).emit('rtm:cards_updated', {
            seasonId: String(ctx.seasonId),
            tournamentId: String(ctx.seasonId),
            teamCode: result.teamCode,
            remainingRtmCards: result.remainingRtmCards
        });
    }

    return result;
}
