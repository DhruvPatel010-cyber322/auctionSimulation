import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Season from '../models/Season.js';
import Tournament from '../models/Tournament.js';
import PlayerReplacement from '../models/PlayerReplacement.js';
import {
    getSeasonContext,
    hydrateSeasonPlayer,
    SEASON_PLAYER_POPULATE
} from '../utils/seasonContext.js';
import {
    resolveAcquisitionConfig,
    resolveAuthoritativePlayerOverseas,
    resolveAuthoritativeTeamCounts,
    normalizeTeamCode
} from '../utils/acquisitionConfig.js';
import { SEASON_PHASES, TOURNAMENT_STATUSES } from '../utils/tournamentPolicy.js';
import { getFixturesForSeason } from './scheduleService.js';
import { parseFlexibleScheduleTimestamp } from './scheduleImportHelper.js';

export class PlayerReplacementError extends Error {
    constructor(message, statusCode = 400, code = 'PLAYER_REPLACEMENT_ERROR', details = null) {
        super(message);
        this.name = 'PlayerReplacementError';
        this.statusCode = statusCode;
        this.code = code;
        this.details = details;
    }
}

const ALLOWED_REPLACEMENT_PHASES = new Set([
    SEASON_PHASES.AUCTION_ENDED,
    SEASON_PHASES.TOURNAMENT_UPCOMING,
    SEASON_PHASES.TOURNAMENT_IN_PROGRESS
]);

const ACTIVE_AUCTION_STATUSES = new Set([
    'ACTIVE',
    'RUNNING',
    'PAUSED',
    'RESOLVING',
    'TRANSITIONING',
    'RTM_PENDING'
]);

const REQUIRED_REPLACEMENT_INDEX_KEYS = [
    { key: { seasonId: 1, operationId: 1 }, unique: true, partial: false },
    { key: { seasonId: 1, outgoingPlayerId: 1 }, unique: true, partial: true },
    { key: { seasonId: 1, incomingPlayerId: 1 }, unique: true, partial: true }
];

let replacementIndexesVerifiedConnId = null;

function keyMatches(actualKey, expectedKey) {
    const aKeys = Object.keys(actualKey || {});
    const eKeys = Object.keys(expectedKey || {});
    if (aKeys.length !== eKeys.length) return false;
    return eKeys.every((k) => Number(actualKey[k]) === Number(expectedKey[k]));
}

/**
 * Verifies required PlayerReplacement unique/partial indexes exist on the active collection.
 * Cached per Mongoose connection to avoid per-request overhead.
 */
export async function verifyPlayerReplacementIndexes(PlayerReplacementModel = PlayerReplacement, { force = false } = {}) {
    if (!PlayerReplacementModel?.collection || typeof PlayerReplacementModel.collection.listIndexes !== 'function') {
        return { verified: false, skipped: true };
    }
    const conn = PlayerReplacementModel.db || mongoose.connection;
    const connId = conn?.id ?? 'default';
    if (!force && replacementIndexesVerifiedConnId === connId) {
        return { verified: true, cached: true };
    }
    if (conn?.readyState !== 1) {
        throw new PlayerReplacementError(
            'Database connection is not ready for player replacement operations.',
            503,
            'DB_NOT_READY'
        );
    }

    let indexes = [];
    try {
        indexes = await PlayerReplacementModel.collection.listIndexes().toArray();
    } catch (err) {
        // Collection not created yet — fail loudly until indexes are initialized
        throw new PlayerReplacementError(
            'PlayerReplacement collection indexes are not initialized yet. Initialize indexes before executing replacements.',
            503,
            'INDEXES_NOT_READY',
            { detail: err?.message }
        );
    }

    const missing = [];
    for (const reqIdx of REQUIRED_REPLACEMENT_INDEX_KEYS) {
        const found = indexes.find((idx) => {
            if (!keyMatches(idx.key, reqIdx.key)) return false;
            if (reqIdx.unique && !idx.unique) return false;
            if (reqIdx.partial) {
                const statusCond = idx.partialFilterExpression?.status?.$in;
                if (!Array.isArray(statusCond) || !statusCond.includes('PENDING') || !statusCond.includes('APPLIED')) {
                    return false;
                }
            }
            return true;
        });
        if (!found) {
            missing.push(Object.keys(reqIdx.key).join('+'));
        }
    }

    if (missing.length > 0) {
        throw new PlayerReplacementError(
            `Required PlayerReplacement database indexes are missing: ${missing.join(', ')}.`,
            503,
            'INDEXES_NOT_READY',
            { missing }
        );
    }

    replacementIndexesVerifiedConnId = connId;
    return { verified: true, count: indexes.length };
}

export function resetReplacementIndexCacheForTest() {
    replacementIndexesVerifiedConnId = null;
}

function isTransactionUnsupportedError(err) {
    const msg = String(err?.message || '');
    return (
        err?.code === 20 ||
        /Transaction numbers are only allowed on a replica set member or mongos/i.test(msg) ||
        /does not support retryable writes|transactions are not supported/i.test(msg)
    );
}

function attachSession(query, session) {
    if (session && query && typeof query.session === 'function') {
        return query.session(session);
    }
    return query;
}

function idStr(val) {
    if (!val) return null;
    if (typeof val === 'object' && val._id) return String(val._id);
    return String(val);
}

function roundPoints(val) {
    return Number(Number(val || 0).toFixed(2));
}

function assertAdminActor(adminUser) {
    if (!adminUser || adminUser.role !== 'admin' || !adminUser.userId) {
        throw new PlayerReplacementError(
            'Admin authorization is required for player replacements.',
            403,
            'ADMIN_ACCESS_REQUIRED'
        );
    }
}

function normalizeOperationId(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) {
        return `repl-${crypto.randomUUID()}`;
    }
    if (trimmed.length > 128) {
        throw new PlayerReplacementError('operationId must be 128 characters or fewer.', 400, 'INVALID_OPERATION_ID');
    }
    return trimmed;
}

function validateReason(raw) {
    const trimmed = String(raw || '').trim();
    if (trimmed.length < 3) {
        throw new PlayerReplacementError(
            'A replacement reason (at least 3 characters) is required.',
            400,
            'REASON_REQUIRED'
        );
    }
    if (trimmed.length > 500) {
        throw new PlayerReplacementError(
            'Replacement reason must be 500 characters or fewer.',
            400,
            'REASON_TOO_LONG'
        );
    }
    return trimmed;
}

function isSeasonReadOnlyOrClosed(seasonDoc) {
    if (!seasonDoc) return true;
    return (
        seasonDoc.status === TOURNAMENT_STATUSES.CLOSED ||
        seasonDoc.status === TOURNAMENT_STATUSES.ARCHIVED ||
        seasonDoc.seasonPhase === SEASON_PHASES.SEASON_ENDED
    );
}

export function assertReplacementPhaseAllowed(seasonDoc, auctionState = null) {
    if (!seasonDoc) {
        throw new PlayerReplacementError('Season not found.', 404, 'SEASON_NOT_FOUND');
    }
    if (seasonDoc.resetInProgress) {
        throw new PlayerReplacementError(
            'Season reset is currently in progress. Try again after reset finishes.',
            409,
            'RESET_IN_PROGRESS'
        );
    }
    if (isSeasonReadOnlyOrClosed(seasonDoc)) {
        throw new PlayerReplacementError(
            'Player replacements are blocked in closed, archived, or ended historical seasons.',
            403,
            'SEASON_READ_ONLY'
        );
    }

    const phase = seasonDoc.seasonPhase;
    if (phase && !ALLOWED_REPLACEMENT_PHASES.has(phase)) {
        if (phase === SEASON_PHASES.TOURNAMENT_COMPLETED) {
            throw new PlayerReplacementError(
                'Player replacements are blocked once the tournament is completed.',
                400,
                'TOURNAMENT_COMPLETED'
            );
        }
        throw new PlayerReplacementError(
            `Player replacements are only allowed after auction completion and during active competition (current phase: ${phase}).`,
            400,
            'PHASE_NOT_ALLOWED'
        );
    }

    if (auctionState) {
        if (
            ACTIVE_AUCTION_STATUSES.has(auctionState.status) ||
            auctionState.rtmState?.active ||
            auctionState.setState?.active ||
            (auctionState.currentPlayer && auctionState.status && !['WAITING', 'ENDED'].includes(auctionState.status))
        ) {
            throw new PlayerReplacementError(
                'Player replacements are blocked while an auction, set, or RTM operation is active.',
                409,
                'AUCTION_ACTIVE'
            );
        }
    }
}

export function resolveEffectiveScoringPeriod(seasonDoc) {
    const requestedDuringWeek = Number(seasonDoc?.currentWeek || 1);
    const isLockedOrActive = Boolean(seasonDoc?.isPlayingXILocked || seasonDoc?.weekStartTime);
    if (isLockedOrActive) {
        return {
            effectiveMode: 'NEXT_WEEK',
            requestedDuringWeek,
            effectiveWeek: requestedDuringWeek + 1,
            isLockedOrActive: true
        };
    }
    return {
        effectiveMode: 'IMMEDIATE',
        requestedDuringWeek,
        effectiveWeek: requestedDuringWeek,
        isLockedOrActive: false
    };
}

function getWeekMatchIds(fixtures, startTime, endTime) {
    if (!Array.isArray(fixtures) || !startTime) return [];
    const startMs = new Date(startTime).getTime();
    const endMs = endTime ? new Date(endTime).getTime() : null;
    if (!Number.isFinite(startMs)) return [];
    return fixtures
        .filter((m) => {
            const d = parseFlexibleScheduleTimestamp(m);
            if (!d) return false;
            const ms = d.getTime();
            return ms >= startMs && (endMs === null || ms <= endMs);
        })
        .map((m) => Number(m.MatchID));
}

async function loadSeasonFixturesSafe(seasonDoc, deps = {}) {
    if (Array.isArray(deps.fixtures)) return deps.fixtures;
    try {
        const res = await getFixturesForSeason(seasonDoc);
        return res?.fixtures || [];
    } catch {
        return [];
    }
}

/**
 * Computes strictly historical points contributed by a player to a team across
 * finalized playing11History snapshots (with C 2x and VC 1.5x multipliers),
 * plus any current live-week points separately.
 */
export function computePlayerContributionForTeam(team, seasonDoc, playerDoc, fixtures = []) {
    const pid = idStr(playerDoc?._id);
    const pmp = Array.isArray(playerDoc?.perMatchPoints) ? playerDoc.perMatchPoints : [];
    const joinEffectiveWeek =
        playerDoc?.replacementEffectiveWeek != null
            ? Number(playerDoc.replacementEffectiveWeek)
            : null;

    const result = {
        total: 0,
        batting: 0,
        bowling: 0,
        fielding: 0,
        liveWeekPoints: 0,
        finalizedWeeks: []
    };

    if (!pid || !team) return result;

    const historySorted = [...(team.playing11History || [])].sort(
        (a, b) => Number(a.week) - Number(b.week)
    );
    const currentWeek = Number(seasonDoc?.currentWeek || 1);

    for (const weekHistory of historySorted) {
        const weekNum = Number(weekHistory.week);
        if (joinEffectiveWeek !== null && weekNum < joinEffectiveWeek) {
            continue;
        }
        const weekData = (seasonDoc?.weekData || []).find((w) => Number(w.week) === weekNum);
        const playingIds = new Set((weekHistory.players || []).map((p) => idStr(p)));
        if (!playingIds.has(pid)) continue;

        const capId = idStr(weekHistory.captain);
        const vcId = idStr(weekHistory.viceCaptain);
        let multiplier = 1;
        let role = 'Player';
        if (pid === capId) {
            multiplier = 2;
            role = 'Captain';
        } else if (pid === vcId) {
            multiplier = 1.5;
            role = 'Vice Captain';
        }

        if (weekData?.isFinalized && weekData?.startTime && weekData?.endTime) {
            const weekMatchIds = new Set(getWeekMatchIds(fixtures, weekData.startTime, weekData.endTime));
            const matchingEntries = pmp.filter((mp) => weekMatchIds.has(Number(mp.matchId)));
            const rawPoints = roundPoints(matchingEntries.reduce((s, mp) => s + (mp.total || 0), 0));
            const batting = roundPoints(matchingEntries.reduce((s, mp) => s + (mp.batting || 0), 0));
            const bowling = roundPoints(matchingEntries.reduce((s, mp) => s + (mp.bowling || 0), 0));
            const fielding = roundPoints(matchingEntries.reduce((s, mp) => s + (mp.fielding || 0), 0));
            const contributedPoints = roundPoints(rawPoints * multiplier);

            result.total = roundPoints(result.total + contributedPoints);
            result.batting = roundPoints(result.batting + batting);
            result.bowling = roundPoints(result.bowling + bowling);
            result.fielding = roundPoints(result.fielding + fielding);
            result.finalizedWeeks.push({
                week: weekNum,
                rawPoints,
                contributedPoints,
                multiplier,
                role
            });
        } else if (
            weekNum === currentWeek &&
            !weekData?.isFinalized &&
            seasonDoc?.weekStartTime
        ) {
            const prevWeek = (seasonDoc?.weekData || []).find((w) => Number(w.week) === currentWeek - 1);
            const actualStart = prevWeek?.endTime ? prevWeek.endTime : seasonDoc.weekStartTime;
            const liveMatchIds = new Set(getWeekMatchIds(fixtures, actualStart, new Date()));
            const matchingEntries = pmp.filter((mp) => liveMatchIds.has(Number(mp.matchId)));
            const rawLive = matchingEntries.reduce((s, mp) => s + (mp.total || 0), 0);
            result.liveWeekPoints = roundPoints(rawLive * multiplier);
        }
    }

    return result;
}

/**
 * Computes pre-join IPL points accrued by an incoming replacement player prior to effectiveWeek.
 * If schedule windows exist, sums matches belonging to weeks < effectiveWeek.
 * Always falls back to the player's current recorded points total so pre-join points are never
 * mistakenly credited when match-level schedule metadata is unavailable.
 */
export function computePlayerPreJoinPoints(playerDoc, effectiveWeek, seasonDoc, fixtures = []) {
    const pmp = Array.isArray(playerDoc?.perMatchPoints) ? playerDoc.perMatchPoints : [];
    const totalRecorded = roundPoints(
        pmp.length > 0
            ? pmp.reduce((s, mp) => s + (mp.total || 0), 0)
            : Number(playerDoc?.points?.total || 0)
    );

    if (pmp.length === 0) return totalRecorded;
    const weekDataList = Array.isArray(seasonDoc?.weekData) ? seasonDoc.weekData : [];
    if (weekDataList.length === 0 || !Array.isArray(fixtures) || fixtures.length === 0) {
        return totalRecorded;
    }

    const preJoinMatchIds = new Set();
    for (const wd of weekDataList) {
        if (Number(wd.week) < Number(effectiveWeek) && wd.startTime) {
            const end = wd.endTime || (seasonDoc?.weekStartTime ? new Date() : null);
            for (const mId of getWeekMatchIds(fixtures, wd.startTime, end)) {
                preJoinMatchIds.add(Number(mId));
            }
        }
    }

    if (preJoinMatchIds.size === 0) return totalRecorded;
    const matchedTotal = roundPoints(
        pmp
            .filter((mp) => preJoinMatchIds.has(Number(mp.matchId)))
            .reduce((s, mp) => s + (mp.total || 0), 0)
    );
    return Math.max(matchedTotal, 0);
}

async function fetchPlayerWithOptionalPopulate(ctx, PlayerModel, playerId, session = null) {
    let query = PlayerModel.findOne({ ...ctx.scopeFilter, _id: playerId });
    query = attachSession(query, session);
    if (!ctx.isSeasonOne && query && typeof query.populate === 'function') {
        query = query.populate(
            SEASON_PLAYER_POPULATE.map((p) => ({
                ...p,
                options: { ...(p.options || {}), session: null }
            }))
        );
    }
    return query;
}

async function hasPendingTradeConflict(ctx, playerIds, session = null) {
    const TradeModel = ctx.models.Trade;
    if (!TradeModel || typeof TradeModel.findOne !== 'function') return null;
    const now = new Date();
    const objectIds = playerIds.filter(Boolean).map((id) =>
        id instanceof mongoose.Types.ObjectId ? id : new mongoose.Types.ObjectId(String(id))
    );
    if (objectIds.length === 0) return null;

    const query = TradeModel.findOne({
        ...ctx.scopeFilter,
        status: 'PENDING',
        $and: [
            {
                $or: [
                    { offerPlayers: { $in: objectIds } },
                    { requestPlayers: { $in: objectIds } }
                ]
            },
            {
                $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }]
            }
        ]
    });
    return attachSession(query, session);
}

function validateTournamentScopeHint(ctx, tournamentIdHint) {
    if (!tournamentIdHint) return;
    const actualParentId = idStr(ctx.parentTournamentId || ctx.seasonDoc?.tournamentId);
    if (actualParentId && String(tournamentIdHint) !== actualParentId) {
        throw new PlayerReplacementError(
            'tournamentId does not match the selected season.',
            400,
            'TOURNAMENT_SEASON_MISMATCH'
        );
    }
}

async function loadAndValidateReplacementInputs({
    ctx,
    teamCode,
    outgoingPlayerId,
    incomingPlayerId,
    tournamentIdHint = null,
    session = null,
    PlayerReplacementModel = PlayerReplacement,
    deps = {}
}) {
    validateTournamentScopeHint(ctx, tournamentIdHint);

    const normalizedTeamCode = normalizeTeamCode(teamCode);
    if (!normalizedTeamCode) {
        throw new PlayerReplacementError('Valid teamCode is required.', 400, 'INVALID_TEAM_CODE');
    }
    if (!mongoose.Types.ObjectId.isValid(String(outgoingPlayerId || ''))) {
        throw new PlayerReplacementError('Valid outgoingPlayerId is required.', 400, 'INVALID_OUTGOING_PLAYER');
    }
    if (!mongoose.Types.ObjectId.isValid(String(incomingPlayerId || ''))) {
        throw new PlayerReplacementError('Valid incomingPlayerId is required.', 400, 'INVALID_INCOMING_PLAYER');
    }
    if (String(outgoingPlayerId) === String(incomingPlayerId)) {
        throw new PlayerReplacementError(
            'Outgoing and incoming players must be different.',
            400,
            'SAME_PLAYER'
        );
    }

    const { Team: TeamModel, Player: PlayerModel, AuctionState: AuctionStateModel } = ctx.models;
    const seasonDoc = ctx.seasonDoc || ctx.tournament;

    const [team, auctionState, outgoingRaw, incomingRaw, existingPendingForOutgoing] = await Promise.all([
        attachSession(TeamModel.findOne({ ...ctx.scopeFilter, code: normalizedTeamCode }), session),
        attachSession(AuctionStateModel.findOne(ctx.scopeFilter), session),
        fetchPlayerWithOptionalPopulate(ctx, PlayerModel, outgoingPlayerId, session),
        fetchPlayerWithOptionalPopulate(ctx, PlayerModel, incomingPlayerId, session),
        attachSession(
            PlayerReplacementModel.findOne({
                seasonId: ctx.seasonId,
                outgoingPlayerId,
                status: 'PENDING'
            }),
            session
        )
    ]);

    assertReplacementPhaseAllowed(seasonDoc, auctionState);

    if (!team) {
        throw new PlayerReplacementError(`Team ${normalizedTeamCode} not found in this season.`, 404, 'TEAM_NOT_FOUND');
    }
    if (!outgoingRaw) {
        throw new PlayerReplacementError('Outgoing player not found in this season.', 404, 'OUTGOING_NOT_FOUND');
    }
    if (!incomingRaw) {
        throw new PlayerReplacementError('Incoming player not found in this season.', 404, 'INCOMING_NOT_FOUND');
    }

    const outgoingHydrated = ctx.isSeasonOne ? outgoingRaw : hydrateSeasonPlayer(outgoingRaw);
    const incomingHydrated = ctx.isSeasonOne ? incomingRaw : hydrateSeasonPlayer(incomingRaw);

    const ownedIds = new Set((team.playersBought || []).map((id) => idStr(id)));
    const outgoingOwner = normalizeTeamCode(outgoingRaw.soldToTeam);
    if (!ownedIds.has(idStr(outgoingRaw._id)) || outgoingOwner !== normalizedTeamCode) {
        throw new PlayerReplacementError(
            `${outgoingHydrated?.name || 'Outgoing player'} does not belong to ${normalizedTeamCode} in this season.`,
            400,
            'OUTGOING_NOT_OWNED'
        );
    }
    if (!['SOLD', 'RETAINED'].includes(outgoingRaw.status)) {
        throw new PlayerReplacementError(
            `${outgoingHydrated?.name || 'Outgoing player'} is not an active squad member (status: ${outgoingRaw.status}).`,
            400,
            'OUTGOING_INELIGIBLE'
        );
    }
    if (existingPendingForOutgoing) {
        throw new PlayerReplacementError(
            `${outgoingHydrated?.name || 'Outgoing player'} already has a pending replacement scheduled for Week ${existingPendingForOutgoing.effectiveWeek}.`,
            409,
            'OUTGOING_PENDING_REPLACEMENT'
        );
    }

    if (auctionState?.rtmState?.active) {
        const rtmPid = idStr(auctionState.rtmState.playerId);
        if (rtmPid === idStr(outgoingRaw._id) || rtmPid === idStr(incomingRaw._id)) {
            throw new PlayerReplacementError(
                'Player is currently locked by an active RTM decision.',
                409,
                'PLAYER_RTM_LOCKED'
            );
        }
    }

    if (incomingRaw.status === 'REPLACED') {
        throw new PlayerReplacementError(
            `${incomingHydrated?.name || 'Incoming player'} was already replaced in this season and cannot be reacquired.`,
            400,
            'INCOMING_REPLACED'
        );
    }
    if (!['AVAILABLE', 'UNSOLD'].includes(incomingRaw.status) || incomingRaw.soldToTeam || incomingRaw.isRetained) {
        throw new PlayerReplacementError(
            `${incomingHydrated?.name || 'Incoming player'} is not available for replacement (status: ${incomingRaw.status}).`,
            400,
            'INCOMING_UNAVAILABLE'
        );
    }
    if (incomingRaw.reservedForReplacementId) {
        throw new PlayerReplacementError(
            `${incomingHydrated?.name || 'Incoming player'} is already reserved for another pending replacement.`,
            409,
            'INCOMING_RESERVED'
        );
    }

    const pendingTrade = await hasPendingTradeConflict(ctx, [outgoingRaw._id, incomingRaw._id], session);
    if (pendingTrade) {
        throw new PlayerReplacementError(
            'One or both selected players are involved in a pending trade proposal. Resolve or cancel the trade first.',
            409,
            'PENDING_TRADE_CONFLICT'
        );
    }

    const limits = resolveAcquisitionConfig(ctx, auctionState);
    const counts = await resolveAuthoritativeTeamCounts(ctx, PlayerModel, team, session);
    const outgoingIsOverseas = resolveAuthoritativePlayerOverseas(ctx, outgoingRaw, outgoingHydrated);
    const incomingIsOverseas = resolveAuthoritativePlayerOverseas(ctx, incomingRaw, incomingHydrated);

    const projectedSquadSize = counts.squadSize; // 1-for-1 replacement keeps squad count identical
    const projectedOverseasCount =
        counts.overseasCount - (outgoingIsOverseas ? 1 : 0) + (incomingIsOverseas ? 1 : 0);

    const blockers = [];
    if (projectedSquadSize > limits.maxSquadSize) {
        blockers.push(
            `Squad size (${projectedSquadSize}) exceeds maximum allowed (${limits.maxSquadSize}).`
        );
    }
    if (projectedOverseasCount > limits.maxOverseas) {
        blockers.push(
            `Overseas count would become ${projectedOverseasCount}, exceeding maximum allowed (${limits.maxOverseas}).`
        );
    }

    const effective = resolveEffectiveScoringPeriod(seasonDoc);
    const fixtures = await loadSeasonFixturesSafe(seasonDoc, deps);
    const historicalContribution = computePlayerContributionForTeam(team, seasonDoc, outgoingRaw, fixtures);
    const incomingPreJoinPoints = computePlayerPreJoinPoints(
        incomingRaw,
        effective.effectiveWeek,
        seasonDoc,
        fixtures
    );

    const wasCaptain = idStr(team.captain) === idStr(outgoingRaw._id);
    const wasViceCaptain = idStr(team.viceCaptain) === idStr(outgoingRaw._id);

    return {
        team,
        auctionState,
        seasonDoc,
        outgoingRaw,
        incomingRaw,
        outgoingHydrated,
        incomingHydrated,
        outgoingIsOverseas,
        incomingIsOverseas,
        limits,
        counts,
        projectedSquadSize,
        projectedOverseasCount,
        effective,
        historicalContribution,
        incomingPreJoinPoints,
        wasCaptain,
        wasViceCaptain,
        blockers
    };
}

/**
 * Lists eligible AVAILABLE / UNSOLD replacement candidates strictly within the season.
 */
export async function listEligibleReplacementPlayers(seasonId, filters = {}, deps = {}) {
    const ctx = await (deps.getSeasonContext || getSeasonContext)(seasonId);
    const { Player: PlayerModel } = ctx.models;

    let query = PlayerModel.find({
        ...ctx.scopeFilter,
        status: { $in: ['AVAILABLE', 'UNSOLD'] },
        soldToTeam: null,
        isRetained: { $ne: true },
        reservedForReplacementId: null
    });

    if (!ctx.isSeasonOne && query && typeof query.populate === 'function') {
        query = query.populate(SEASON_PLAYER_POPULATE);
    }
    const rawDocs = await query.lean();

    const search = String(filters.search || '').trim().toLowerCase();
    const roleFilter = String(filters.role || '').trim().toLowerCase();
    const originFilter = String(filters.origin || '').trim().toUpperCase();

    const players = rawDocs
        .map((doc) => {
            const h = ctx.isSeasonOne ? doc : hydrateSeasonPlayer(doc);
            const isOverseas = resolveAuthoritativePlayerOverseas(ctx, doc, h);
            const pmp = Array.isArray(doc.perMatchPoints) ? doc.perMatchPoints : [];
            const currentSeasonPoints = roundPoints(
                pmp.length > 0
                    ? pmp.reduce((s, m) => s + (m.total || 0), 0)
                    : Number(doc.points?.total || 0)
            );
            return {
                _id: String(doc._id),
                name: h?.name || doc.name,
                role: h?.role || doc.role || null,
                country: h?.country || doc.country || null,
                img: h?.img || doc.img || null,
                basePrice: h?.basePrice ?? doc.basePrice ?? null,
                status: doc.status,
                isOverseas,
                origin: isOverseas ? 'OVERSEAS' : 'INDIAN',
                currentSeasonPoints,
                matchesPlayed: pmp.length
            };
        })
        .filter((p) => {
            if (search && !String(p.name || '').toLowerCase().includes(search)) return false;
            if (roleFilter && roleFilter !== 'all' && String(p.role || '').toLowerCase() !== roleFilter) return false;
            if (originFilter && originFilter !== 'ALL' && p.origin !== originFilter) return false;
            return true;
        })
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));

    return {
        seasonId: String(ctx.seasonId),
        players
    };
}

/**
 * Generates a read-only preview of a player replacement before execution.
 */
export async function previewPlayerReplacement(seasonId, teamCode, payload = {}, adminUser, deps = {}) {
    assertAdminActor(adminUser);
    const ctx = await (deps.getSeasonContext || getSeasonContext)(seasonId);
    const PlayerReplacementModel = deps.PlayerReplacement || PlayerReplacement;

    const data = await loadAndValidateReplacementInputs({
        ctx,
        teamCode,
        outgoingPlayerId: payload.outgoingPlayerId,
        incomingPlayerId: payload.incomingPlayerId,
        tournamentIdHint: payload.tournamentId || null,
        PlayerReplacementModel,
        deps
    });

    const warnings = [];
    if (data.effective.effectiveMode === 'NEXT_WEEK') {
        warnings.push(
            `Week ${data.effective.requestedDuringWeek} is currently locked or active. Replacement will be scheduled as PENDING and applied automatically before Week ${data.effective.effectiveWeek} locks.`
        );
    }
    if (data.wasCaptain) {
        warnings.push(
            `${data.outgoingHydrated?.name} is currently Captain. Replacing them will clear the Captain slot and require reassignment (never transferred automatically).`
        );
    }
    if (data.wasViceCaptain) {
        warnings.push(
            `${data.outgoingHydrated?.name} is currently Vice-Captain. Replacing them will clear the Vice-Captain slot and require reassignment (never transferred automatically).`
        );
    }
    if (data.incomingPreJoinPoints > 0) {
        warnings.push(
            `${data.incomingHydrated?.name} already has ${data.incomingPreJoinPoints} IPL points before joining. Those pre-join points will be excluded from this franchise's score.`
        );
    }

    return {
        canProceed: data.blockers.length === 0,
        blockers: data.blockers,
        warnings,
        tournamentId: ctx.parentTournamentId ? String(ctx.parentTournamentId) : null,
        tournamentName: ctx.parentTournament?.name || null,
        seasonId: String(ctx.seasonId),
        seasonName: data.seasonDoc?.seasonName || `Season ${ctx.season}`,
        seasonNumber: Number(ctx.season),
        teamCode: data.team.code,
        teamName: data.team.name,
        outgoingPlayer: {
            _id: String(data.outgoingRaw._id),
            name: data.outgoingHydrated?.name || data.outgoingRaw.name,
            role: data.outgoingHydrated?.role || data.outgoingRaw.role || null,
            isOverseas: data.outgoingIsOverseas,
            status: data.outgoingRaw.status,
            soldPrice: data.outgoingRaw.soldPrice ?? null,
            acquiredVia: data.outgoingRaw.acquiredVia || (data.outgoingRaw.isRetained ? 'RETENTION' : 'AUCTION')
        },
        incomingPlayer: {
            _id: String(data.incomingRaw._id),
            name: data.incomingHydrated?.name || data.incomingRaw.name,
            role: data.incomingHydrated?.role || data.incomingRaw.role || null,
            isOverseas: data.incomingIsOverseas,
            status: data.incomingRaw.status,
            basePrice: data.incomingHydrated?.basePrice ?? data.incomingRaw.basePrice ?? null
        },
        effectiveMode: data.effective.effectiveMode,
        requestedDuringWeek: data.effective.requestedDuringWeek,
        effectiveWeek: data.effective.effectiveWeek,
        purseImpact: 0,
        currentPurse: Number(data.team.remainingPurse || 0),
        projectedPurse: Number(data.team.remainingPurse || 0),
        squadPreview: {
            current: data.counts.squadSize,
            projected: data.projectedSquadSize,
            max: data.limits.maxSquadSize
        },
        overseasPreview: {
            current: data.counts.overseasCount,
            projected: data.projectedOverseasCount,
            max: data.limits.maxOverseas
        },
        historicalContributionPreserved: data.historicalContribution,
        incomingPreJoinPoints: data.incomingPreJoinPoints,
        wasCaptain: data.wasCaptain,
        wasViceCaptain: data.wasViceCaptain,
        requiresLineupReview: true,
        resetGeneration: Number(data.seasonDoc?.resetGeneration || 0)
    };
}

function buildLineupReviewReason(outgoingName, incomingName, wasCaptain, wasViceCaptain) {
    const extras = [];
    if (wasCaptain) extras.push('Captain slot cleared — reassignment required');
    if (wasViceCaptain) extras.push('Vice-Captain slot cleared — reassignment required');
    const suffix = extras.length > 0 ? ` (${extras.join('; ')}).` : '.';
    return `${outgoingName} replaced by ${incomingName}. Incoming player added to bench — please review Playing XI${suffix}`;
}

function emitReplacementEvent(io, seasonId, eventName, payload) {
    if (!io || !seasonId) return;
    io.to(`season:${seasonId}`).emit(eventName, payload);
}

/**
 * Executes an atomic, idempotent, transaction-backed player replacement (IMMEDIATE or scheduled PENDING).
 */
export async function executePlayerReplacement(seasonId, teamCode, payload = {}, adminUser, deps = {}) {
    assertAdminActor(adminUser);

    const mongooseLib = deps.mongoose || mongoose;
    const PlayerReplacementModel = deps.PlayerReplacement || PlayerReplacement;
    const SeasonModel = deps.Season || Season;
    const io = deps.io || null;

    const operationId = normalizeOperationId(payload.operationId);
    const reason = validateReason(payload.reason);
    const ctx = await (deps.getSeasonContext || getSeasonContext)(seasonId);
    validateTournamentScopeHint(ctx, payload.tournamentId || null);

    // Ensure critical uniqueness/idempotency indexes exist before mutating
    if (deps.skipIndexVerification !== true) {
        await verifyPlayerReplacementIndexes(PlayerReplacementModel);
    }

    // Idempotency fast-path: return existing record without mutating anything
    const existingByOp = await PlayerReplacementModel.findOne({
        seasonId: ctx.seasonId,
        operationId
    }).lean();
    if (existingByOp) {
        return {
            success: true,
            idempotentReplay: true,
            replacement: existingByOp
        };
    }

    const session = await mongooseLib.startSession();
    let createdDoc = null;
    let eventName = null;
    let eventPayload = null;

    try {
        await session.withTransaction(async () => {
            // Re-read authoritative season state inside transaction
            const freshSeasonDoc = await attachSession(SeasonModel.findById(ctx.seasonId), session);
            if (!freshSeasonDoc) {
                throw new PlayerReplacementError('Season not found.', 404, 'SEASON_NOT_FOUND');
            }
            if (
                payload.expectedResetGeneration !== undefined &&
                payload.expectedResetGeneration !== null &&
                Number(payload.expectedResetGeneration) !== Number(freshSeasonDoc.resetGeneration || 0)
            ) {
                throw new PlayerReplacementError(
                    'Season was reset since this replacement was previewed. Please refresh and try again.',
                    409,
                    'RESET_GENERATION_MISMATCH'
                );
            }

            const txCtx = {
                ...ctx,
                seasonDoc: freshSeasonDoc,
                tournament: freshSeasonDoc
            };

            const data = await loadAndValidateReplacementInputs({
                ctx: txCtx,
                teamCode,
                outgoingPlayerId: payload.outgoingPlayerId,
                incomingPlayerId: payload.incomingPlayerId,
                tournamentIdHint: payload.tournamentId || null,
                session,
                PlayerReplacementModel,
                deps
            });

            if (data.blockers.length > 0) {
                throw new PlayerReplacementError(
                    data.blockers[0],
                    400,
                    'LIMIT_EXCEEDED',
                    { blockers: data.blockers }
                );
            }

            const now = new Date();
            const { team, outgoingRaw, incomingRaw, outgoingHydrated, incomingHydrated } = data;
            const outgoingName = outgoingHydrated?.name || outgoingRaw.name;
            const incomingName = incomingHydrated?.name || incomingRaw.name;
            const normCode = team.code;
            const PlayerModel = txCtx.models.Player;
            const TeamModel = txCtx.models.Team;
            const currentResetGen = Number(freshSeasonDoc.resetGeneration || 0);

            const beforeSnapshot = {
                remainingPurse: Number(team.remainingPurse || 0),
                squadSize: data.counts.squadSize,
                overseasCount: data.counts.overseasCount,
                outgoingStatus: outgoingRaw.status,
                incomingStatus: incomingRaw.status,
                captainId: team.captain || null,
                viceCaptainId: team.viceCaptain || null
            };

            if (data.effective.effectiveMode === 'NEXT_WEEK') {
                // Schedule as PENDING and reserve incoming player without touching locked lineup/ownership
                const [replacement] = await PlayerReplacementModel.create(
                    [
                        {
                            operationId,
                            tournamentId: txCtx.parentTournamentId || freshSeasonDoc.tournamentId || ctx.seasonId,
                            seasonId: ctx.seasonId,
                            seasonNumber: Number(txCtx.season || 1),
                            usesLegacyCollections: Boolean(txCtx.isSeasonOne),
                            teamId: team._id,
                            teamCode: normCode,
                            outgoingPlayerId: outgoingRaw._id,
                            outgoingPlayerName: outgoingName,
                            outgoingPlayerRole: outgoingHydrated?.role || outgoingRaw.role || null,
                            outgoingPlayerIsOverseas: data.outgoingIsOverseas,
                            outgoingOriginalPrice: outgoingRaw.soldPrice ?? null,
                            outgoingAcquiredVia:
                                outgoingRaw.acquiredVia || (outgoingRaw.isRetained ? 'RETENTION' : 'AUCTION'),
                            incomingPlayerId: incomingRaw._id,
                            incomingPlayerName: incomingName,
                            incomingPlayerRole: incomingHydrated?.role || incomingRaw.role || null,
                            incomingPlayerIsOverseas: data.incomingIsOverseas,
                            incomingBasePrice: incomingHydrated?.basePrice ?? incomingRaw.basePrice ?? null,
                            incomingPreviousStatus: incomingRaw.status,
                            reason,
                            status: 'PENDING',
                            effectiveMode: 'NEXT_WEEK',
                            effectiveWeek: data.effective.effectiveWeek,
                            requestedDuringWeek: data.effective.requestedDuringWeek,
                            historicalContributionPreserved: data.historicalContribution,
                            incomingPreJoinPoints: data.incomingPreJoinPoints,
                            wasCaptain: data.wasCaptain,
                            wasViceCaptain: data.wasViceCaptain,
                            requiresLineupReview: true,
                            purseImpact: 0,
                            beforeSnapshot,
                            afterSnapshot: beforeSnapshot,
                            adminId: adminUser.userId,
                            resetGeneration: currentResetGen
                        }
                    ],
                    { session }
                );

                const reservedIncoming = await PlayerModel.findOneAndUpdate(
                    {
                        ...txCtx.scopeFilter,
                        _id: incomingRaw._id,
                        status: { $in: ['AVAILABLE', 'UNSOLD'] },
                        soldToTeam: null,
                        reservedForReplacementId: null
                    },
                    {
                        $set: {
                            reservedForReplacementId: replacement._id,
                            reservedForTeam: normCode
                        }
                    },
                    { new: true, session }
                );

                if (!reservedIncoming) {
                    throw new PlayerReplacementError(
                        'Incoming player is no longer available to reserve.',
                        409,
                        'CONCURRENT_CLAIM'
                    );
                }

                await SeasonModel.findByIdAndUpdate(
                    ctx.seasonId,
                    {
                        $push: {
                            auditLog: {
                                adminId: adminUser.userId,
                                operation: 'REPLACE_PLAYER_SCHEDULED',
                                reason,
                                affectedCollection: 'PlayerReplacement',
                                affectedIds: [String(replacement._id), String(outgoingRaw._id), String(incomingRaw._id)],
                                before: { teamCode: normCode, outgoingName, incomingName, status: 'ACTIVE' },
                                after: {
                                    operationId,
                                    status: 'PENDING',
                                    effectiveWeek: data.effective.effectiveWeek,
                                    historicalContributionPreserved: data.historicalContribution.total,
                                    incomingPreJoinPoints: data.incomingPreJoinPoints
                                },
                                timestamp: now
                            }
                        }
                    },
                    { session }
                );

                createdDoc = replacement.toObject ? replacement.toObject() : replacement;
                eventName = 'replacement:scheduled';
                eventPayload = {
                    seasonId: String(ctx.seasonId),
                    teamCode: normCode,
                    replacementId: String(replacement._id),
                    outgoingPlayerId: String(outgoingRaw._id),
                    outgoingPlayerName: outgoingName,
                    incomingPlayerId: String(incomingRaw._id),
                    incomingPlayerName: incomingName,
                    effectiveWeek: data.effective.effectiveWeek,
                    status: 'PENDING'
                };
            } else {
                // IMMEDIATE application
                const updatedOutgoing = await PlayerModel.findOneAndUpdate(
                    {
                        ...txCtx.scopeFilter,
                        _id: outgoingRaw._id,
                        soldToTeam: normCode,
                        status: { $in: ['SOLD', 'RETAINED'] }
                    },
                    {
                        $set: {
                            status: 'REPLACED',
                            isInPlaying11: false,
                            isCaptain: false,
                            isViceCaptain: false,
                            replacedAt: now,
                            replacedByPlayerId: incomingRaw._id,
                            replacedForTeam: normCode,
                            replacementOperationId: operationId
                        }
                    },
                    { new: true, session }
                );

                if (!updatedOutgoing) {
                    throw new PlayerReplacementError(
                        'Outgoing player ownership changed concurrently. Replacement aborted.',
                        409,
                        'CONCURRENT_OUTGOING_CHANGE'
                    );
                }

                const updatedIncoming = await PlayerModel.findOneAndUpdate(
                    {
                        ...txCtx.scopeFilter,
                        _id: incomingRaw._id,
                        status: { $in: ['AVAILABLE', 'UNSOLD'] },
                        soldToTeam: null,
                        reservedForReplacementId: null
                    },
                    {
                        $set: {
                            status: 'SOLD',
                            soldToTeam: normCode,
                            soldPrice: 0,
                            acquiredVia: 'REPLACEMENT',
                            isInPlaying11: false,
                            isCaptain: false,
                            isViceCaptain: false,
                            replacementOperationId: operationId,
                            replacementEffectiveWeek: data.effective.effectiveWeek,
                            reservedForReplacementId: null,
                            reservedForTeam: null
                        }
                    },
                    { new: true, session }
                );

                if (!updatedIncoming) {
                    throw new PlayerReplacementError(
                        'Incoming player is no longer available. Replacement aborted.',
                        409,
                        'CONCURRENT_INCOMING_CLAIM'
                    );
                }

                const newPlayersBought = (team.playersBought || [])
                    .filter((pid) => idStr(pid) !== idStr(outgoingRaw._id))
                    .concat(incomingRaw._id);
                const newPlaying11 = (team.playing11 || []).filter(
                    (pid) => idStr(pid) !== idStr(outgoingRaw._id)
                );
                const nextCaptain = data.wasCaptain ? null : team.captain;
                const nextViceCaptain = data.wasViceCaptain ? null : team.viceCaptain;

                const teamUpdate = {
                    playersBought: newPlayersBought,
                    playing11: newPlaying11,
                    captain: nextCaptain,
                    viceCaptain: nextViceCaptain,
                    squadSize: data.projectedSquadSize,
                    overseasCount: data.projectedOverseasCount,
                    lineupReviewRequired: true,
                    lineupReviewReason: buildLineupReviewReason(
                        outgoingName,
                        incomingName,
                        data.wasCaptain,
                        data.wasViceCaptain
                    )
                };
                if (data.wasCaptain) teamUpdate.captainReassignmentRequired = true;
                if (data.wasViceCaptain) teamUpdate.viceCaptainReassignmentRequired = true;

                await TeamModel.findOneAndUpdate(
                    { ...txCtx.scopeFilter, _id: team._id },
                    { $set: teamUpdate },
                    { session }
                );

                const afterSnapshot = {
                    remainingPurse: Number(team.remainingPurse || 0),
                    squadSize: data.projectedSquadSize,
                    overseasCount: data.projectedOverseasCount,
                    outgoingStatus: 'REPLACED',
                    incomingStatus: 'SOLD',
                    captainId: nextCaptain || null,
                    viceCaptainId: nextViceCaptain || null
                };

                const [replacement] = await PlayerReplacementModel.create(
                    [
                        {
                            operationId,
                            tournamentId: txCtx.parentTournamentId || freshSeasonDoc.tournamentId || ctx.seasonId,
                            seasonId: ctx.seasonId,
                            seasonNumber: Number(txCtx.season || 1),
                            usesLegacyCollections: Boolean(txCtx.isSeasonOne),
                            teamId: team._id,
                            teamCode: normCode,
                            outgoingPlayerId: outgoingRaw._id,
                            outgoingPlayerName: outgoingName,
                            outgoingPlayerRole: outgoingHydrated?.role || outgoingRaw.role || null,
                            outgoingPlayerIsOverseas: data.outgoingIsOverseas,
                            outgoingOriginalPrice: outgoingRaw.soldPrice ?? null,
                            outgoingAcquiredVia:
                                outgoingRaw.acquiredVia || (outgoingRaw.isRetained ? 'RETENTION' : 'AUCTION'),
                            incomingPlayerId: incomingRaw._id,
                            incomingPlayerName: incomingName,
                            incomingPlayerRole: incomingHydrated?.role || incomingRaw.role || null,
                            incomingPlayerIsOverseas: data.incomingIsOverseas,
                            incomingBasePrice: incomingHydrated?.basePrice ?? incomingRaw.basePrice ?? null,
                            incomingPreviousStatus: incomingRaw.status,
                            reason,
                            status: 'APPLIED',
                            effectiveMode: 'IMMEDIATE',
                            effectiveWeek: data.effective.effectiveWeek,
                            requestedDuringWeek: data.effective.requestedDuringWeek,
                            historicalContributionPreserved: data.historicalContribution,
                            incomingPreJoinPoints: data.incomingPreJoinPoints,
                            wasCaptain: data.wasCaptain,
                            wasViceCaptain: data.wasViceCaptain,
                            requiresLineupReview: true,
                            purseImpact: 0,
                            beforeSnapshot,
                            afterSnapshot,
                            adminId: adminUser.userId,
                            resetGeneration: currentResetGen,
                            appliedAt: now
                        }
                    ],
                    { session }
                );

                await SeasonModel.findByIdAndUpdate(
                    ctx.seasonId,
                    {
                        $push: {
                            auditLog: {
                                adminId: adminUser.userId,
                                operation: 'REPLACE_PLAYER_APPLIED',
                                reason,
                                affectedCollection: 'PlayerReplacement',
                                affectedIds: [String(replacement._id), String(outgoingRaw._id), String(incomingRaw._id)],
                                before: beforeSnapshot,
                                after: {
                                    ...afterSnapshot,
                                    operationId,
                                    teamCode: normCode,
                                    outgoingName,
                                    incomingName,
                                    effectiveWeek: data.effective.effectiveWeek,
                                    historicalContributionPreserved: data.historicalContribution.total,
                                    incomingPreJoinPoints: data.incomingPreJoinPoints
                                },
                                timestamp: now
                            }
                        }
                    },
                    { session }
                );

                createdDoc = replacement.toObject ? replacement.toObject() : replacement;
                eventName = 'replacement:applied';
                eventPayload = {
                    seasonId: String(ctx.seasonId),
                    teamCode: normCode,
                    replacementId: String(replacement._id),
                    outgoingPlayerId: String(outgoingRaw._id),
                    outgoingPlayerName: outgoingName,
                    incomingPlayerId: String(incomingRaw._id),
                    incomingPlayerName: incomingName,
                    effectiveWeek: data.effective.effectiveWeek,
                    wasCaptain: data.wasCaptain,
                    wasViceCaptain: data.wasViceCaptain,
                    status: 'APPLIED'
                };
            }
        });
    } catch (err) {
        if (err?.code === 11000) {
            const existing = await PlayerReplacementModel.findOne({
                seasonId: ctx.seasonId,
                operationId
            }).lean();
            if (existing) {
                return { success: true, idempotentReplay: true, replacement: existing };
            }
            throw new PlayerReplacementError(
                'A conflicting replacement already exists for the selected outgoing or incoming player.',
                409,
                'DUPLICATE_REPLACEMENT'
            );
        }
        if (isTransactionUnsupportedError(err)) {
            throw new PlayerReplacementError(
                'MongoDB replica set transactions are required for atomic player replacements.',
                503,
                'TRANSACTIONS_UNSUPPORTED'
            );
        }
        throw err;
    } finally {
        await session.endSession();
    }

    if (eventName && eventPayload) {
        emitReplacementEvent(io, ctx.seasonId, eventName, eventPayload);
    }

    return {
        success: true,
        idempotentReplay: false,
        replacement: createdDoc
    };
}

/**
 * Safely marks a pending replacement FAILED and releases its incoming reservation without altering team ownership.
 */
async function failPendingReplacementInSession({
    txCtx,
    replacementDoc,
    reason,
    session,
    PlayerReplacementModel,
    SeasonModel,
    now
}) {
    await txCtx.models.Player.findOneAndUpdate(
        {
            ...txCtx.scopeFilter,
            _id: replacementDoc.incomingPlayerId,
            reservedForReplacementId: replacementDoc._id
        },
        {
            $set: {
                reservedForReplacementId: null,
                reservedForTeam: null
            }
        },
        { session }
    );

    const updated = await PlayerReplacementModel.findOneAndUpdate(
        { _id: replacementDoc._id, status: 'PENDING' },
        {
            $set: {
                status: 'FAILED',
                failedAt: now,
                failureReason: reason
            }
        },
        { new: true, session }
    );

    await SeasonModel.findByIdAndUpdate(
        txCtx.seasonId,
        {
            $push: {
                auditLog: {
                    adminId: replacementDoc.adminId,
                    operation: 'REPLACE_PLAYER_FAILED',
                    reason,
                    affectedCollection: 'PlayerReplacement',
                    affectedIds: [String(replacementDoc._id)],
                    before: { status: 'PENDING', teamCode: replacementDoc.teamCode },
                    after: { status: 'FAILED', failureReason: reason },
                    timestamp: now
                }
            }
        },
        { session }
    );

    return updated;
}

/**
 * Revalidates and atomically applies all due PENDING replacements for a season
 * (effectiveWeek <= targetWeek). Called inside weekManager.startNewWeek() BEFORE
 * freezing the new week's playing11History snapshots, and safely on backend startup
 * for seasons whose target week is already open and unlocked.
 */
export async function activateDuePendingReplacements(seasonId, options = {}, deps = {}) {
    const mongooseLib = deps.mongoose || mongoose;
    const PlayerReplacementModel = deps.PlayerReplacement || PlayerReplacement;
    const SeasonModel = deps.Season || Season;
    const io = options.io || deps.io || null;

    const ctx = await (deps.getSeasonContext || getSeasonContext)(seasonId);
    const seasonDoc = ctx.seasonDoc || ctx.tournament;
    const targetWeek = Number(options.targetWeek ?? seasonDoc?.currentWeek ?? 1);
    const requireValidLineupForLock = Boolean(options.requireValidLineupForLock);

    const pendingDocs = await PlayerReplacementModel.find({
        seasonId: ctx.seasonId,
        status: 'PENDING',
        effectiveWeek: { $lte: targetWeek }
    })
        .sort({ createdAt: 1 })
        .lean();

    if (pendingDocs.length === 0) {
        return { applied: [], failed: [], deferred: [] };
    }

    const applied = [];
    const failed = [];
    const deferred = [];

    for (const pending of pendingDocs) {
        const session = await mongooseLib.startSession();
        let outcome = null;

        try {
            await session.withTransaction(async () => {
                const freshSeason = await attachSession(SeasonModel.findById(ctx.seasonId), session);
                const now = new Date();
                const txCtx = { ...ctx, seasonDoc: freshSeason, tournament: freshSeason };

                if (!freshSeason || isSeasonReadOnlyOrClosed(freshSeason) || freshSeason.resetInProgress) {
                    const f = await failPendingReplacementInSession({
                        txCtx,
                        replacementDoc: pending,
                        reason: 'Season is closed, archived, ended, or resetting.',
                        session,
                        PlayerReplacementModel,
                        SeasonModel,
                        now
                    });
                    outcome = { type: 'failed', doc: f };
                    return;
                }

                if (Number(pending.resetGeneration || 0) !== Number(freshSeason.resetGeneration || 0)) {
                    const f = await failPendingReplacementInSession({
                        txCtx,
                        replacementDoc: pending,
                        reason: 'Season was reset after this replacement was scheduled.',
                        session,
                        PlayerReplacementModel,
                        SeasonModel,
                        now
                    });
                    outcome = { type: 'failed', doc: f };
                    return;
                }

                const { Team: TeamModel, Player: PlayerModel, AuctionState: AuctionStateModel } = txCtx.models;
                const [team, auctionState, outgoingRaw, incomingRaw, pendingTrade] = await Promise.all([
                    attachSession(TeamModel.findOne({ ...txCtx.scopeFilter, code: pending.teamCode }), session),
                    attachSession(AuctionStateModel.findOne(txCtx.scopeFilter), session),
                    fetchPlayerWithOptionalPopulate(txCtx, PlayerModel, pending.outgoingPlayerId, session),
                    fetchPlayerWithOptionalPopulate(txCtx, PlayerModel, pending.incomingPlayerId, session),
                    hasPendingTradeConflict(
                        txCtx,
                        [pending.outgoingPlayerId, pending.incomingPlayerId],
                        session
                    )
                ]);

                const failureReasons = [];
                if (!team) failureReasons.push(`Team ${pending.teamCode} no longer exists.`);
                if (!outgoingRaw) failureReasons.push('Outgoing player record missing.');
                if (!incomingRaw) failureReasons.push('Incoming player record missing.');
                if (pendingTrade) failureReasons.push('Conflicting pending trade involves one of the players.');

                if (team && outgoingRaw) {
                    const ownedSet = new Set((team.playersBought || []).map((p) => idStr(p)));
                    if (
                        !ownedSet.has(idStr(outgoingRaw._id)) ||
                        normalizeTeamCode(outgoingRaw.soldToTeam) !== pending.teamCode ||
                        !['SOLD', 'RETAINED'].includes(outgoingRaw.status)
                    ) {
                        failureReasons.push('Outgoing player is no longer owned as an active member of this franchise.');
                    }
                }

                if (incomingRaw) {
                    if (
                        !['AVAILABLE', 'UNSOLD'].includes(incomingRaw.status) ||
                        incomingRaw.soldToTeam ||
                        String(incomingRaw.reservedForReplacementId || '') !== String(pending._id)
                    ) {
                        failureReasons.push('Incoming player reservation is no longer valid.');
                    }
                }

                if (failureReasons.length === 0) {
                    const limits = resolveAcquisitionConfig(txCtx, auctionState);
                    const counts = await resolveAuthoritativeTeamCounts(txCtx, PlayerModel, team, session);
                    const outHydrated = txCtx.isSeasonOne ? outgoingRaw : hydrateSeasonPlayer(outgoingRaw);
                    const inHydrated = txCtx.isSeasonOne ? incomingRaw : hydrateSeasonPlayer(incomingRaw);
                    const outOS = resolveAuthoritativePlayerOverseas(txCtx, outgoingRaw, outHydrated);
                    const inOS = resolveAuthoritativePlayerOverseas(txCtx, incomingRaw, inHydrated);
                    const projectedOS = counts.overseasCount - (outOS ? 1 : 0) + (inOS ? 1 : 0);

                    if (counts.squadSize > limits.maxSquadSize) {
                        failureReasons.push(`Squad size exceeds maximum (${limits.maxSquadSize}).`);
                    }
                    if (projectedOS > limits.maxOverseas) {
                        failureReasons.push(`Overseas limit would be exceeded (${projectedOS}/${limits.maxOverseas}).`);
                    }

                    if (failureReasons.length === 0) {
                        const fixtures = await loadSeasonFixturesSafe(freshSeason, deps);
                        const finalContribution = computePlayerContributionForTeam(
                            team,
                            freshSeason,
                            outgoingRaw,
                            fixtures
                        );
                        const finalPreJoin = computePlayerPreJoinPoints(
                            incomingRaw,
                            pending.effectiveWeek,
                            freshSeason,
                            fixtures
                        );
                        const wasCaptain = idStr(team.captain) === idStr(outgoingRaw._id);
                        const wasViceCaptain = idStr(team.viceCaptain) === idStr(outgoingRaw._id);
                        const currentXi = Array.isArray(team.playing11) ? team.playing11 : [];
                        const outgoingInXi = currentXi.some((pid) => idStr(pid) === idStr(outgoingRaw._id));

                        // Week-lock safety: NEVER freeze a broken/invalid XI (< 11 players or missing C/VC).
                        // Defer cleanly to next week while preserving reservation and flagging owner review.
                        if (
                            requireValidLineupForLock &&
                            currentXi.length >= 11 &&
                            (outgoingInXi || wasCaptain || wasViceCaptain)
                        ) {
                            const nextWeek = targetWeek + 1;
                            const deferReasonParts = [];
                            if (outgoingInXi) deferReasonParts.push(`removing ${pending.outgoingPlayerName} would leave Playing XI with ${currentXi.length - 1} players`);
                            if (wasCaptain) deferReasonParts.push(`${pending.outgoingPlayerName} is currently Captain`);
                            if (wasViceCaptain) deferReasonParts.push(`${pending.outgoingPlayerName} is currently Vice-Captain`);
                            const deferReason = `Deferred from Week ${targetWeek} to Week ${nextWeek}: ${deferReasonParts.join('; ')}. Update Playing XI before Week ${nextWeek} locks.`;

                            const deferredDoc = await PlayerReplacementModel.findOneAndUpdate(
                                { _id: pending._id, status: 'PENDING' },
                                {
                                    $set: {
                                        effectiveWeek: nextWeek,
                                        deferredFromWeek: targetWeek,
                                        deferredReason: deferReason
                                    }
                                },
                                { new: true, session }
                            );

                            await TeamModel.findOneAndUpdate(
                                { ...txCtx.scopeFilter, _id: team._id },
                                {
                                    $set: {
                                        lineupReviewRequired: true,
                                        lineupReviewReason: deferReason
                                    }
                                },
                                { session }
                            );

                            await SeasonModel.findByIdAndUpdate(
                                txCtx.seasonId,
                                {
                                    $push: {
                                        auditLog: {
                                            adminId: pending.adminId,
                                            operation: 'REPLACE_PLAYER_DEFERRED',
                                            reason: deferReason,
                                            affectedCollection: 'PlayerReplacement',
                                            affectedIds: [String(pending._id), String(outgoingRaw._id), String(incomingRaw._id)],
                                            before: { effectiveWeek: pending.effectiveWeek, teamCode: pending.teamCode },
                                            after: { effectiveWeek: nextWeek, status: 'PENDING', deferredReason: deferReason },
                                            timestamp: now
                                        }
                                    }
                                },
                                { session }
                            );

                            outcome = { type: 'deferred', doc: deferredDoc, deferReason };
                            return;
                        }

                        await PlayerModel.findOneAndUpdate(
                            {
                                ...txCtx.scopeFilter,
                                _id: outgoingRaw._id,
                                soldToTeam: pending.teamCode,
                                status: { $in: ['SOLD', 'RETAINED'] }
                            },
                            {
                                $set: {
                                    status: 'REPLACED',
                                    isInPlaying11: false,
                                    isCaptain: false,
                                    isViceCaptain: false,
                                    replacedAt: now,
                                    replacedByPlayerId: incomingRaw._id,
                                    replacedForTeam: pending.teamCode,
                                    replacementOperationId: pending.operationId
                                }
                            },
                            { session }
                        );

                        await PlayerModel.findOneAndUpdate(
                            {
                                ...txCtx.scopeFilter,
                                _id: incomingRaw._id,
                                status: { $in: ['AVAILABLE', 'UNSOLD'] },
                                reservedForReplacementId: pending._id
                            },
                            {
                                $set: {
                                    status: 'SOLD',
                                    soldToTeam: pending.teamCode,
                                    soldPrice: 0,
                                    acquiredVia: 'REPLACEMENT',
                                    isInPlaying11: false,
                                    isCaptain: false,
                                    isViceCaptain: false,
                                    replacementOperationId: pending.operationId,
                                    replacementEffectiveWeek: pending.effectiveWeek,
                                    reservedForReplacementId: null,
                                    reservedForTeam: null
                                }
                            },
                            { session }
                        );

                        const newPlayersBought = (team.playersBought || [])
                            .filter((pid) => idStr(pid) !== idStr(outgoingRaw._id))
                            .concat(incomingRaw._id);
                        const newPlaying11 = (team.playing11 || []).filter(
                            (pid) => idStr(pid) !== idStr(outgoingRaw._id)
                        );
                        const nextCaptain = wasCaptain ? null : team.captain;
                        const nextViceCaptain = wasViceCaptain ? null : team.viceCaptain;

                        const teamUpdate = {
                            playersBought: newPlayersBought,
                            playing11: newPlaying11,
                            captain: nextCaptain,
                            viceCaptain: nextViceCaptain,
                            squadSize: counts.squadSize,
                            overseasCount: projectedOS,
                            lineupReviewRequired: true,
                            lineupReviewReason: buildLineupReviewReason(
                                pending.outgoingPlayerName,
                                pending.incomingPlayerName,
                                wasCaptain,
                                wasViceCaptain
                            )
                        };
                        if (wasCaptain) teamUpdate.captainReassignmentRequired = true;
                        if (wasViceCaptain) teamUpdate.viceCaptainReassignmentRequired = true;

                        await TeamModel.findOneAndUpdate(
                            { ...txCtx.scopeFilter, _id: team._id },
                            { $set: teamUpdate },
                            { session }
                        );

                        const afterSnapshot = {
                            remainingPurse: Number(team.remainingPurse || 0),
                            squadSize: counts.squadSize,
                            overseasCount: projectedOS,
                            outgoingStatus: 'REPLACED',
                            incomingStatus: 'SOLD',
                            captainId: nextCaptain || null,
                            viceCaptainId: nextViceCaptain || null
                        };

                        const appliedDoc = await PlayerReplacementModel.findOneAndUpdate(
                            { _id: pending._id, status: 'PENDING' },
                            {
                                $set: {
                                    status: 'APPLIED',
                                    appliedAt: now,
                                    historicalContributionPreserved: finalContribution,
                                    incomingPreJoinPoints: finalPreJoin,
                                    wasCaptain,
                                    wasViceCaptain,
                                    afterSnapshot
                                }
                            },
                            { new: true, session }
                        );

                        await SeasonModel.findByIdAndUpdate(
                            txCtx.seasonId,
                            {
                                $push: {
                                    auditLog: {
                                        adminId: pending.adminId,
                                        operation: 'REPLACE_PLAYER_APPLIED',
                                        reason: `Scheduled replacement activated for Week ${pending.effectiveWeek}: ${pending.reason}`,
                                        affectedCollection: 'PlayerReplacement',
                                        affectedIds: [String(pending._id), String(outgoingRaw._id), String(incomingRaw._id)],
                                        before: pending.beforeSnapshot,
                                        after: {
                                            ...afterSnapshot,
                                            operationId: pending.operationId,
                                            effectiveWeek: pending.effectiveWeek,
                                            historicalContributionPreserved: finalContribution.total,
                                            incomingPreJoinPoints: finalPreJoin
                                        },
                                        timestamp: now
                                    }
                                }
                            },
                            { session }
                        );

                        outcome = { type: 'applied', doc: appliedDoc };
                        return;
                    }
                }

                const failedDoc = await failPendingReplacementInSession({
                    txCtx,
                    replacementDoc: pending,
                    reason: failureReasons.join(' '),
                    session,
                    PlayerReplacementModel,
                    SeasonModel,
                    now
                });
                outcome = { type: 'failed', doc: failedDoc };
            });
        } catch (err) {
            console.error('[PlayerReplacement] Failed to activate pending replacement:', pending._id, err.message);
            outcome = { type: 'error', error: err.message };
        } finally {
            await session.endSession();
        }

        if (outcome?.type === 'applied' && outcome.doc) {
            applied.push(outcome.doc);
            emitReplacementEvent(io, ctx.seasonId, 'replacement:applied', {
                seasonId: String(ctx.seasonId),
                teamCode: pending.teamCode,
                replacementId: String(pending._id),
                outgoingPlayerId: String(pending.outgoingPlayerId),
                outgoingPlayerName: pending.outgoingPlayerName,
                incomingPlayerId: String(pending.incomingPlayerId),
                incomingPlayerName: pending.incomingPlayerName,
                effectiveWeek: pending.effectiveWeek,
                wasCaptain: outcome.doc.wasCaptain,
                wasViceCaptain: outcome.doc.wasViceCaptain,
                status: 'APPLIED'
            });
        } else if (outcome?.type === 'failed' && outcome.doc) {
            failed.push(outcome.doc);
            emitReplacementEvent(io, ctx.seasonId, 'replacement:failed', {
                seasonId: String(ctx.seasonId),
                teamCode: pending.teamCode,
                replacementId: String(pending._id),
                failureReason: outcome.doc.failureReason,
                status: 'FAILED'
            });
        } else if (outcome?.type === 'deferred' && outcome.doc) {
            deferred.push(outcome.doc);
            emitReplacementEvent(io, ctx.seasonId, 'replacement:deferred', {
                seasonId: String(ctx.seasonId),
                teamCode: pending.teamCode,
                replacementId: String(pending._id),
                deferredFromWeek: targetWeek,
                effectiveWeek: outcome.doc.effectiveWeek,
                reason: outcome.deferReason,
                status: 'PENDING'
            });
        }
    }

    return { applied, failed, deferred };
}

/**
 * Safely cancels a PENDING replacement (e.g., before closing a season),
 * releasing the incoming player's reservation without altering team ownership.
 */
export async function cancelPendingReplacement(seasonId, replacementId, adminUser, reasonInput = '', deps = {}) {
    assertAdminActor(adminUser);
    if (!mongoose.Types.ObjectId.isValid(String(replacementId || ''))) {
        throw new PlayerReplacementError('Valid replacementId is required.', 400, 'INVALID_REPLACEMENT_ID');
    }
    const reason = validateReason(reasonInput || 'Cancelled by admin before execution');
    const mongooseLib = deps.mongoose || mongoose;
    const PlayerReplacementModel = deps.PlayerReplacement || PlayerReplacement;
    const SeasonModel = deps.Season || Season;
    const io = deps.io || null;
    const ctx = await (deps.getSeasonContext || getSeasonContext)(seasonId);

    const session = await mongooseLib.startSession();
    let cancelledDoc = null;

    try {
        await session.withTransaction(async () => {
            const pending = await attachSession(
                PlayerReplacementModel.findOne({
                    _id: replacementId,
                    seasonId: ctx.seasonId,
                    status: 'PENDING'
                }),
                session
            );
            if (!pending) {
                throw new PlayerReplacementError(
                    'Pending replacement not found (it may already be applied, failed, or cancelled).',
                    404,
                    'PENDING_REPLACEMENT_NOT_FOUND'
                );
            }

            const now = new Date();
            await ctx.models.Player.findOneAndUpdate(
                {
                    ...ctx.scopeFilter,
                    _id: pending.incomingPlayerId,
                    reservedForReplacementId: pending._id
                },
                {
                    $set: {
                        reservedForReplacementId: null,
                        reservedForTeam: null
                    }
                },
                { session }
            );

            cancelledDoc = await PlayerReplacementModel.findOneAndUpdate(
                { _id: pending._id, status: 'PENDING' },
                {
                    $set: {
                        status: 'CANCELLED',
                        cancelledAt: now,
                        cancelledBy: adminUser.userId,
                        cancellationReason: reason
                    }
                },
                { new: true, session }
            );

            await SeasonModel.findByIdAndUpdate(
                ctx.seasonId,
                {
                    $push: {
                        auditLog: {
                            adminId: adminUser.userId,
                            operation: 'REPLACE_PLAYER_CANCELLED',
                            reason,
                            affectedCollection: 'PlayerReplacement',
                            affectedIds: [String(pending._id), String(pending.outgoingPlayerId), String(pending.incomingPlayerId)],
                            before: { status: 'PENDING', teamCode: pending.teamCode, effectiveWeek: pending.effectiveWeek },
                            after: { status: 'CANCELLED', cancellationReason: reason },
                            timestamp: now
                        }
                    }
                },
                { session }
            );
        });
    } finally {
        await session.endSession();
    }

    if (cancelledDoc) {
        emitReplacementEvent(io, ctx.seasonId, 'replacement:cancelled', {
            seasonId: String(ctx.seasonId),
            teamCode: cancelledDoc.teamCode,
            replacementId: String(cancelledDoc._id),
            status: 'CANCELLED'
        });
    }

    return {
        success: true,
        replacement: cancelledDoc
    };
}

/**
 * Startup recovery helper: ONLY activates due PENDING replacements whose season
 * is open, unlocked, not in an active week window, and currentWeek >= effectiveWeek.
 */
export async function recoverPendingReplacements(deps = {}) {
    const PlayerReplacementModel = deps.PlayerReplacement || PlayerReplacement;
    const SeasonModel = deps.Season || Season;

    const seasonIds = await PlayerReplacementModel.distinct('seasonId', { status: 'PENDING' });
    if (!Array.isArray(seasonIds) || seasonIds.length === 0) return { checked: 0, applied: 0, failed: 0 };

    let totalApplied = 0;
    let totalFailed = 0;
    for (const sid of seasonIds) {
        try {
            const season = await SeasonModel.findById(sid).lean();
            if (!season || isSeasonReadOnlyOrClosed(season) || season.resetInProgress) continue;
            if (season.isPlayingXILocked || season.weekStartTime) continue;

            const res = await activateDuePendingReplacements(
                sid,
                { targetWeek: Number(season.currentWeek || 1), io: deps.io || null },
                deps
            );
            totalApplied += res.applied.length;
            totalFailed += res.failed.length;
        } catch (err) {
            console.error('[PlayerReplacementRecovery] Error for season', sid, err.message);
        }
    }

    return { checked: seasonIds.length, applied: totalApplied, failed: totalFailed };
}

export async function listTeamReplacements(seasonId, teamCode, deps = {}) {
    const ctx = await (deps.getSeasonContext || getSeasonContext)(seasonId);
    const PlayerReplacementModel = deps.PlayerReplacement || PlayerReplacement;
    const normCode = normalizeTeamCode(teamCode);
    const replacements = await PlayerReplacementModel.find({
        seasonId: ctx.seasonId,
        teamCode: normCode
    })
        .sort({ createdAt: -1 })
        .lean();

    return {
        seasonId: String(ctx.seasonId),
        teamCode: normCode,
        replacements
    };
}

export async function listSeasonReplacements(seasonId, filters = {}, deps = {}) {
    const ctx = await (deps.getSeasonContext || getSeasonContext)(seasonId);
    const PlayerReplacementModel = deps.PlayerReplacement || PlayerReplacement;
    const query = { seasonId: ctx.seasonId };
    if (filters.teamCode) query.teamCode = normalizeTeamCode(filters.teamCode);
    if (filters.status && ['PENDING', 'APPLIED', 'FAILED', 'CANCELLED'].includes(String(filters.status).toUpperCase())) {
        query.status = String(filters.status).toUpperCase();
    }

    const replacements = await PlayerReplacementModel.find(query)
        .sort({ createdAt: -1 })
        .lean();

    return {
        seasonId: String(ctx.seasonId),
        replacements
    };
}
