import mongoose from 'mongoose';
import GlobalPlayer, {
    GLOBAL_PLAYER_ROLES,
    GLOBAL_PLAYER_STATUSES,
    normalizeGlobalPlayerName,
    formatGlobalPlayerCode
} from '../models/GlobalPlayer.js';
import Player from '../models/Player.js';
import Season from '../models/Season.js';
import SeasonPlayer from '../models/SeasonPlayer.js';
import SeasonTeam from '../models/SeasonTeam.js';
import SeasonAuctionState from '../models/SeasonAuctionState.js';
import { getSeasonContext, hydrateSeasonPlayer, SEASON_PLAYER_POPULATE } from '../utils/seasonContext.js';
import {
    SEASON_PHASES,
    TOURNAMENT_OPERATIONS,
    assertTournamentWritable
} from '../utils/tournamentPolicy.js';

export class GlobalPlayerError extends Error {
    constructor(message, statusCode = 400, details = null) {
        super(message);
        this.name = 'GlobalPlayerError';
        this.statusCode = statusCode;
        this.details = details;
    }
}

const VALID_ROLES_SET = new Set(GLOBAL_PLAYER_ROLES);
const PRE_AUCTION_PHASES = new Set([
    SEASON_PHASES.NOT_STARTED,
    SEASON_PHASES.RETENTION_STARTED,
    SEASON_PHASES.RETENTION_ENDED
]);

function normalizeRoleInput(rawRole) {
    const trimmed = String(rawRole || '').trim();
    if (!trimmed) return '';
    if (trimmed.toLowerCase() === 'all-rounder') return 'All-Rounder';
    if (trimmed.toLowerCase() === 'wicket keeper' || trimmed.toLowerCase() === 'wicket-keeper') {
        return 'Wicket Keeper';
    }
    return trimmed;
}

function deriveIsOverseas(country, explicitValue) {
    if (typeof explicitValue === 'boolean') return explicitValue;
    if (explicitValue === 'true') return true;
    if (explicitValue === 'false') return false;
    const lower = String(country || '').trim().toLowerCase();
    return lower !== 'india' && lower !== 'ind';
}

function appendGlobalAudit(doc, entry) {
    if (!Array.isArray(doc.auditLog)) doc.auditLog = [];
    doc.auditLog.push({
        adminId: entry.adminId || null,
        operation: entry.operation,
        reason: entry.reason || '',
        before: entry.before ?? null,
        after: entry.after ?? null,
        timestamp: new Date()
    });
}

function appendSeasonAudit(seasonDoc, entry) {
    if (!Array.isArray(seasonDoc.auditLog)) seasonDoc.auditLog = [];
    seasonDoc.auditLog.push({
        adminId: entry.adminId || null,
        operation: entry.operation,
        reason: entry.reason || '',
        affectedCollection: entry.affectedCollection || 'SeasonPlayer',
        affectedIds: entry.affectedIds || [],
        before: entry.before ?? null,
        after: entry.after ?? null,
        timestamp: new Date()
    });
}

function resolveSortSpec(sortBy) {
    switch (sortBy) {
        case 'name_desc':
            return { name: -1, _id: 1 };
        case 'newest':
            return { createdAt: -1, _id: -1 };
        case 'oldest':
            return { createdAt: 1, _id: 1 };
        case 'basePrice_desc':
            return { basePrice: -1, name: 1 };
        case 'basePrice_asc':
            return { basePrice: 1, name: 1 };
        case 'srNo_asc':
            return { legacySrNo: 1, name: 1 };
        case 'name_asc':
        default:
            return { name: 1, _id: 1 };
    }
}

async function allocateNextGlobalPlayerCode(GlobalPlayerModel) {
    const existing = await GlobalPlayerModel.find({ globalPlayerId: /^GPM-\d+$/i })
        .select('globalPlayerId')
        .lean();

    let maxNum = 0;
    const used = new Set();
    for (const row of existing) {
        const code = String(row.globalPlayerId || '').toUpperCase();
        used.add(code);
        const match = code.match(/^GPM-(\d+)$/);
        if (match) {
            const parsed = Number.parseInt(match[1], 10);
            if (Number.isFinite(parsed) && parsed > maxNum) maxNum = parsed;
        }
    }

    let nextNum = maxNum + 1;
    let candidate = formatGlobalPlayerCode(nextNum);
    while (used.has(candidate)) {
        nextNum += 1;
        candidate = formatGlobalPlayerCode(nextNum);
    }
    return candidate;
}

/**
 * Searchable, filterable, paginated Global Player Master directory + single-pass dashboard stats.
 */
export async function listGlobalPlayers(filters = {}, deps = {}) {
    const GlobalPlayerModel = deps.GlobalPlayer || GlobalPlayer;

    const query = {};
    const statusFilter = filters.status ? String(filters.status).toUpperCase() : 'ALL';
    if (statusFilter === 'ACTIVE' || statusFilter === 'INACTIVE') {
        query.status = statusFilter;
    }

    if (filters.country && filters.country !== 'ALL') {
        query.country = String(filters.country).trim();
    }
    if (filters.role && filters.role !== 'ALL') {
        query.role = String(filters.role).trim();
    }
    if (filters.isOverseas === true || filters.isOverseas === 'true') {
        query.isOverseas = true;
    } else if (filters.isOverseas === false || filters.isOverseas === 'false') {
        query.isOverseas = false;
    }

    if (filters.search && String(filters.search).trim()) {
        const rawSearch = String(filters.search).trim();
        const escaped = rawSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp(escaped, 'i');
        query.$or = [
            { name: regex },
            { globalPlayerId: regex },
            { playerId: regex }
        ];
    }

    const page = Math.max(1, Number.parseInt(filters.page || 1, 10) || 1);
    const limit = Math.min(250, Math.max(1, Number.parseInt(filters.limit || 25, 10) || 25));
    const skip = (page - 1) * limit;
    const sortSpec = resolveSortSpec(filters.sortBy);

    const [players, total, allSummaryRows] = await Promise.all([
        GlobalPlayerModel.find(query)
            .select('-auditLog')
            .sort(sortSpec)
            .skip(skip)
            .limit(limit)
            .lean(),
        GlobalPlayerModel.countDocuments(query),
        GlobalPlayerModel.find({})
            .select('name globalPlayerId country role isOverseas status createdAt image')
            .sort({ createdAt: -1 })
            .lean()
    ]);

    const countryCounts = new Map();
    const roleCounts = new Map();
    let activeCount = 0;
    let inactiveCount = 0;
    let overseasCount = 0;

    for (const row of allSummaryRows) {
        if (row.status === 'INACTIVE') inactiveCount += 1;
        else activeCount += 1;
        if (row.isOverseas) overseasCount += 1;
        if (row.country) {
            countryCounts.set(row.country, (countryCounts.get(row.country) || 0) + 1);
        }
        if (row.role) {
            roleCounts.set(row.role, (roleCounts.get(row.role) || 0) + 1);
        }
    }

    const byCountry = Array.from(countryCounts.entries())
        .map(([country, count]) => ({ country, count }))
        .sort((a, b) => b.count - a.count || a.country.localeCompare(b.country));
    const byRole = Array.from(roleCounts.entries())
        .map(([role, count]) => ({ role, count }))
        .sort((a, b) => b.count - a.count || a.role.localeCompare(b.role));

    return {
        players,
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
        stats: {
            total: allSummaryRows.length,
            active: activeCount,
            inactive: inactiveCount,
            overseas: overseasCount,
            domestic: allSummaryRows.length - overseasCount,
            byCountry,
            byRole,
            countries: byCountry.map((c) => c.country).sort(),
            roles: byRole.map((r) => r.role).sort(),
            recentlyAdded: allSummaryRows.slice(0, 6)
        }
    };
}

/**
 * Fetches single Global Player profile and safe reference counts.
 */
export async function getGlobalPlayerDetail(idOrCode, deps = {}) {
    const GlobalPlayerModel = deps.GlobalPlayer || GlobalPlayer;
    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;
    const SeasonModel = deps.Season || Season;

    const query = mongoose.Types.ObjectId.isValid(String(idOrCode))
        ? { _id: idOrCode }
        : { globalPlayerId: String(idOrCode || '').trim().toUpperCase() };

    const player = await GlobalPlayerModel.findOne(query).lean();
    if (!player) {
        throw new GlobalPlayerError('Global player not found.', 404);
    }

    const seasonLinks = await SeasonPlayerModel.find({
        $or: [
            { globalPlayerId: player._id },
            ...(player.legacyPlayerId ? [{ masterPlayerId: player.legacyPlayerId }] : [])
        ]
    })
        .select('seasonId')
        .lean();

    const seasonIds = Array.from(new Set(seasonLinks.map((sp) => String(sp.seasonId))));
    const activeSeasonsCount = seasonIds.length > 0
        ? await SeasonModel.countDocuments({
            _id: { $in: seasonIds },
            status: { $nin: ['CLOSED', 'ARCHIVED'] }
        })
        : 0;

    return {
        player,
        references: {
            referencedSeasonsCount: seasonIds.length,
            activeSeasonsCount,
            hasLegacyLink: Boolean(player.legacyPlayerId)
        }
    };
}

async function assertNoDuplicateGlobalIdentity(
    GlobalPlayerModel,
    { normalizedName, country, extPlayerId, requestedGlobalCode = null, confirmDistinctIdentity = false, excludeId = null }
) {
    const baseFilter = excludeId ? { _id: { $ne: excludeId } } : {};

    if (requestedGlobalCode) {
        const codeMatch = await GlobalPlayerModel.findOne({
            ...baseFilter,
            globalPlayerId: requestedGlobalCode
        }).lean();
        if (codeMatch) {
            throw new GlobalPlayerError(
                `Global Player ID "${requestedGlobalCode}" is already assigned to "${codeMatch.name}".`,
                409,
                { existingPlayerId: String(codeMatch._id), existingGlobalPlayerId: codeMatch.globalPlayerId, canConfirmDistinct: false }
            );
        }
    }

    if (extPlayerId) {
        const extMatch = await GlobalPlayerModel.findOne({
            ...baseFilter,
            playerId: extPlayerId
        }).lean();
        if (extMatch) {
            throw new GlobalPlayerError(
                `External API Player ID "${extPlayerId}" is already assigned to "${extMatch.name}" (${extMatch.globalPlayerId}).`,
                409,
                { existingPlayerId: String(extMatch._id), existingGlobalPlayerId: extMatch.globalPlayerId, canConfirmDistinct: false }
            );
        }
    }

    const nameMatch = await GlobalPlayerModel.findOne({
        ...baseFilter,
        normalizedName
    }).lean();

    if (nameMatch) {
        const countryDiffers =
            String(nameMatch.country || '').trim().toLowerCase() !== String(country || '').trim().toLowerCase();
        const hasDistinctExternalId = Boolean(extPlayerId && nameMatch.playerId !== extPlayerId);
        const canConfirmDistinct = countryDiffers || hasDistinctExternalId;

        if (!confirmDistinctIdentity || !canConfirmDistinct) {
            throw new GlobalPlayerError(
                canConfirmDistinct
                    ? `A player named "${nameMatch.name}" (${nameMatch.globalPlayerId}, ${nameMatch.country}) already exists. Confirm distinct identity if adding a different cricketer.`
                    : `Duplicate global player identity detected: matches "${nameMatch.name}" (${nameMatch.globalPlayerId}, ${nameMatch.country}). Provide a distinguishing country or unique external player ID to add a different cricketer.`,
                409,
                {
                    existingPlayerId: String(nameMatch._id),
                    existingGlobalPlayerId: nameMatch.globalPlayerId,
                    existingCountry: nameMatch.country,
                    canConfirmDistinct
                }
            );
        }
    }
}

/**
 * Admin creates a manual Global Player Master record with strict duplicate prevention.
 */
export async function createGlobalPlayer(payload = {}, adminUser = {}, deps = {}) {
    if (!adminUser || adminUser.role !== 'admin') {
        throw new GlobalPlayerError('Admin access required to add global players.', 403);
    }

    const GlobalPlayerModel = deps.GlobalPlayer || GlobalPlayer;

    const name = String(payload.name || '').trim();
    const country = String(payload.country || '').trim();
    const role = normalizeRoleInput(payload.role);
    const normalizedName = normalizeGlobalPlayerName(name);

    if (!name || !normalizedName) {
        throw new GlobalPlayerError('Valid player name is required.', 400);
    }
    if (!country) {
        throw new GlobalPlayerError('Country / nationality is required.', 400);
    }
    if (!VALID_ROLES_SET.has(role)) {
        throw new GlobalPlayerError(`Playing role must be one of: ${GLOBAL_PLAYER_ROLES.join(', ')}.`, 400);
    }

    const rawBasePrice = payload.basePrice !== undefined && payload.basePrice !== '' ? Number(payload.basePrice) : 0.3;
    if (!Number.isFinite(rawBasePrice) || rawBasePrice < 0) {
        throw new GlobalPlayerError('Base price must be a valid non-negative number (in Crores).', 400);
    }

    const extPlayerId = payload.playerId != null && String(payload.playerId).trim() !== ''
        ? String(payload.playerId).trim()
        : null;
    const requestedGlobalCode = payload.globalPlayerId && String(payload.globalPlayerId).trim() !== ''
        ? String(payload.globalPlayerId).trim().toUpperCase()
        : null;

    await assertNoDuplicateGlobalIdentity(GlobalPlayerModel, {
        normalizedName,
        country,
        extPlayerId,
        requestedGlobalCode,
        confirmDistinctIdentity: Boolean(payload.confirmDistinctIdentity)
    });

    const globalPlayerId = requestedGlobalCode || (await allocateNextGlobalPlayerCode(GlobalPlayerModel));
    const isOverseas = deriveIsOverseas(country, payload.isOverseas);

    const doc = await GlobalPlayerModel.create({
        globalPlayerId,
        playerId: extPlayerId,
        name,
        normalizedName,
        image: payload.image ? String(payload.image).trim() : null,
        country,
        role,
        battingStyle: payload.battingStyle ? String(payload.battingStyle).trim() : null,
        bowlingStyle: payload.bowlingStyle ? String(payload.bowlingStyle).trim() : null,
        isOverseas,
        basePrice: Number(rawBasePrice.toFixed(2)),
        set: payload.set !== undefined && payload.set !== '' ? Number(payload.set) : 1,
        battingPositionGroup: payload.battingPositionGroup ? Number(payload.battingPositionGroup) : null,
        position: payload.position ? Number(payload.position) : null,
        orgIPLTeam26: payload.orgIPLTeam26 ? String(payload.orgIPLTeam26).trim() : null,
        status: 'ACTIVE',
        createdBy: adminUser.userId || null,
        updatedBy: adminUser.userId || null,
        auditLog: [{
            adminId: adminUser.userId || null,
            operation: 'CREATE_GLOBAL_PLAYER',
            reason: payload.reason ? String(payload.reason).trim() : `Admin added global player "${name}"`,
            after: { globalPlayerId, name, country, role, isOverseas, basePrice: Number(rawBasePrice.toFixed(2)) },
            timestamp: new Date()
        }]
    });

    return doc;
}

/**
 * Admin edits ONLY permanent Global Player profile attributes.
 * Never alters historical SeasonPlayer auction prices/status/points or legacy Player records.
 */
export async function updateGlobalPlayer(id, updates = {}, adminUser = {}, deps = {}) {
    if (!adminUser || adminUser.role !== 'admin') {
        throw new GlobalPlayerError('Admin access required to edit global players.', 403);
    }
    if (!id || !mongoose.Types.ObjectId.isValid(String(id))) {
        throw new GlobalPlayerError('Valid global player id is required.', 400);
    }

    const GlobalPlayerModel = deps.GlobalPlayer || GlobalPlayer;
    const doc = await GlobalPlayerModel.findById(id);
    if (!doc) {
        throw new GlobalPlayerError('Global player not found.', 404);
    }

    const beforeSnapshot = {
        name: doc.name,
        country: doc.country,
        role: doc.role,
        battingStyle: doc.battingStyle,
        bowlingStyle: doc.bowlingStyle,
        isOverseas: doc.isOverseas,
        basePrice: doc.basePrice,
        image: doc.image,
        playerId: doc.playerId,
        set: doc.set,
        orgIPLTeam26: doc.orgIPLTeam26
    };

    const nextName = updates.name !== undefined ? String(updates.name || '').trim() : doc.name;
    const nextNorm = normalizeGlobalPlayerName(nextName);
    if (!nextName || !nextNorm) {
        throw new GlobalPlayerError('Player name cannot be empty.', 400);
    }

    const nextCountry = updates.country !== undefined ? String(updates.country || '').trim() : doc.country;
    if (!nextCountry) {
        throw new GlobalPlayerError('Country cannot be empty.', 400);
    }

    const nextRole = updates.role !== undefined ? normalizeRoleInput(updates.role) : doc.role;
    if (!VALID_ROLES_SET.has(nextRole)) {
        throw new GlobalPlayerError(`Playing role must be one of: ${GLOBAL_PLAYER_ROLES.join(', ')}.`, 400);
    }

    const nextExtId = updates.playerId !== undefined
        ? (updates.playerId && String(updates.playerId).trim() ? String(updates.playerId).trim() : null)
        : doc.playerId;

    await assertNoDuplicateGlobalIdentity(GlobalPlayerModel, {
        normalizedName: nextNorm,
        country: nextCountry,
        extPlayerId: nextExtId,
        confirmDistinctIdentity: Boolean(updates.confirmDistinctIdentity),
        excludeId: doc._id
    });

    if (updates.basePrice !== undefined && updates.basePrice !== '') {
        const bp = Number(updates.basePrice);
        if (!Number.isFinite(bp) || bp < 0) {
            throw new GlobalPlayerError('Base price must be a non-negative number.', 400);
        }
        doc.basePrice = Number(bp.toFixed(2));
    }

    doc.name = nextName;
    doc.normalizedName = nextNorm;
    doc.country = nextCountry;
    doc.role = nextRole;
    doc.playerId = nextExtId;

    if (updates.isOverseas !== undefined) {
        doc.isOverseas = deriveIsOverseas(nextCountry, updates.isOverseas);
    } else if (updates.country !== undefined) {
        doc.isOverseas = deriveIsOverseas(nextCountry);
    }

    if (updates.image !== undefined) doc.image = updates.image ? String(updates.image).trim() : null;
    if (updates.battingStyle !== undefined) doc.battingStyle = updates.battingStyle ? String(updates.battingStyle).trim() : null;
    if (updates.bowlingStyle !== undefined) doc.bowlingStyle = updates.bowlingStyle ? String(updates.bowlingStyle).trim() : null;
    if (updates.set !== undefined && updates.set !== '') doc.set = Number(updates.set);
    if (updates.battingPositionGroup !== undefined) {
        doc.battingPositionGroup = updates.battingPositionGroup === '' || updates.battingPositionGroup === null
            ? null
            : Number(updates.battingPositionGroup);
    }
    if (updates.position !== undefined) {
        doc.position = updates.position === '' || updates.position === null ? null : Number(updates.position);
    }
    if (updates.orgIPLTeam26 !== undefined) {
        doc.orgIPLTeam26 = updates.orgIPLTeam26 ? String(updates.orgIPLTeam26).trim() : null;
    }

    doc.updatedBy = adminUser.userId || null;

    appendGlobalAudit(doc, {
        adminId: adminUser.userId,
        operation: 'EDIT_GLOBAL_PLAYER',
        reason: updates.reason ? String(updates.reason).trim() : 'Updated global player profile',
        before: beforeSnapshot,
        after: {
            name: doc.name,
            country: doc.country,
            role: doc.role,
            battingStyle: doc.battingStyle,
            bowlingStyle: doc.bowlingStyle,
            isOverseas: doc.isOverseas,
            basePrice: doc.basePrice,
            image: doc.image,
            playerId: doc.playerId,
            set: doc.set,
            orgIPLTeam26: doc.orgIPLTeam26
        }
    });

    await doc.save();
    return doc;
}

/**
 * Transitions Global Player between ACTIVE and INACTIVE without deleting any referenced records.
 */
export async function setGlobalPlayerStatus(id, nextStatus, adminUser = {}, options = {}, deps = {}) {
    if (!adminUser || adminUser.role !== 'admin') {
        throw new GlobalPlayerError('Admin access required to update player status.', 403);
    }
    const normalizedStatus = String(nextStatus || '').toUpperCase();
    if (!GLOBAL_PLAYER_STATUSES.includes(normalizedStatus)) {
        throw new GlobalPlayerError('Status must be ACTIVE or INACTIVE.', 400);
    }
    if (!id || !mongoose.Types.ObjectId.isValid(String(id))) {
        throw new GlobalPlayerError('Valid global player id is required.', 400);
    }

    const GlobalPlayerModel = deps.GlobalPlayer || GlobalPlayer;
    const doc = await GlobalPlayerModel.findById(id);
    if (!doc) {
        throw new GlobalPlayerError('Global player not found.', 404);
    }

    const prevStatus = doc.status || 'ACTIVE';
    if (prevStatus !== normalizedStatus) {
        doc.status = normalizedStatus;
        doc.updatedBy = adminUser.userId || null;
        appendGlobalAudit(doc, {
            adminId: adminUser.userId,
            operation: 'STATUS_CHANGE_GLOBAL_PLAYER',
            reason: options.reason ? String(options.reason).trim() : `Changed global player status from ${prevStatus} to ${normalizedStatus}`,
            before: { status: prevStatus },
            after: { status: normalizedStatus }
        });
        await doc.save();
    }

    return doc;
}

/**
 * Blocks permanent deletion whenever the player is referenced by any SeasonPlayer or legacy Player.
 */
export async function deleteGlobalPlayerSafely(id, adminUser = {}, deps = {}) {
    if (!adminUser || adminUser.role !== 'admin') {
        throw new GlobalPlayerError('Admin access required to delete global players.', 403);
    }
    if (!id || !mongoose.Types.ObjectId.isValid(String(id))) {
        throw new GlobalPlayerError('Valid global player id is required.', 400);
    }

    const GlobalPlayerModel = deps.GlobalPlayer || GlobalPlayer;
    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;
    const PlayerModel = deps.Player || Player;

    const doc = await GlobalPlayerModel.findById(id);
    if (!doc) {
        throw new GlobalPlayerError('Global player not found.', 404);
    }

    const [seasonRefCount, legacyRefCount] = await Promise.all([
        SeasonPlayerModel.countDocuments({
            $or: [
                { globalPlayerId: doc._id },
                ...(doc.legacyPlayerId ? [{ masterPlayerId: doc.legacyPlayerId }] : [])
            ]
        }),
        doc.legacyPlayerId
            ? Promise.resolve(1)
            : PlayerModel.countDocuments({ globalPlayerId: doc._id })
    ]);

    if (seasonRefCount > 0 || legacyRefCount > 0) {
        throw new GlobalPlayerError(
            `Cannot permanently delete "${doc.name}" because it is referenced by ${seasonRefCount} season record(s)${legacyRefCount > 0 ? ' / legacy Season 1' : ''}. Set status to INACTIVE instead.`,
            409
        );
    }

    await GlobalPlayerModel.findByIdAndDelete(doc._id);
    return { deleted: true, id: String(doc._id), name: doc.name };
}

// ── Season Player Pool Management ─────────────────────────────────────────────

/**
 * Loads current season's isolated player pool and lifecycle mutability flags.
 */
export async function getSeasonPlayerPool(seasonId, filters = {}, deps = {}) {
    const SeasonAuctionStateModel = deps.SeasonAuctionState || SeasonAuctionState;
    const ctx = await getSeasonContext(seasonId, deps);

    const { Player: ScopedPlayerModel } = ctx.models;
    const query = { ...ctx.scopeFilter };
    if (filters.status && filters.status !== 'ALL') {
        query.status = String(filters.status).toUpperCase();
    }

    const rawPlayers = ctx.isSeasonOne
        ? await ScopedPlayerModel.find(query).sort({ srNo: 1, name: 1 }).lean()
        : await ScopedPlayerModel.find(query).populate(SEASON_PLAYER_POPULATE).lean();

    let hydrated = rawPlayers.map((p) => hydrateSeasonPlayer(p));
    if (filters.search && String(filters.search).trim()) {
        const q = String(filters.search).trim().toLowerCase();
        hydrated = hydrated.filter(
            (p) =>
                String(p.name || '').toLowerCase().includes(q) ||
                String(p.globalPlayerCode || '').toLowerCase().includes(q) ||
                String(p.country || '').toLowerCase().includes(q) ||
                String(p.role || '').toLowerCase().includes(q)
        );
    }

    hydrated.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));

    const seasonDoc = ctx.seasonDoc;
    const phase = seasonDoc?.seasonPhase || SEASON_PHASES.NOT_STARTED;
    const status = seasonDoc?.status || 'OPEN';
    const isClosedOrArchived =
        status === 'CLOSED' || status === 'ARCHIVED' || phase === SEASON_PHASES.SEASON_ENDED;

    let auctionStarted = false;
    if (!ctx.isSeasonOne) {
        const aucState = await SeasonAuctionStateModel.findOne({ seasonId: ctx.seasonId }).select('status').lean();
        auctionStarted = Boolean(aucState && aucState.status !== 'WAITING');
    } else {
        auctionStarted = true;
    }

    const canAddPlayers = !ctx.isSeasonOne && !isClosedOrArchived;
    const canRemovePlayers =
        !ctx.isSeasonOne &&
        !isClosedOrArchived &&
        !auctionStarted &&
        PRE_AUCTION_PHASES.has(phase);

    const existingGlobalIds = Array.from(
        new Set(
            hydrated
                .map((p) => p.globalPlayerId || p.masterPlayerId || (ctx.isSeasonOne ? p._id : null))
                .filter(Boolean)
                .map(String)
        )
    );

    const statusCounts = hydrated.reduce((acc, p) => {
        const key = p.status || 'AVAILABLE';
        acc[key] = (acc[key] || 0) + 1;
        return acc;
    }, {});

    return {
        seasonId: String(ctx.seasonId),
        tournamentId: ctx.parentTournamentId ? String(ctx.parentTournamentId) : null,
        seasonNumber: Number(ctx.seasonNumber ?? ctx.season ?? 1),
        isLegacySeasonOne: Boolean(ctx.isSeasonOne),
        isClosedOrArchived,
        auctionStarted,
        canAddPlayers,
        canRemovePlayers,
        totalPlayers: hydrated.length,
        statusCounts,
        existingGlobalIds,
        players: hydrated
    };
}

/**
 * Adds selected Global Players into an isolated Child Season pool.
 * Rejects legacy Season 1, CLOSED/ARCHIVED seasons, INACTIVE players, and duplicates.
 */
export async function addGlobalPlayersToSeason(seasonId, globalPlayerIds = [], adminUser = {}, options = {}, deps = {}) {
    if (!adminUser || adminUser.role !== 'admin') {
        throw new GlobalPlayerError('Admin access required to manage season player pools.', 403);
    }

    const GlobalPlayerModel = deps.GlobalPlayer || GlobalPlayer;
    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;
    const MasterPlayerModel = deps.Player || Player;
    const SeasonModel = deps.Season || Season;

    const ctx = await getSeasonContext(seasonId, deps);
    if (ctx.isSeasonOne || ctx.usesLegacyCollections) {
        throw new GlobalPlayerError(
            'Legacy Season 1 players are preserved in read-only compatibility mode and cannot be modified via Season Pool.',
            403
        );
    }

    assertTournamentWritable(ctx.seasonDoc, TOURNAMENT_OPERATIONS.SEASON_METADATA, {
        userRole: adminUser.role,
        adminId: adminUser.userId,
        adminOverride: options.adminOverride,
        reason: options.reason
    });

    if (!Array.isArray(globalPlayerIds) || globalPlayerIds.length === 0) {
        throw new GlobalPlayerError('Select at least one Global Player to add.', 400);
    }

    const normalizedIds = Array.from(new Set(globalPlayerIds.map((id) => String(id).trim()).filter(Boolean)));
    for (const gid of normalizedIds) {
        if (!mongoose.Types.ObjectId.isValid(gid)) {
            throw new GlobalPlayerError(`Invalid globalPlayerId format: ${gid}`, 400);
        }
    }

    const globalDocs = await GlobalPlayerModel.find({ _id: { $in: normalizedIds } }).lean();
    if (globalDocs.length !== normalizedIds.length) {
        const foundSet = new Set(globalDocs.map((d) => String(d._id)));
        const missing = normalizedIds.filter((id) => !foundSet.has(id));
        throw new GlobalPlayerError(`Some global player IDs were not found: ${missing.join(', ')}`, 404);
    }

    const inactivePlayers = globalDocs.filter((d) => d.status === 'INACTIVE');
    if (inactivePlayers.length > 0 && !options.allowInactive) {
        throw new GlobalPlayerError(
            `Inactive global player(s) cannot be added to a new season pool by default: ${inactivePlayers.map((p) => p.name).join(', ')}. Reactivate them first.`,
            400
        );
    }

    const existingSeasonPlayers = await SeasonPlayerModel.find({ seasonId: ctx.seasonId })
        .select('globalPlayerId masterPlayerId')
        .lean();

    const existingGlobalSet = new Set(
        existingSeasonPlayers
            .map((sp) => sp.globalPlayerId && String(sp.globalPlayerId?._id ?? sp.globalPlayerId))
            .filter(Boolean)
    );
    const existingMasterSet = new Set(
        existingSeasonPlayers
            .map((sp) => sp.masterPlayerId && String(sp.masterPlayerId?._id ?? sp.masterPlayerId))
            .filter(Boolean)
    );

    // Resolve previous season ownership within the same parent tournament if linked (read-only)
    const formerInfoByIdentity = new Map();
    if (ctx.seasonDoc.previousSeasonId) {
        const prevSeason = await SeasonModel.findById(ctx.seasonDoc.previousSeasonId).lean();
        if (prevSeason && String(prevSeason.tournamentId) === String(ctx.parentTournamentId)) {
            if (prevSeason.usesLegacyCollections || prevSeason.isDefaultLegacy) {
                const prevLegacy = await MasterPlayerModel.find({}).select('_id globalPlayerId status soldToTeam soldPrice').lean();
                for (const p of prevLegacy) {
                    if (['SOLD', 'RETAINED'].includes(p.status) && p.soldToTeam) {
                        const info = { formerTeamCode: p.soldToTeam, formerSoldPrice: p.soldPrice ?? null };
                        formerInfoByIdentity.set(String(p._id), info);
                        if (p.globalPlayerId) formerInfoByIdentity.set(String(p.globalPlayerId), info);
                    }
                }
            } else {
                const prevScoped = await SeasonPlayerModel.find({ seasonId: prevSeason._id })
                    .select('globalPlayerId masterPlayerId status soldToTeam soldPrice')
                    .lean();
                for (const sp of prevScoped) {
                    if (['SOLD', 'RETAINED'].includes(sp.status) && sp.soldToTeam) {
                        const info = { formerTeamCode: sp.soldToTeam, formerSoldPrice: sp.soldPrice ?? null };
                        if (sp.globalPlayerId) formerInfoByIdentity.set(String(sp.globalPlayerId), info);
                        if (sp.masterPlayerId) formerInfoByIdentity.set(String(sp.masterPlayerId), info);
                    }
                }
            }
        }
    }

    const toInsert = [];
    const skippedDuplicates = [];
    const sNum = Number(ctx.seasonNumber ?? ctx.season ?? 1);

    for (const gp of globalDocs) {
        const gpIdStr = String(gp._id);
        const legIdStr = gp.legacyPlayerId ? String(gp.legacyPlayerId) : null;
        if (existingGlobalSet.has(gpIdStr) || (legIdStr && existingMasterSet.has(legIdStr))) {
            skippedDuplicates.push({ id: gpIdStr, name: gp.name });
            continue;
        }

        const former = formerInfoByIdentity.get(gpIdStr) || (legIdStr ? formerInfoByIdentity.get(legIdStr) : null);
        toInsert.push({
            seasonId: ctx.seasonId,
            tournamentId: ctx.parentTournamentId,
            season: sNum,
            globalPlayerId: gp._id,
            masterPlayerId: gp.legacyPlayerId || null,
            auctionEligible: true,
            status: 'AVAILABLE',
            formerTeamCode: former ? former.formerTeamCode : null,
            formerSoldPrice: former ? former.formerSoldPrice : null,
            rtmEligible: Boolean(former?.formerTeamCode)
        });
    }

    let inserted = [];
    if (toInsert.length > 0) {
        inserted = await SeasonPlayerModel.insertMany(toInsert, { ordered: true });
        appendSeasonAudit(ctx.seasonDoc, {
            adminId: adminUser.userId,
            operation: 'SEASON_PLAYER_POOL_ADD',
            reason: `Added ${inserted.length} global player(s) to Season ${sNum} pool`,
            affectedIds: inserted.map((d) => String(d._id)),
            after: { addedCount: inserted.length, skippedDuplicates: skippedDuplicates.length }
        });
        await ctx.seasonDoc.save();
    }

    return {
        addedCount: inserted.length,
        skippedDuplicatesCount: skippedDuplicates.length,
        skippedDuplicates
    };
}

/**
 * Updates season-specific settings (auctionEligible, seasonBasePrice, seasonSet) on a single SeasonPlayer.
 * Strictly isolated to the target season and never touches GlobalPlayer or sibling seasons.
 */
export async function updateSeasonPlayerSettings(seasonId, seasonPlayerId, updates = {}, adminUser = {}, deps = {}) {
    if (!adminUser || adminUser.role !== 'admin') {
        throw new GlobalPlayerError('Admin access required to update season player settings.', 403);
    }

    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;
    const ctx = await getSeasonContext(seasonId, deps);
    if (ctx.isSeasonOne || ctx.usesLegacyCollections) {
        throw new GlobalPlayerError('Legacy Season 1 players cannot be modified via Season Player Pool.', 403);
    }

    assertTournamentWritable(ctx.seasonDoc, TOURNAMENT_OPERATIONS.SEASON_METADATA, {
        userRole: adminUser.role,
        adminId: adminUser.userId,
        adminOverride: updates.adminOverride,
        reason: updates.reason
    });

    const sp = await SeasonPlayerModel.findOne({ _id: seasonPlayerId, seasonId: ctx.seasonId });
    if (!sp) {
        throw new GlobalPlayerError('Season player record not found in this season.', 404);
    }

    if (!['AVAILABLE', 'UNSOLD'].includes(sp.status) || sp.isRetained) {
        throw new GlobalPlayerError(
            `Cannot modify auction eligibility or base price when player status is ${sp.status}.`,
            409
        );
    }

    if (updates.auctionEligible !== undefined) {
        sp.auctionEligible = Boolean(updates.auctionEligible);
    }
    if (updates.seasonBasePrice !== undefined) {
        if (updates.seasonBasePrice === null || updates.seasonBasePrice === '') {
            sp.seasonBasePrice = null;
        } else {
            const val = Number(updates.seasonBasePrice);
            if (!Number.isFinite(val) || val < 0) {
                throw new GlobalPlayerError('seasonBasePrice must be a non-negative number.', 400);
            }
            sp.seasonBasePrice = Number(val.toFixed(2));
        }
    }
    if (updates.seasonSet !== undefined) {
        if (updates.seasonSet === null || updates.seasonSet === '') {
            sp.seasonSet = null;
        } else {
            const val = Number(updates.seasonSet);
            if (!Number.isInteger(val) || val < 0) {
                throw new GlobalPlayerError('seasonSet must be a non-negative integer.', 400);
            }
            sp.seasonSet = val;
        }
    }

    await sp.save();
    await sp.populate(SEASON_PLAYER_POPULATE);
    return hydrateSeasonPlayer(sp);
}

/**
 * Safely removes a player from an upcoming non-legacy season BEFORE auction/retentions/points begin.
 */
export async function removeSeasonPlayerFromPool(seasonId, seasonPlayerId, adminUser = {}, deps = {}) {
    if (!adminUser || adminUser.role !== 'admin') {
        throw new GlobalPlayerError('Admin access required to remove players from a season.', 403);
    }

    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const SeasonAuctionStateModel = deps.SeasonAuctionState || SeasonAuctionState;

    const ctx = await getSeasonContext(seasonId, deps);
    if (ctx.isSeasonOne || ctx.usesLegacyCollections) {
        throw new GlobalPlayerError('Legacy Season 1 players are preserved and cannot be removed.', 403);
    }

    const phase = ctx.seasonDoc.seasonPhase || SEASON_PHASES.NOT_STARTED;
    const status = ctx.seasonDoc.status || 'OPEN';
    if (status === 'CLOSED' || status === 'ARCHIVED' || phase === SEASON_PHASES.SEASON_ENDED) {
        throw new GlobalPlayerError('Cannot remove players from a closed or ended season.', 403);
    }

    if (!PRE_AUCTION_PHASES.has(phase)) {
        throw new GlobalPlayerError(`Cannot remove players once season phase has reached ${phase}.`, 409);
    }

    const aucState = await SeasonAuctionStateModel.findOne({ seasonId: ctx.seasonId }).select('status').lean();
    if (aucState && aucState.status !== 'WAITING') {
        throw new GlobalPlayerError('Cannot remove players after the auction has started.', 409);
    }

    const sp = await SeasonPlayerModel.findOne({ _id: seasonPlayerId, seasonId: ctx.seasonId })
        .populate(SEASON_PLAYER_POPULATE);
    if (!sp) {
        throw new GlobalPlayerError('Season player not found in this season.', 404);
    }

    if (sp.status !== 'AVAILABLE' || sp.isRetained || (sp.points?.total || 0) > 0 || (sp.perMatchPoints || []).length > 0) {
        throw new GlobalPlayerError('Cannot remove player with active auction, retention, or match scoring history.', 409);
    }

    const referencingTeam = await SeasonTeamModel.findOne({
        seasonId: ctx.seasonId,
        $or: [
            { playersBought: sp._id },
            { playing11: sp._id },
            { 'retainedPlayers.player': sp._id }
        ]
    }).select('code').lean();

    if (referencingTeam) {
        throw new GlobalPlayerError(`Cannot remove player because team ${referencingTeam.code} references them.`, 409);
    }

    const hydrated = hydrateSeasonPlayer(sp);
    await SeasonPlayerModel.deleteOne({ _id: sp._id, seasonId: ctx.seasonId });

    appendSeasonAudit(ctx.seasonDoc, {
        adminId: adminUser.userId,
        operation: 'SEASON_PLAYER_POOL_REMOVE',
        reason: `Removed "${hydrated.name || sp._id}" from upcoming Season ${ctx.seasonNumber} pool`,
        affectedIds: [String(sp._id)]
    });
    await ctx.seasonDoc.save();

    return { removed: true, seasonPlayerId: String(sp._id), name: hydrated.name };
}
