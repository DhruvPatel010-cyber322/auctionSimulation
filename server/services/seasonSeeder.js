import mongoose from 'mongoose';
import Tournament from '../models/Tournament.js';
import Season from '../models/Season.js';
import TournamentUser from '../models/TournamentUser.js';
import Player from '../models/Player.js';
import GlobalPlayer from '../models/GlobalPlayer.js';
import SeasonTeam from '../models/SeasonTeam.js';
import SeasonPlayer from '../models/SeasonPlayer.js';
import SeasonAuctionState from '../models/SeasonAuctionState.js';
import SeasonTrade from '../models/SeasonTrade.js';
import SeasonUserInteraction from '../models/SeasonUserInteraction.js';
import { TEAMS, resolveTeamLogo } from '../data/teams.js';
import { assertTournamentWritable, TOURNAMENT_OPERATIONS } from '../utils/tournamentPolicy.js';
import { AcquisitionError, validateAuctionConfigFields } from '../utils/acquisitionConfig.js';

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

    let validatedAuctionDefaults;
    try {
        validatedAuctionDefaults = validateAuctionConfigFields(config || {});
    } catch (err) {
        if (err instanceof AcquisitionError) {
            throw new SeasonSeederError(err.message, err.statusCode);
        }
        throw err;
    }

    const normalizedConfig = {
        ...(config || {}),
        leagueType: (config?.leagueType && String(config.leagueType).trim()) || 'IPL',
        defaultSelectionMode: config?.defaultSelectionMode || 'USER_CHOICE',
        ...validatedAuctionDefaults
    };

    const trimmedName = String(name).trim();
    const doc = await TournamentModel.create({
        name: trimmedName,
        ...(slug ? { slug: String(slug).trim().toLowerCase() } : {}),
        description: description ? String(description).trim() : '',
        logo: logo || null,
        config: normalizedConfig,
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
    const GlobalPlayerModel = deps.GlobalPlayer || GlobalPlayer;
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
        teamPurses,
        schedules,
        allowedUserIds,
        globalPlayerIds,
        playerIds,
        playerSelectionMode,
        allowInactivePlayers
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
    const formerInfoByIdentity = new Map();
    if (resolvedPrevSeason) {
        if (resolvedPrevSeason.usesLegacyCollections || resolvedPrevSeason.isDefaultLegacy) {
            const s1Players = await MasterPlayerModel.find({})
                .select('_id globalPlayerId status soldToTeam soldPrice')
                .lean();
            for (const p of s1Players) {
                if (['SOLD', 'RETAINED'].includes(p.status) && p.soldToTeam) {
                    const info = {
                        formerTeamCode: p.soldToTeam,
                        formerSoldPrice: p.soldPrice ?? null
                    };
                    formerInfoByIdentity.set(String(p._id), info);
                    if (p.globalPlayerId) {
                        formerInfoByIdentity.set(String(p.globalPlayerId), info);
                    }
                }
            }
        } else {
            const prevPlayers = await SeasonPlayerModel.find({ seasonId: resolvedPrevSeason._id })
                .select('globalPlayerId masterPlayerId status soldToTeam soldPrice')
                .lean();
            for (const p of prevPlayers) {
                if (['SOLD', 'RETAINED'].includes(p.status) && p.soldToTeam) {
                    const info = {
                        formerTeamCode: p.soldToTeam,
                        formerSoldPrice: p.soldPrice ?? null
                    };
                    if (p.globalPlayerId) formerInfoByIdentity.set(String(p.globalPlayerId), info);
                    if (p.masterPlayerId) formerInfoByIdentity.set(String(p.masterPlayerId), info);
                }
            }
        }
    }

    // Resolve Season Player pool strictly from GlobalPlayer Master when available,
    // supporting explicit selection (selected IDs or empty pool for manual curation),
    // while falling back cleanly to legacy Player catalog only if GlobalPlayer has not been migrated yet.
    const explicitSelectedIds = Array.isArray(globalPlayerIds)
        ? globalPlayerIds
        : (Array.isArray(playerIds) ? playerIds : null);

    let poolRecords = [];
    if (playerSelectionMode === 'EMPTY') {
        poolRecords = [];
    } else if (explicitSelectedIds !== null) {
        const cleanIds = Array.from(new Set(explicitSelectedIds.map((id) => String(id).trim()).filter(Boolean)));
        for (const id of cleanIds) {
            if (!mongoose.Types.ObjectId.isValid(id)) {
                throw new SeasonSeederError(`Invalid globalPlayerId in selection: ${id}`, 400);
            }
        }
        if (cleanIds.length > 0) {
            const selectedGlobals = await GlobalPlayerModel.find({ _id: { $in: cleanIds } })
                .select('_id legacyPlayerId status name')
                .lean();
            if (selectedGlobals.length !== cleanIds.length) {
                throw new SeasonSeederError('One or more selected globalPlayerIds were not found.', 404);
            }
            const inactive = selectedGlobals.filter((g) => g.status === 'INACTIVE');
            if (inactive.length > 0 && !allowInactivePlayers) {
                throw new SeasonSeederError(
                    `Cannot add INACTIVE global player(s) to new season: ${inactive.map((i) => i.name).join(', ')}.`,
                    400
                );
            }
            poolRecords = selectedGlobals.map((g) => ({
                globalPlayerId: g._id,
                masterPlayerId: g.legacyPlayerId || null
            }));
        }
    } else {
        const activeGlobals = await GlobalPlayerModel.find({ status: 'ACTIVE' })
            .select('_id legacyPlayerId')
            .lean();
        if (activeGlobals.length > 0) {
            poolRecords = activeGlobals.map((g) => ({
                globalPlayerId: g._id,
                masterPlayerId: g.legacyPlayerId || null
            }));
        } else {
            const masterPlayers = await MasterPlayerModel.find({}).select('_id globalPlayerId').lean();
            if (masterPlayers.length === 0) {
                throw new SeasonSeederError('Global Player Master and legacy Player catalogue are empty; cannot seed Season players.', 400);
            }
            poolRecords = masterPlayers.map((mp) => ({
                globalPlayerId: mp.globalPlayerId || null,
                masterPlayerId: mp._id
            }));
        }
    }

    let validatedAuction;
    try {
        validatedAuction = validateAuctionConfigFields(auctionConfig || {}, parentTournament.config || {});
    } catch (err) {
        if (err instanceof AcquisitionError) {
            throw new SeasonSeederError(err.message, err.statusCode);
        }
        throw err;
    }

    const defaultPurse = validatedAuction.defaultPurse;
    const bidDuration = validatedAuction.bidDuration;

    const normalizedTeamPurses = new Map();
    if (teamPurses && typeof teamPurses === 'object') {
        for (const [rawCode, rawVal] of Object.entries(teamPurses)) {
            const codeKey = String(rawCode || '').trim().toUpperCase();
            if (!codeKey || rawVal === null || rawVal === undefined || rawVal === '') continue;
            const numVal = Number(rawVal);
            if (!Number.isFinite(numVal) || numVal <= 0) {
                throw new SeasonSeederError(`Team purse override for ${codeKey} must be a positive number.`, 400);
            }
            normalizedTeamPurses.set(codeKey, numVal);
        }
    }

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
                    bidDuration: validatedAuction.bidDuration,
                    transitionDuration: validatedAuction.transitionDuration,
                    defaultPurse: validatedAuction.defaultPurse,
                    maxSquadSize: validatedAuction.maxSquadSize,
                    maxOverseas: validatedAuction.maxOverseas,
                    ...(validatedAuction.minSquadSize != null
                        ? { minSquadSize: validatedAuction.minSquadSize }
                        : {}),
                    ...(validatedAuction.maxPurseCeiling != null
                        ? { maxPurseCeiling: validatedAuction.maxPurseCeiling }
                        : {})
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

            // Seed isolated SeasonTeam documents keyed by seasonId.
            // Precedence:
            //   1. Intentional team-specific purse override (teamPurses[code], t.purse, t.purseOverride, or flagged t.isCustomBudget)
            //   2. Configured child season initial purse
            //   3. Applicable parent tournament default purse
            //   4. Existing fallback default (120 Cr)
            // Static default TEAMS[i].budget (1200000000) never overrides configured parent/season defaultPurse.
            const teamDocs = staticTeams.map(t => {
                const resolvedCode = String(t.code || t.id || '').trim().toUpperCase();
                const explicitOverride = normalizedTeamPurses.has(resolvedCode)
                    ? normalizedTeamPurses.get(resolvedCode)
                    : (t.purse ?? t.purseOverride ?? (t.isCustomBudget && typeof t.budget === 'number' ? t.budget / 10000000 : null));
                let resolvedPurse = defaultPurse;
                if (explicitOverride !== null && explicitOverride !== undefined) {
                    const parsedOverride = Number(explicitOverride);
                    if (!Number.isFinite(parsedOverride) || parsedOverride <= 0) {
                        throw new SeasonSeederError(`Team ${resolvedCode} purse override must be a positive number.`, 400);
                    }
                    resolvedPurse = parsedOverride;
                }
                return {
                    seasonId: sId,
                    tournamentId: pId,
                    season: resolvedSeasonNum,
                    code: resolvedCode,
                    name: t.name,
                    logo: resolveTeamLogo(resolvedCode, t.logo),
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
            if (poolRecords.length > 0) {
                const playerDocs = poolRecords.map(rec => {
                    const gpKey = rec.globalPlayerId ? String(rec.globalPlayerId) : null;
                    const mpKey = rec.masterPlayerId ? String(rec.masterPlayerId) : null;
                    const former = (gpKey && formerInfoByIdentity.get(gpKey)) || (mpKey && formerInfoByIdentity.get(mpKey)) || null;
                    return {
                        seasonId: sId,
                        tournamentId: pId,
                        season: resolvedSeasonNum,
                        globalPlayerId: rec.globalPlayerId || null,
                        masterPlayerId: rec.masterPlayerId || null,
                        auctionEligible: true,
                        status: 'AVAILABLE',
                        formerTeamCode: former ? former.formerTeamCode : null,
                        formerSoldPrice: former ? former.formerSoldPrice : null,
                        rtmEligible: Boolean(former?.formerTeamCode)
                    };
                });
                await SeasonPlayerModel.insertMany(playerDocs, { session, ordered: true });
            }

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
