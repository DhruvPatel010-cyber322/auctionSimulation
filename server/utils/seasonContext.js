import mongoose from 'mongoose';
import Tournament from '../models/Tournament.js';
import Season from '../models/Season.js';
import GlobalPlayer from '../models/GlobalPlayer.js';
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

export const SEASON_PLAYER_POPULATE = [
    { path: 'globalPlayerId' },
    { path: 'masterPlayerId' }
];

/**
 * Hydrates a SeasonPlayer document (with populated globalPlayerId and/or legacy masterPlayerId)
 * into the flat player shape expected by frontend components, auction, retention, RTM, and points sync,
 * while strictly preserving SeasonPlayer._id and season-scoped attributes.
 * Passes through legacy Season 1 Player documents unchanged.
 */
export function hydrateSeasonPlayer(doc) {
    if (!doc) return null;
    const obj = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };

    const gp = obj.globalPlayerId && typeof obj.globalPlayerId === 'object' && obj.globalPlayerId.name
        ? obj.globalPlayerId
        : null;
    const mp = obj.masterPlayerId && typeof obj.masterPlayerId === 'object' && obj.masterPlayerId.name
        ? obj.masterPlayerId
        : null;
    const profile = gp || mp;

    if (profile) {
        return {
            ...obj,
            _id: obj._id,
            globalPlayerId: gp?._id ?? obj.globalPlayerId ?? null,
            globalPlayerCode: gp?.globalPlayerId || null,
            masterPlayerId: mp?._id ?? obj.masterPlayerId ?? null,
            srNo: gp?.legacySrNo ?? mp?.srNo ?? obj.srNo ?? null,
            name: profile.name,
            playerId: profile.playerId ?? obj.playerId ?? null,
            country: profile.country,
            role: profile.role,
            battingStyle: profile.battingStyle ?? null,
            bowlingStyle: profile.bowlingStyle ?? null,
            basePrice: obj.seasonBasePrice ?? profile.basePrice,
            isOverseas: Boolean(profile.isOverseas),
            image: profile.image ?? null,
            set: obj.seasonSet ?? profile.set ?? 1,
            battingPositionGroup: profile.battingPositionGroup ?? null,
            position: profile.position ?? null,
            orgIPLTeam26: profile.orgIPLTeam26 ?? null,
            globalStatus: gp?.status || 'ACTIVE',
            auctionEligible: obj.auctionEligible !== false
        };
    }

    return obj;
}

function buildContextObject(seasonDoc, parentTournament, deps = {}) {
    const seasonNumber = Number(seasonDoc.seasonNumber ?? seasonDoc.season ?? 1);
    const usesLegacyCollections = Boolean(seasonDoc.usesLegacyCollections || seasonDoc.isDefaultLegacy);
    const parentTournamentId = seasonDoc.tournamentId || parentTournament?._id || null;

    if (usesLegacyCollections) {
        return {
            seasonDoc,
            seasonId: seasonDoc._id,
            parentTournament,
            parentTournamentId,
            // Policy/runtime metadata lives on the child Season doc
            tournament: seasonDoc,
            tournamentId: parentTournamentId,
            season: seasonNumber,
            seasonNumber,
            isSeasonOne: true,
            usesLegacyCollections: true,
            retentionSupported: false,
            roomName: `season:${seasonDoc._id}`,
            legacyRoomName: `tournament:${seasonDoc._id}`,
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
        seasonDoc,
        seasonId: seasonDoc._id,
        parentTournament,
        parentTournamentId,
        tournament: seasonDoc,
        tournamentId: parentTournamentId,
        season: seasonNumber,
        seasonNumber,
        isSeasonOne: false,
        usesLegacyCollections: false,
        retentionSupported: seasonNumber >= 2,
        roomName: `season:${seasonDoc._id}`,
        legacyRoomName: `tournament:${seasonDoc._id}`,
        scopeFilter: { seasonId: seasonDoc._id },
        models: {
            Team: deps.SeasonTeam || SeasonTeam,
            Player: deps.SeasonPlayer || SeasonPlayer,
            AuctionState: deps.SeasonAuctionState || SeasonAuctionState,
            Trade: deps.SeasonTrade || SeasonTrade
        }
    };
}

/**
 * Resolves the exact Mongoose models and query scope for a child `seasonId`.
 * Strictly rejects missing, malformed, or unknown IDs (never silently falls back to Season 1).
 */
export async function getSeasonContext(seasonId, deps = {}) {
    const SeasonModel = deps.Season || Season;
    const TournamentModel = deps.Tournament || Tournament;

    if (!seasonId) {
        throw new SeasonContextError('seasonId is required for this operation.', 400);
    }

    const isValidObjectId = deps.isValidObjectId
        ? deps.isValidObjectId(seasonId)
        : mongoose.Types.ObjectId.isValid(seasonId);

    if (!isValidObjectId) {
        throw new SeasonContextError('Invalid seasonId format.', 400);
    }

    const seasonDoc = await SeasonModel.findById(seasonId);
    if (!seasonDoc) {
        throw new SeasonContextError('Season not found.', 404);
    }

    const parentTournament = seasonDoc.tournamentId
        ? await TournamentModel.findById(seasonDoc.tournamentId).lean()
        : null;

    return buildContextObject(seasonDoc, parentTournament, deps);
}

/**
 * Resolves season context from an Express request and optionally enforces write policy.
 * - Prefers explicit `seasonId` from JWT / params / body / query (falls back to `tournamentId` JWT field ONLY
 *   when migrating/compat and pointing to a Season ID; resolves Season by ID cleanly).
 * - Legacy Season 1 tokens (no `userId`, no `seasonId`, no `tournamentId`) resolve the single
 *   `isDefaultLegacy` Season when `allowLegacy` is true.
 */
export async function resolveControllerContext(req, options = {}, deps = {}) {
    const {
        requireTournament = false,
        operation = null,
        allowLegacy = true
    } = options;

    const isAdmin = req.user?.role?.toLowerCase() === 'admin';
    const requestSeasonId =
        req.params?.seasonId ||
        req.body?.seasonId ||
        req.query?.seasonId ||
        req.params?.tournamentId ||
        req.params?.id ||
        req.body?.tournamentId ||
        req.query?.tournamentId ||
        null;
    const tokenSeasonId =
        req.user?.seasonId ||
        (req.user?.tournamentId && !req.user?.seasonId ? req.user.tournamentId : null) ||
        null;

    // Admins operating from multi-season dashboards can target any explicit seasonId;
    // Non-admins remain strictly bound to their signed JWT seasonId first.
    const explicitSeasonId = isAdmin
        ? (requestSeasonId || tokenSeasonId)
        : (tokenSeasonId || requestSeasonId);

    if (explicitSeasonId) {
        const ctx = await getSeasonContext(explicitSeasonId, deps);
        if (operation) {
            assertTournamentWritable(ctx.seasonDoc, operation, {
                userRole: req.user?.role,
                adminId: req.user?.userId,
                adminOverride: req.body?.adminOverride,
                reason: req.body?.reason
            });
        }
        return ctx;
    }

    const isLegacySessionOnly = allowLegacy && !requireTournament && !req.user?.userId;
    if (!isLegacySessionOnly) {
        throw new SeasonContextError('seasonId is required for this operation.', 400);
    }

    const SeasonModel = deps.Season || Season;
    const TournamentModel = deps.Tournament || Tournament;
    const legacySeason = await SeasonModel.findOne({ isDefaultLegacy: true });

    if (legacySeason) {
        if (operation) {
            assertTournamentWritable(legacySeason, operation, {
                userRole: req.user?.role,
                adminId: req.user?.userId,
                adminOverride: req.body?.adminOverride,
                reason: req.body?.reason
            });
        }
        const parentTournament = legacySeason.tournamentId
            ? await TournamentModel.findById(legacySeason.tournamentId).lean()
            : null;
        return buildContextObject(legacySeason, parentTournament, deps);
    }

    // Legacy fallback when no Season document has isDefaultLegacy set yet (Season 1 only)
    return {
        seasonDoc: null,
        seasonId: null,
        parentTournament: null,
        parentTournamentId: null,
        tournament: null,
        tournamentId: null,
        season: 1,
        seasonNumber: 1,
        isSeasonOne: true,
        usesLegacyCollections: true,
        retentionSupported: false,
        roomName: 'tournament:season1',
        legacyRoomName: 'tournament:season1',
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
 * Resolves the single unambiguous legacy Season 1 edition for legacy routes ONLY.
 */
export async function resolveLegacySeasonOne(deps = {}) {
    const SeasonModel = deps.Season || Season;
    const seasonDoc = await SeasonModel.findOne({ isDefaultLegacy: true });
    if (!seasonDoc) {
        throw new SeasonContextError('Default Season 1 legacy edition is not configured.', 404);
    }
    return seasonDoc;
}

export const resolveLegacySeasonOneTournament = resolveLegacySeasonOne;
