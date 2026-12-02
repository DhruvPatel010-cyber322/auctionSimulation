import mongoose from 'mongoose';
import Tournament from '../models/Tournament.js';
import TournamentUser from '../models/TournamentUser.js';
import Player from '../models/Player.js';
import SeasonTeam from '../models/SeasonTeam.js';
import SeasonPlayer from '../models/SeasonPlayer.js';
import SeasonAuctionState from '../models/SeasonAuctionState.js';
import SeasonTrade from '../models/SeasonTrade.js';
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
 * Validates explicit retention/RTM configuration for Season 2+ tournaments.
 * Never supplies hardcoded defaults.
 */
export function validateRetentionConfig(retentionConfig) {
    if (!retentionConfig || typeof retentionConfig !== 'object') {
        throw new SeasonSeederError(
            'retentionConfig is required for Season 2+ tournaments (no hardcoded defaults).',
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
 * Creates a Season 2+ tournament and atomically seeds SeasonTeam, SeasonPlayer,
 * and SeasonAuctionState inside a MongoDB transaction.
 */
export async function createSeasonTwoPlusTournament(payload, adminUserId, deps = {}) {
    const mongooseLib = deps.mongoose || mongoose;
    const TournamentModel = deps.Tournament || Tournament;
    const MasterPlayerModel = deps.Player || Player;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;
    const SeasonAuctionStateModel = deps.SeasonAuctionState || SeasonAuctionState;
    const staticTeams = deps.TEAMS || TEAMS;

    const { name, accessCode, selectionMode, season, previousTournamentId, retentionConfig } = payload;
    const seasonNum = Number(season);

    if (!Number.isInteger(seasonNum) || seasonNum < 2) {
        throw new SeasonSeederError('createSeasonTwoPlusTournament requires season >= 2.', 400);
    }

    if (!name || !accessCode) {
        throw new SeasonSeederError('Tournament name and accessCode are required.', 400);
    }

    const validatedRetention = validateRetentionConfig(retentionConfig);

    // Resolve previousTournamentId requirement
    const priorTournaments = await TournamentModel.find({ season: { $lt: seasonNum } }).select('_id season name');
    let resolvedPrevTournament = null;

    if (previousTournamentId) {
        resolvedPrevTournament = await TournamentModel.findById(previousTournamentId);
        if (!resolvedPrevTournament) {
            throw new SeasonSeederError('Specified previousTournamentId not found.', 404);
        }
        if (Number(resolvedPrevTournament.season || 1) >= seasonNum) {
            throw new SeasonSeederError('previousTournamentId must belong to an earlier season.', 400);
        }
    } else if (priorTournaments.length > 1) {
        throw new SeasonSeederError(
            'Multiple previous-season tournaments exist; explicit previousTournamentId is required.',
            400
        );
    } else if (priorTournaments.length === 1) {
        resolvedPrevTournament = priorTournaments[0];
    }

    // Build lookup of former team & price from previous season (read-only)
    const formerInfoByMasterId = new Map();
    if (resolvedPrevTournament) {
        if (Number(resolvedPrevTournament.season || 1) === 1) {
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
            const prevSeasonPlayers = await SeasonPlayerModel.find({ tournamentId: resolvedPrevTournament._id })
                .select('masterPlayerId soldToTeam soldPrice')
                .lean();
            for (const p of prevSeasonPlayers) {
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

    const session = await mongooseLib.startSession();
    let createdTournament = null;

    try {
        await session.withTransaction(async () => {
            const [tournamentDoc] = await TournamentModel.create([{
                name,
                accessCode,
                selectionMode: selectionMode || 'USER_CHOICE',
                createdBy: adminUserId,
                status: 'OPEN',
                season: seasonNum,
                isDefaultLegacy: false,
                previousTournamentId: resolvedPrevTournament ? resolvedPrevTournament._id : null,
                retentionLocked: false,
                retentionConfig: validatedRetention
            }], { session });

            createdTournament = tournamentDoc;
            const tId = tournamentDoc._id;

            // Seed SeasonTeam documents
            const teamDocs = staticTeams.map(t => {
                const resolvedCode = String(t.code || t.id || '').trim().toUpperCase();
                const resolvedPurse = t.purse ?? (typeof t.budget === 'number' ? t.budget / 10000000 : 120);
                return {
                    tournamentId: tId,
                    season: seasonNum,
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

            // Seed SeasonPlayer documents (referencing masterPlayerId only)
            const playerDocs = masterPlayers.map(mp => {
                const former = formerInfoByMasterId.get(String(mp._id));
                return {
                    tournamentId: tId,
                    season: seasonNum,
                    masterPlayerId: mp._id,
                    status: 'AVAILABLE',
                    formerTeamCode: former ? former.formerTeamCode : null,
                    formerSoldPrice: former ? former.formerSoldPrice : null,
                    rtmEligible: Boolean(former?.formerTeamCode)
                };
            });
            await SeasonPlayerModel.insertMany(playerDocs, { session, ordered: true });

            // Seed SeasonAuctionState singleton for this tournament
            await SeasonAuctionStateModel.create([{
                tournamentId: tId,
                season: seasonNum,
                status: 'WAITING',
                currentBid: 0,
                isTradingOpen: false
            }], { session });
        });
    } catch (err) {
        if (isTransactionUnsupportedError(err)) {
            throw new SeasonSeederError(
                'MongoDB replica set or Atlas deployment with multi-document transactions is required to create Season 2+ tournaments.',
                503
            );
        }
        throw err;
    } finally {
        await session.endSession();
    }

    return createdTournament;
}

/**
 * Safely deletes a Season 2+ tournament and ONLY its scoped records inside a transaction.
 * Strictly blocks deletion of Season 1, CLOSED, and ARCHIVED tournaments.
 */
export async function deleteSeasonTournamentSafely(tournamentId, adminUser, deps = {}) {
    const mongooseLib = deps.mongoose || mongoose;
    const TournamentModel = deps.Tournament || Tournament;
    const TournamentUserModel = deps.TournamentUser || TournamentUser;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;
    const SeasonAuctionStateModel = deps.SeasonAuctionState || SeasonAuctionState;
    const SeasonTradeModel = deps.SeasonTrade || SeasonTrade;

    const tournament = await TournamentModel.findById(tournamentId);
    assertTournamentWritable(tournament, TOURNAMENT_OPERATIONS.DELETE_TOURNAMENT, {
        userRole: adminUser?.role,
        adminId: adminUser?.userId
    });

    const session = await mongooseLib.startSession();
    try {
        await session.withTransaction(async () => {
            await SeasonTeamModel.deleteMany({ tournamentId }, { session });
            await SeasonPlayerModel.deleteMany({ tournamentId }, { session });
            await SeasonAuctionStateModel.deleteMany({ tournamentId }, { session });
            await SeasonTradeModel.deleteMany({ tournamentId }, { session });
            await TournamentUserModel.deleteMany({ tournament: tournamentId }, { session });
            await TournamentModel.findByIdAndDelete(tournamentId, { session });
        });
    } catch (err) {
        if (isTransactionUnsupportedError(err)) {
            throw new SeasonSeederError(
                'MongoDB multi-document transactions are required for safe tournament deletion.',
                503
            );
        }
        throw err;
    } finally {
        await session.endSession();
    }

    return { deletedTournamentId: String(tournamentId), season: tournament.season };
}
