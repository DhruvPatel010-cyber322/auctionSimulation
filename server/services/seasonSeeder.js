import mongoose from 'mongoose';
import Tournament from '../models/Tournament.js';
import Season from '../models/Season.js';
import TournamentUser from '../models/TournamentUser.js';
import Player from '../models/Player.js';
import SeasonTeam from '../models/SeasonTeam.js';
import SeasonPlayer from '../models/SeasonPlayer.js';
import SeasonAuctionState from '../models/SeasonAuctionState.js';
import SeasonTrade from '../models/SeasonTrade.js';
import SeasonUserInteraction from '../models/SeasonUserInteraction.js';
import { TEAMS } from '../data/teams.js';
import { assertTournamentWritable, TOURNAMENT_OPERATIONS } from '../utils/tournamentPolicy.js';

export class SeasonSeederError extends Error {
    constructor(message, statusCode = 400) {
        super(message);
        this.name = 'SeasonSeederError';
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

/**
 * Validates explicit retention/RTM configuration for Season 2+ editions.
 * Never supplies hardcoded defaults.
 */
export function validateRetentionConfig(retentionConfig) {
    if (!retentionConfig || typeof retentionConfig !== 'object') {
        throw new SeasonSeederError(
            'retentionConfig is required for Season 2+ editions (no hardcoded defaults).',
            400
        );
    }

    const { maxRetentions, baseRtmCards, pricingMode, predefinedSlotPrices } = retentionConfig;

    if (!Number.isInteger(maxRetentions) || maxRetentions < 0) {
        throw new SeasonSeederError('retentionConfig.maxRetentions must be a non-negative integer.', 400);
    }

    if (!Number.isInteger(baseRtmCards) || baseRtmCards < 0) {
        throw new SeasonSeederError('retentionConfig.baseRtmCards must be a non-negative integer.', 400);
    }

    if (pricingMode !== 'PREDEFINED_SLOTS' && pricingMode !== 'PREVIOUS_PRICE') {
        throw new SeasonSeederError(
            'retentionConfig.pricingMode must be either "PREDEFINED_SLOTS" or "PREVIOUS_PRICE".',
            400
        );
    }

    let normalizedPrices = [];
    if (pricingMode === 'PREDEFINED_SLOTS' && maxRetentions > 0) {
        if (!Array.isArray(predefinedSlotPrices) || predefinedSlotPrices.length < maxRetentions) {
            throw new SeasonSeederError(
                `retentionConfig.predefinedSlotPrices must provide at least ${maxRetentions} slot prices.`,
                400
            );
        }
        normalizedPrices = predefinedSlotPrices.slice(0, maxRetentions).map((price, idx) => {
            const num = Number(price);
            if (!Number.isFinite(num) || num <= 0) {
                throw new SeasonSeederError(`Invalid predefinedSlotPrices[${idx}]: must be > 0.`, 400);
            }
            return num;
        });
    }

    return {
        maxRetentions,
        baseRtmCards,
        pricingMode,
        predefinedSlotPrices: normalizedPrices
    };
}

/**
 * Creates a standalone Parent Tournament (competition/league) without creating any child seasons.
 */
export async function createParentTournament(payload, adminUserId, deps = {}) {
    const TournamentModel = deps.Tournament || Tournament;
    const { name, slug, description, logo, config, allowedUserIds } = payload || {};

    if (!name || !String(name).trim()) {
        throw new SeasonSeederError('Parent tournament name is required.', 400);
    }

    const trimmedName = String(name).trim();
    const doc = await TournamentModel.create({
        name: trimmedName,
        ...(slug ? { slug: String(slug).trim().toLowerCase() } : {}),
        description: description ? String(description).trim() : '',
        logo: logo || null,
        config: config || {},
        status: 'ACTIVE',
        isActive: true,
        isParentTournament: true,
        createdBy: adminUserId || null,
        allowedUserIds: Array.isArray(allowedUserIds) ? allowedUserIds : [],
        auditLog: [{
            adminId: adminUserId || null,
            operation: 'CREATE_PARENT_TOURNAMENT',
            reason: `Created parent tournament "${trimmedName}"`,
            timestamp: new Date()
        }]
    });

    return doc;
}

/**
 * Creates a Child Season inside a specific Parent Tournament and atomically seeds
 * isolated SeasonTeam, SeasonPlayer, and SeasonAuctionState inside a MongoDB transaction.
 *
 * Works for ANY seasonNumber >= 1 inside a parent tournament:
 * - Season 1 of a new parent tournament (e.g. World Cup Fantasy Season 1) gets full isolated
 *   collections (usesLegacyCollections = false), never touching IPL Season 1 singleton collections.
 * - Season 2+ resolves previousSeasonId STRICTLY within the SAME parent tournamentId and
 *   requires valid retentionConfig.
 */
export async function createSeasonUnderTournament(parentTournamentId, payload, adminUserId, deps = {}) {
    const mongooseLib = deps.mongoose || mongoose;
    const TournamentModel = deps.Tournament || Tournament;
    const SeasonModel = deps.Season || Season;
    const MasterPlayerModel = deps.Player || Player;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;
    const SeasonAuctionStateModel = deps.SeasonAuctionState || SeasonAuctionState;
    const staticTeams = deps.TEAMS || TEAMS;

    if (!parentTournamentId || !mongoose.Types.ObjectId.isValid(String(parentTournamentId))) {
        throw new SeasonSeederError('Valid parent tournamentId is required.', 400);
    }

    const parentTournament = await TournamentModel.findById(parentTournamentId);
    if (!parentTournament) {
        throw new SeasonSeederError('Parent tournament not found.', 404);
    }

    const {
        seasonNumber,
        season,
        seasonName,
        seasonYear,
        description,
        accessCode,
        selectionMode,
        previousSeasonId,
        previousTournamentId,
        retentionConfig,
        auctionConfig,
        schedules,
        allowedUserIds
    } = payload || {};

    const resolvedSeasonNum = Number(seasonNumber ?? season);
    if (!Number.isInteger(resolvedSeasonNum) || resolvedSeasonNum < 1) {
        throw new SeasonSeederError('seasonNumber must be an integer >= 1.', 400);
    }

    const resolvedAccessCode = accessCode
        ? String(accessCode).trim()
        : Math.random().toString(36).substring(2, 8).toUpperCase();

    const duplicateNumber = await SeasonModel.findOne({
        tournamentId: parentTournament._id,
        seasonNumber: resolvedSeasonNum
    }).select('_id');
    if (duplicateNumber) {
        throw new SeasonSeederError(
            `Season ${resolvedSeasonNum} already exists inside "${parentTournament.name}".`,
            409
        );
    }

    const trimmedSeasonName = seasonName ? String(seasonName).trim() : null;
    if (trimmedSeasonName) {
        const duplicateName = await SeasonModel.findOne({
            tournamentId: parentTournament._id,
            seasonName: trimmedSeasonName
        }).select('_id');
        if (duplicateName) {
            throw new SeasonSeederError(
                `Season name "${trimmedSeasonName}" already exists inside "${parentTournament.name}".`,
                409
            );
        }
    }

    let validatedRetention = {
        maxRetentions: 0,
        baseRtmCards: 0,
        pricingMode: null,
        predefinedSlotPrices: []
    };
    if (resolvedSeasonNum >= 2) {
        validatedRetention = validateRetentionConfig(retentionConfig);
    } else if (retentionConfig && retentionConfig.pricingMode) {
        validatedRetention = validateRetentionConfig(retentionConfig);
    }

    // Resolve previousSeasonId STRICTLY within the SAME parent tournament
    const explicitPrevId = previousSeasonId || previousTournamentId || null;
    const siblingPriorSeasons = await SeasonModel.find({
        tournamentId: parentTournament._id,
        seasonNumber: { $lt: resolvedSeasonNum }
    }).select('_id seasonNumber seasonName nextSeasonId usesLegacyCollections isDefaultLegacy');

    let resolvedPrevSeason = null;
    if (explicitPrevId) {
        resolvedPrevSeason = await SeasonModel.findById(explicitPrevId);
        if (!resolvedPrevSeason) {
            throw new SeasonSeederError('Specified previousSeasonId not found.', 404);
        }
        if (String(resolvedPrevSeason.tournamentId) !== String(parentTournament._id)) {
            throw new SeasonSeederError(
                'previousSeasonId must belong to the same parent tournament (cross-tournament linking is prohibited).',
                400
            );
        }
        if (Number(resolvedPrevSeason.seasonNumber) >= resolvedSeasonNum) {
            throw new SeasonSeederError('previousSeasonId must have a lower seasonNumber.', 400);
        }
        if (resolvedPrevSeason.nextSeasonId) {
            const existingNext = await SeasonModel.findById(resolvedPrevSeason.nextSeasonId).select('_id seasonName seasonNumber');
            if (existingNext) {
                throw new SeasonSeederError(
                    `Previous Season ${resolvedPrevSeason.seasonNumber} already links forward to Season ${existingNext.seasonNumber}.`,
                    409
                );
            }
        }
    } else if (resolvedSeasonNum >= 2 && siblingPriorSeasons.length > 1) {
        throw new SeasonSeederError(
            'Multiple earlier seasons exist under this tournament; explicit previousSeasonId is required.',
            400
        );
    } else if (resolvedSeasonNum >= 2 && siblingPriorSeasons.length === 1) {
        resolvedPrevSeason = siblingPriorSeasons[0];
    }

    // Build former team/price lookup from prior season inside the SAME parent tournament (read-only)
    const formerInfoByMasterId = new Map();
    if (resolvedPrevSeason) {
        if (resolvedPrevSeason.usesLegacyCollections || resolvedPrevSeason.isDefaultLegacy) {
            const s1Players = await MasterPlayerModel.find({})
                .select('_id soldToTeam soldPrice')
                .lean();
            for (const p of s1Players) {
                if (p.soldToTeam) {
                    formerInfoByMasterId.set(String(p._id), {
                        formerTeamCode: p.soldToTeam,
                        formerSoldPrice: p.soldPrice ?? null
                    });
                }
            }
        } else {
            const prevPlayers = await SeasonPlayerModel.find({ seasonId: resolvedPrevSeason._id })
                .select('masterPlayerId soldToTeam soldPrice')
                .lean();
            for (const p of prevPlayers) {
                if (p.soldToTeam) {
                    formerInfoByMasterId.set(String(p.masterPlayerId), {
                        formerTeamCode: p.soldToTeam,
                        formerSoldPrice: p.soldPrice ?? null
                    });
                }
            }
        }
    }

    const masterPlayers = await MasterPlayerModel.find({}).select('_id').lean();
    if (masterPlayers.length === 0) {
        throw new SeasonSeederError('Master Player catalogue is empty; cannot seed Season players.', 400);
    }

    const defaultPurse = Number(auctionConfig?.defaultPurse ?? parentTournament.config?.defaultPurse ?? 120);
    const bidDuration = Number(auctionConfig?.bidDuration ?? 30);

    const session = await mongooseLib.startSession();
    let createdSeason = null;

    try {
        await session.withTransaction(async () => {
            const [seasonDoc] = await SeasonModel.create([{
                tournamentId: parentTournament._id,
                seasonNumber: resolvedSeasonNum,
                seasonName: trimmedSeasonName || `Season ${resolvedSeasonNum}`,
                seasonYear: seasonYear ? Number(seasonYear) : new Date().getFullYear(),
                description: description ? String(description).trim() : '',
                schedules: schedules || {},
                accessCode: resolvedAccessCode,
                selectionMode: selectionMode || parentTournament.config?.defaultSelectionMode || 'USER_CHOICE',
                createdBy: adminUserId || null,
                status: 'OPEN',
                seasonPhase: 'NOT_STARTED',
                isDefaultLegacy: false,
                usesLegacyCollections: false,
                previousSeasonId: resolvedPrevSeason ? resolvedPrevSeason._id : null,
                retentionLocked: resolvedSeasonNum === 1,
                retentionConfig: validatedRetention,
                auctionConfig: {
                    bidDuration,
                    defaultPurse,
                    maxSquadSize: Number(auctionConfig?.maxSquadSize ?? parentTournament.config?.maxSquadSize ?? 25),
                    maxOverseas: Number(auctionConfig?.maxOverseas ?? parentTournament.config?.maxOverseas ?? 8)
                },
                allowedUserIds: Array.isArray(allowedUserIds) ? allowedUserIds : []
            }], { session });

            if (resolvedPrevSeason) {
                await SeasonModel.findByIdAndUpdate(
                    resolvedPrevSeason._id,
                    { $set: { nextSeasonId: seasonDoc._id } },
                    { session }
                );
            }

            createdSeason = seasonDoc;
            const sId = seasonDoc._id;
            const pId = parentTournament._id;

            // Seed isolated SeasonTeam documents keyed by seasonId
            const teamDocs = staticTeams.map(t => {
                const resolvedCode = String(t.code || t.id || '').trim().toUpperCase();
                const resolvedPurse = t.purse ?? (typeof t.budget === 'number' ? t.budget / 10000000 : defaultPurse);
                return {
                    seasonId: sId,
                    tournamentId: pId,
                    season: resolvedSeasonNum,
                    code: resolvedCode,
                    name: t.name,
                    logo: t.logo || null,
                    totalPurse: resolvedPurse,
                    remainingPurse: resolvedPurse,
                    baseRtmCards: validatedRetention.baseRtmCards,
                    unusedRetentionRtmBonus: 0,
                    adminBonusRtmCards: 0,
                    usedRtmCards: 0,
                    remainingRtmCards: validatedRetention.baseRtmCards
                };
            });
            await SeasonTeamModel.insertMany(teamDocs, { session, ordered: true });

            // Seed isolated SeasonPlayer documents keyed by seasonId
            const playerDocs = masterPlayers.map(mp => {
                const former = formerInfoByMasterId.get(String(mp._id));
                return {
                    seasonId: sId,
                    tournamentId: pId,
                    season: resolvedSeasonNum,
                    masterPlayerId: mp._id,
                    status: 'AVAILABLE',
                    formerTeamCode: former ? former.formerTeamCode : null,
                    formerSoldPrice: former ? former.formerSoldPrice : null,
                    rtmEligible: Boolean(former?.formerTeamCode)
                };
            });
            await SeasonPlayerModel.insertMany(playerDocs, { session, ordered: true });

            // Seed SeasonAuctionState singleton keyed by seasonId
            await SeasonAuctionStateModel.create([{
                seasonId: sId,
                tournamentId: pId,
                season: resolvedSeasonNum,
                status: 'WAITING',
                currentBid: 0,
                bidDuration,
                isTradingOpen: false
            }], { session });
        });
    } catch (err) {
        if (isTransactionUnsupportedError(err)) {
            throw new SeasonSeederError(
                'MongoDB replica set or Atlas deployment with multi-document transactions is required to create Seasons.',
                503
            );
        }
        throw err;
    } finally {
        await session.endSession();
    }

    return createdSeason;
}

/**
 * Legacy-compatible helper: if a caller invokes `createSeasonTwoPlusTournament(payload, adminUserId, deps)`
 * with a `parentTournamentId` (or creates a Parent Tournament automatically if only flat payload is given).
 */
export async function createSeasonTwoPlusTournament(payload, adminUserId, deps = {}) {
    let parentTournamentId = payload?.parentTournamentId || null;
    if (!parentTournamentId) {
        const parent = await createParentTournament(
            {
                name: payload?.name || 'Fantasy League',
                description: payload?.description || '',
                config: { defaultSelectionMode: payload?.selectionMode || 'USER_CHOICE' }
            },
            adminUserId,
            deps
        );
        parentTournamentId = parent._id;
    }
    return createSeasonUnderTournament(parentTournamentId, payload, adminUserId, deps);
}

/**
 * Safely deletes a single Child Season and ONLY its scoped records inside a transaction.
 * Never deletes sibling seasons, Parent Tournament, or legacy Season 1 data.
 */
export async function deleteSeasonSafely(seasonId, adminUser, deps = {}) {
    const mongooseLib = deps.mongoose || mongoose;
    const SeasonModel = deps.Season || Season;
    const TournamentUserModel = deps.TournamentUser || TournamentUser;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;
    const SeasonAuctionStateModel = deps.SeasonAuctionState || SeasonAuctionState;
    const SeasonTradeModel = deps.SeasonTrade || SeasonTrade;
    const SeasonUserInteractionModel = deps.SeasonUserInteraction || SeasonUserInteraction;

    const seasonDoc = await SeasonModel.findById(seasonId);
    assertTournamentWritable(seasonDoc, TOURNAMENT_OPERATIONS.DELETE_TOURNAMENT, {
        userRole: adminUser?.role,
        adminId: adminUser?.userId
    });

    const session = await mongooseLib.startSession();
    try {
        await session.withTransaction(async () => {
            await SeasonTeamModel.deleteMany({ seasonId }, { session });
            await SeasonPlayerModel.deleteMany({ seasonId }, { session });
            await SeasonAuctionStateModel.deleteMany({ seasonId }, { session });
            await SeasonTradeModel.deleteMany({ seasonId }, { session });
            await SeasonUserInteractionModel.deleteMany({ seasonId }, { session });
            await TournamentUserModel.deleteMany({ seasonId }, { session });
            await SeasonModel.updateMany({ nextSeasonId: seasonId }, { $set: { nextSeasonId: null } }, { session });
            await SeasonModel.updateMany({ previousSeasonId: seasonId }, { $set: { previousSeasonId: null } }, { session });
            await SeasonModel.findByIdAndDelete(seasonId, { session });
        });
    } catch (err) {
        if (isTransactionUnsupportedError(err)) {
            throw new SeasonSeederError(
                'MongoDB multi-document transactions are required for safe season deletion.',
                503
            );
        }
        throw err;
    } finally {
        await session.endSession();
    }

    return {
        deletedSeasonId: seasonDoc._id,
        parentTournamentId: seasonDoc.tournamentId,
        seasonNumber: seasonDoc.seasonNumber
    };
}

export const deleteSeasonTournamentSafely = deleteSeasonSafely;
