import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Tournament from '../models/Tournament.js';
import SeasonTeam from '../models/SeasonTeam.js';
import SeasonPlayer from '../models/SeasonPlayer.js';
import { getIO } from '../socketHandler.js';
import { getSeasonContext, hydrateSeasonPlayer } from '../utils/seasonContext.js';
import {
    assertTournamentWritable,
    recordTournamentAudit,
    TOURNAMENT_OPERATIONS,
    TournamentPolicyError
} from '../utils/tournamentPolicy.js';
import { validateRetentionConfig } from './seasonSeeder.js';

export class RetentionError extends Error {
    constructor(message, statusCode = 400) {
        super(message);
        this.name = 'RetentionError';
        this.statusCode = statusCode;
    }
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
    if (ctx.isSeasonOne) {
        throw new RetentionError('Retention & RTM are only supported on Season 2+ tournaments.', 400);
    }
}

/**
 * Admin: Get tournament retention configuration.
 */
export async function getRetentionConfig(tournamentId, deps = {}) {
    const ctx = await getSeasonContext(tournamentId, deps);
    assertSeasonTwoPlusContext(ctx);
    return {
        tournamentId: ctx.tournament._id,
        season: ctx.season,
        status: ctx.tournament.status,
        retentionLocked: Boolean(ctx.tournament.retentionLocked),
        retentionConversionAppliedAt: ctx.tournament.retentionConversionAppliedAt || null,
        retentionConfig: ctx.tournament.retentionConfig,
        rtmLockSummaries: ctx.tournament.rtmLockSummaries || []
    };
}

/**
 * Admin: Update retention configuration before locking or retention selection starts.
 */
export async function updateRetentionConfig(tournamentId, newConfig, adminUser, options = {}, deps = {}) {
    if (adminUser?.role !== 'admin') {
        throw new RetentionError('Only admins can update retention configuration.', 403);
    }

    const TournamentModel = deps.Tournament || Tournament;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const ctx = await getSeasonContext(tournamentId, deps);
    assertSeasonTwoPlusContext(ctx);

    assertTournamentWritable(ctx.tournament, TOURNAMENT_OPERATIONS.RETENTION_CONFIG, {
        userRole: adminUser.role,
        adminId: adminUser.userId
    });

    const teamsWithRetentions = await SeasonTeamModel.countDocuments({
        tournamentId: ctx.tournament._id,
        'retainedPlayers.0': { $exists: true }
    });
    if (teamsWithRetentions > 0) {
        throw new RetentionError(
            'Cannot modify retention configuration after retention selection has already started.',
            409
        );
    }

    const validated = validateRetentionConfig(newConfig);
    const beforeConfig = ctx.tournament.retentionConfig
        ? (typeof ctx.tournament.retentionConfig.toObject === 'function'
            ? ctx.tournament.retentionConfig.toObject()
            : { ...ctx.tournament.retentionConfig })
        : null;

    ctx.tournament.retentionConfig = validated;
    await ctx.tournament.save();

    await recordTournamentAudit(TournamentModel, ctx.tournament._id, {
        adminId: adminUser.userId,
        operation: 'UPDATE_RETENTION_CONFIG',
        reason: options.reason || 'Admin updated retention configuration',
        affectedCollection: 'Tournament',
        affectedIds: [String(ctx.tournament._id)],
        before: beforeConfig,
        after: validated
    });

    const SeasonTeamDocs = await SeasonTeamModel.find({ tournamentId: ctx.tournament._id });
    for (const team of SeasonTeamDocs) {
        team.baseRtmCards = validated.baseRtmCards;
        const rtmCalc = computeAvailableRtmCards(team, validated);
        team.remainingRtmCards = rtmCalc.availableRtm;
        await team.save();
    }

    return {
        tournamentId: ctx.tournament._id,
        retentionConfig: validated
    };
}

/**
 * Team: View eligible former players, selected retained players, pricing & RTM summary.
 */
export async function getTeamRetentionState(tournamentId, teamCode, deps = {}) {
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;
    const ctx = await getSeasonContext(tournamentId, deps);
    assertSeasonTwoPlusContext(ctx);

    const normalizedCode = String(teamCode || '').toUpperCase();
    const team = await SeasonTeamModel.findOne({ tournamentId: ctx.tournament._id, code: normalizedCode });
    if (!team) {
        throw new RetentionError(`Team ${normalizedCode} not found in this tournament.`, 404);
    }

    const eligibleRaw = await SeasonPlayerModel.find({
        tournamentId: ctx.tournament._id,
        formerTeamCode: normalizedCode
    }).populate('masterPlayerId');

    const retainedRaw = await SeasonPlayerModel.find({
        tournamentId: ctx.tournament._id,
        _id: { $in: (team.retainedPlayers || []).map(r => r.player) }
    }).populate('masterPlayerId');

    const config = ctx.tournament.retentionConfig;
    const maxRetentions = Number(config?.maxRetentions || 0);
    const retainedCount = (team.retainedPlayers || []).length;
    const nextOrder = retainedCount + 1;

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

    return {
        tournamentId: ctx.tournament._id,
        teamCode: team.code,
        retentionLocked: Boolean(ctx.tournament.retentionLocked),
        retentionConfig: config,
        maxRetentions,
        remainingSlots: Math.max(0, maxRetentions - retainedCount),
        retentionCost: Number(team.retentionCost || 0),
        totalPurse: Number(team.totalPurse || 120),
        remainingPurse: Number(team.remainingPurse),
        expectedRtmCards: rtmSummary.availableRtm,
        rtmBreakdown: rtmSummary,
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
        return h.country && h.country !== 'India' && h.country !== 'IND';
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
export async function selectRetentionPlayer(tournamentId, teamCode, seasonPlayerId, actorUser, deps = {}) {
    const mongooseLib = deps.mongoose || mongoose;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;

    const ctx = await getSeasonContext(tournamentId, deps);
    assertSeasonTwoPlusContext(ctx);
    assertTournamentWritable(ctx.tournament, TOURNAMENT_OPERATIONS.RETENTION_SELECT, {
        userRole: actorUser?.role,
        adminId: actorUser?.userId
    });

    const normalizedCode = String(teamCode || '').toUpperCase();
    const config = ctx.tournament.retentionConfig;
    const maxRetentions = Number(config?.maxRetentions || 0);

    const session = await mongooseLib.startSession();
    let updatedState = null;

    try {
        await session.withTransaction(async () => {
            const team = await SeasonTeamModel.findOne({
                tournamentId: ctx.tournament._id,
                code: normalizedCode
            }).session(session);
            if (!team) throw new RetentionError(`Team ${normalizedCode} not found.`, 404);

            const player = await SeasonPlayerModel.findOne({
                _id: seasonPlayerId,
                tournamentId: ctx.tournament._id
            }).populate('masterPlayerId').session(session);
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
                    tournamentId: ctx.tournament._id,
                    _id: { $in: existingIds }
                }).populate('masterPlayerId').session(session)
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
            tournamentId: String(ctx.tournament._id),
            ...updatedState
        });
    }

    return updatedState;
}

/**
 * Team: Remove a retained player before locking and recalculate order + purse atomically.
 */
export async function removeRetentionPlayer(tournamentId, teamCode, seasonPlayerId, actorUser, deps = {}) {
    const mongooseLib = deps.mongoose || mongoose;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;

    const ctx = await getSeasonContext(tournamentId, deps);
    assertSeasonTwoPlusContext(ctx);
    assertTournamentWritable(ctx.tournament, TOURNAMENT_OPERATIONS.RETENTION_SELECT, {
        userRole: actorUser?.role,
        adminId: actorUser?.userId
    });

    const normalizedCode = String(teamCode || '').toUpperCase();
    const config = ctx.tournament.retentionConfig;

    const session = await mongooseLib.startSession();
    let updatedState = null;

    try {
        await session.withTransaction(async () => {
            const team = await SeasonTeamModel.findOne({
                tournamentId: ctx.tournament._id,
                code: normalizedCode
            }).session(session);
            if (!team) throw new RetentionError(`Team ${normalizedCode} not found.`, 404);

            const isSelected = (team.retainedPlayers || []).some(r => String(r.player) === String(seasonPlayerId));
            if (!isSelected) {
                throw new RetentionError('Player is not in your retained list.', 404);
            }

            const playerToRemove = await SeasonPlayerModel.findOne({
                _id: seasonPlayerId,
                tournamentId: ctx.tournament._id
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
                    tournamentId: ctx.tournament._id,
                    _id: { $in: remainingIds }
                }).populate('masterPlayerId').session(session)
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
            tournamentId: String(ctx.tournament._id),
            ...updatedState
        });
    }

    return updatedState;
}

/**
 * Admin: Idempotently locks retention and converts unused retention slots into RTM cards
 * for every SeasonTeam inside the same MongoDB transaction.
 */
export async function lockRetentionAndAllocateRtm(tournamentId, adminUser, deps = {}) {
    if (adminUser?.role !== 'admin') {
        throw new RetentionError('Only admins can lock retention.', 403);
    }

    const mongooseLib = deps.mongoose || mongoose;
    const TournamentModel = deps.Tournament || Tournament;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const ctx = await getSeasonContext(tournamentId, deps);
    assertSeasonTwoPlusContext(ctx);

    // Idempotent fast-path if already locked
    if (ctx.tournament.retentionLocked) {
        return {
            alreadyLocked: true,
            tournamentId: ctx.tournament._id,
            retentionLocked: true,
            retentionConversionAppliedAt: ctx.tournament.retentionConversionAppliedAt,
            rtmLockSummaries: ctx.tournament.rtmLockSummaries || []
        };
    }

    assertTournamentWritable(ctx.tournament, TOURNAMENT_OPERATIONS.RETENTION_CONFIG, {
        userRole: adminUser.role,
        adminId: adminUser.userId
    });

    const lockKey = String(ctx.tournament._id);
    if (activeLockOperations.has(lockKey)) {
        throw new RetentionError('Retention locking is already in progress for this tournament.', 409);
    }
    activeLockOperations.add(lockKey);

    const txId = crypto.randomUUID();
    const session = await mongooseLib.startSession();
    let summaries = [];
    let lockedAt = null;

    try {
        await session.withTransaction(async () => {
            const lockedTournament = await TournamentModel.findOneAndUpdate(
                { _id: ctx.tournament._id, retentionLocked: false },
                { $set: { retentionLocked: true, retentionConversionAppliedAt: new Date() } },
                { session, new: true }
            );

            if (!lockedTournament) {
                // Concurrent caller already locked it
                const current = await TournamentModel.findById(ctx.tournament._id).session(session);
                summaries = current?.rtmLockSummaries || [];
                lockedAt = current?.retentionConversionAppliedAt || new Date();
                return;
            }

            lockedAt = lockedTournament.retentionConversionAppliedAt;
            const config = lockedTournament.retentionConfig;
            const teams = await SeasonTeamModel.find({ tournamentId: ctx.tournament._id }).session(session);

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

            lockedTournament.rtmLockSummaries = summaries;
            await lockedTournament.save({ session });

            await recordTournamentAudit(TournamentModel, ctx.tournament._id, {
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
            tournamentId: String(ctx.tournament._id),
            retentionLocked: true,
            summaries
        });
        io.to(ctx.roomName).emit('rtm:cards_updated', {
            tournamentId: String(ctx.tournament._id),
            summaries
        });
    }

    return {
        alreadyLocked: false,
        tournamentId: ctx.tournament._id,
        retentionLocked: true,
        retentionConversionAppliedAt: lockedAt,
        rtmLockSummaries: summaries
    };
}

/**
 * Admin: Award additional bonus RTM cards to a specific team (audited + idempotent via txId).
 */
export async function awardBonusRtmCards(tournamentId, teamCode, amount, reason, adminUser, txId = null, deps = {}) {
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
    const TournamentModel = deps.Tournament || Tournament;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const ctx = await getSeasonContext(tournamentId, deps);
    assertSeasonTwoPlusContext(ctx);

    const status = ctx.tournament.status;
    if (!['OPEN', 'ACTIVE', 'RUNNING'].includes(status)) {
        throw new TournamentPolicyError(
            `Cannot award bonus RTM cards when tournament status is "${status}".`,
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
                tournamentId: ctx.tournament._id,
                code: normalizedCode
            }).session(session);
            if (!team) throw new RetentionError(`Team ${normalizedCode} not found.`, 404);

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

            const calc = computeAvailableRtmCards(team, ctx.tournament.retentionConfig);
            team.remainingRtmCards = calc.availableRtm;
            await team.save({ session });

            await recordTournamentAudit(TournamentModel, ctx.tournament._id, {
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
            tournamentId: String(ctx.tournament._id),
            teamCode: result.teamCode,
            remainingRtmCards: result.remainingRtmCards
        });
    }

    return result;
}
