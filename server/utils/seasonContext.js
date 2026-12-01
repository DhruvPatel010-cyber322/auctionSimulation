import mongoose from 'mongoose';
import Tournament from '../models/Tournament.js';
import Team from '../models/Team.js';
import Player from '../models/Player.js';
import AuctionState from '../models/AuctionState.js';
import Trade from '../models/Trade.js';
import SeasonTeam from '../models/SeasonTeam.js';
import SeasonPlayer from '../models/SeasonPlayer.js';
import SeasonAuctionState from '../models/SeasonAuctionState.js';
import SeasonTrade from '../models/SeasonTrade.js';
import { assertTournamentWritable } from './tournamentPolicy.js';

export class SeasonContextError extends Error {
    constructor(message, statusCode = 400) {
        super(message);
        this.name = 'SeasonContextError';
        this.statusCode = statusCode;
    }
}

/**
 * Merges populated Master Player profile fields onto a SeasonPlayer object
 * without modifying or duplicating mutable Master Player data in SeasonPlayer.
 */
export function hydrateSeasonPlayer(doc) {
    if (!doc) return null;
    const obj = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
    if (obj.masterPlayerId && typeof obj.masterPlayerId === 'object' && obj.masterPlayerId.name) {
        const master = obj.masterPlayerId;
        return {
            ...obj,
            masterPlayerId: master._id,
            srNo: master.srNo,
            name: master.name,
            playerId: master.playerId,
            country: master.country,
            role: master.role,
            basePrice: master.basePrice,
            isOverseas: master.isOverseas,
            image: master.image,
            set: master.set,
            battingPositionGroup: master.battingPositionGroup
        };
    }
    return obj;
}

/**
 * Resolves the exact Mongoose models and query scope for a given tournamentId.
 * Strictly rejects missing or invalid tournamentId (never falls back to Season 1).
 */
export async function getSeasonContext(tournamentId, deps = {}) {
    const TournamentModel = deps.Tournament || Tournament;

    if (!tournamentId) {
        throw new SeasonContextError('tournamentId is required for this operation.', 400);
    }

    const isValidObjectId = deps.isValidObjectId
        ? deps.isValidObjectId(tournamentId)
        : mongoose.Types.ObjectId.isValid(tournamentId);

    if (!isValidObjectId) {
        throw new SeasonContextError('Invalid tournamentId format.', 400);
    }

    const tournament = await TournamentModel.findById(tournamentId);
    if (!tournament) {
        throw new SeasonContextError('Tournament not found.', 404);
    }

    const season = Number(tournament.season || 1);

    if (season === 1) {
        return {
            tournament,
            tournamentId: tournament._id,
            season: 1,
            isSeasonOne: true,
            roomName: `tournament:${tournament._id}`,
            scopeFilter: {},
            models: {
                Team: deps.Team || Team,
                Player: deps.Player || Player,
                AuctionState: deps.AuctionState || AuctionState,
                Trade: deps.Trade || Trade
            }
        };
    }

    return {
        tournament,
        tournamentId: tournament._id,
        season,
        isSeasonOne: false,
        roomName: `tournament:${tournament._id}`,
        scopeFilter: { tournamentId: tournament._id },
        models: {
            Team: deps.SeasonTeam || SeasonTeam,
            Player: deps.SeasonPlayer || SeasonPlayer,
            AuctionState: deps.SeasonAuctionState || SeasonAuctionState,
            Trade: deps.SeasonTrade || SeasonTrade
        }
    };
}

/**
 * Resolves season context from an Express request and optionally enforces tournament policy.
 * - V2 users (req.user.userId present) MUST provide tournamentId (never falls back to Season 1).
 * - Legacy Season 1 tokens (no userId and no tournamentId) resolve the single isDefaultLegacy Season 1 tournament
 *   when `allowLegacy` is true.
 */
export async function resolveControllerContext(req, options = {}, deps = {}) {
    const {
        requireTournament = false,
        operation = null,
        allowLegacy = true
    } = options;

    const explicitTournamentId =
        req.user?.tournamentId ||
        req.params?.tournamentId ||
        req.params?.id ||
        req.body?.tournamentId ||
        req.query?.tournamentId ||
        null;

    if (explicitTournamentId) {
        const ctx = await getSeasonContext(explicitTournamentId, deps);
        if (operation) {
            assertTournamentWritable(ctx.tournament, operation, {
                userRole: req.user?.role,
                adminId: req.user?.userId,
                adminOverride: req.body?.adminOverride,
                reason: req.body?.reason
            });
        }
        return ctx;
    }

    // Never silently route V2/Season 2+ users to Season 1 when tournamentId is missing
    const isLegacySessionOnly = allowLegacy && !requireTournament && !req.user?.userId;
    if (!isLegacySessionOnly) {
        throw new SeasonContextError('tournamentId is required for this operation.', 400);
    }

    const TournamentModel = deps.Tournament || Tournament;
    const legacyTournament = await TournamentModel.findOne({ season: 1, isDefaultLegacy: true });

    if (legacyTournament) {
        if (operation) {
            assertTournamentWritable(legacyTournament, operation, {
                userRole: req.user?.role,
                adminId: req.user?.userId,
                adminOverride: req.body?.adminOverride,
                reason: req.body?.reason
            });
        }
        return {
            tournament: legacyTournament,
            tournamentId: legacyTournament._id,
            season: 1,
            isSeasonOne: true,
            roomName: `tournament:${legacyTournament._id}`,
            scopeFilter: {},
            models: {
                Team: deps.Team || Team,
                Player: deps.Player || Player,
                AuctionState: deps.AuctionState || AuctionState,
                Trade: deps.Trade || Trade
            }
        };
    }

    // Legacy fallback when no Tournament document has isDefaultLegacy set yet (Season 1 only)
    return {
        tournament: null,
        tournamentId: null,
        season: 1,
        isSeasonOne: true,
        roomName: 'tournament:season1',
        scopeFilter: {},
        models: {
            Team: deps.Team || Team,
            Player: deps.Player || Player,
            AuctionState: deps.AuctionState || AuctionState,
            Trade: deps.Trade || Trade
        }
    };
}

/**
 * Resolves the single unambiguous Season 1 default tournament for legacy routes ONLY.
 * Never use this for V2 or Season 2+ routes.
 */
export async function resolveLegacySeasonOneTournament(deps = {}) {
    const TournamentModel = deps.Tournament || Tournament;
    const tournament = await TournamentModel.findOne({ season: 1, isDefaultLegacy: true });
    if (!tournament) {
        throw new SeasonContextError('Default Season 1 legacy tournament is not configured.', 404);
    }
    return tournament;
}
