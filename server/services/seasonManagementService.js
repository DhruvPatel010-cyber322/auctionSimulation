import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { TEAMS, resolveTeamLogo } from '../data/teams.js';
import Tournament from '../models/Tournament.js';
import Season from '../models/Season.js';
import TournamentUser from '../models/TournamentUser.js';
import AuctionState from '../models/AuctionState.js';
import SeasonAuctionState from '../models/SeasonAuctionState.js';
import SeasonTeam from '../models/SeasonTeam.js';
import Team from '../models/Team.js';
import SeasonPlayer from '../models/SeasonPlayer.js';
import Player from '../models/Player.js';
import SeasonUserInteraction from '../models/SeasonUserInteraction.js';
import PlayerReplacement from '../models/PlayerReplacement.js';
import User from '../models/User.js';
import { getLivePointsApiUrl } from '../config/livePointsApi.js';
import { getSyncState } from './livePointsSync.js';
import {
    SEASON_PHASES,
    SEASON_PHASE_TO_LIFECYCLE,
    TOURNAMENT_STATUSES,
    TOURNAMENT_OPERATIONS,
    TournamentPolicyError,
    assertTournamentWritable
} from '../utils/tournamentPolicy.js';
import {
    PHASE_LABELS,
    detectAutomaticIplMatchStatus,
    resolveStoredSeasonPhase,
    computeEffectiveDisplayStatus
} from './seasonMatchStatusService.js';
import { AcquisitionError, validateAuctionConfigFields } from '../utils/acquisitionConfig.js';

export class SeasonManagementError extends Error {
    constructor(message, statusCode = 400, details = null, code = null) {
        super(message);
        this.name = 'SeasonManagementError';
        this.statusCode = statusCode;
        this.details = details;
        this.code = code;
    }
}

export const SEASON_PHASE_TRANSITIONS = {
    [SEASON_PHASES.NOT_STARTED]: [
        SEASON_PHASES.RETENTION_STARTED,
        SEASON_PHASES.AUCTION_STARTED,
        SEASON_PHASES.TOURNAMENT_UPCOMING
    ],
    [SEASON_PHASES.RETENTION_STARTED]: [
        SEASON_PHASES.RETENTION_ENDED,
        SEASON_PHASES.NOT_STARTED
    ],
    [SEASON_PHASES.RETENTION_ENDED]: [
        SEASON_PHASES.AUCTION_STARTED
    ],
    [SEASON_PHASES.AUCTION_STARTED]: [
        SEASON_PHASES.AUCTION_ENDED
    ],
    [SEASON_PHASES.AUCTION_ENDED]: [
        SEASON_PHASES.TOURNAMENT_UPCOMING,
        SEASON_PHASES.TOURNAMENT_IN_PROGRESS,
        SEASON_PHASES.AUCTION_STARTED
    ],
    [SEASON_PHASES.TOURNAMENT_UPCOMING]: [
        SEASON_PHASES.TOURNAMENT_IN_PROGRESS,
        SEASON_PHASES.AUCTION_ENDED
    ],
    [SEASON_PHASES.TOURNAMENT_IN_PROGRESS]: [
        SEASON_PHASES.TOURNAMENT_COMPLETED,
        SEASON_PHASES.TOURNAMENT_UPCOMING
    ],
    [SEASON_PHASES.TOURNAMENT_COMPLETED]: [
        SEASON_PHASES.SEASON_ENDED,
        SEASON_PHASES.TOURNAMENT_IN_PROGRESS
    ],
    [SEASON_PHASES.SEASON_ENDED]: []
};

const VALID_PHASES_SET = new Set(Object.values(SEASON_PHASES));
const PENDING_RTM_PHASES = new Set([
    'AWAITING_FORMER_DECISION_1',
    'AWAITING_HIGHEST_BIDDER_COUNTER',
    'AWAITING_FORMER_FINAL_DECISION'
]);

function normalizeId(val) {
    return val ? String(val) : null;
}

function hasObjectId(val) {
    return Boolean(val && mongoose.Types.ObjectId.isValid(String(val)));
}

function parseOptionalDate(value, label) {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) {
        throw new SeasonManagementError(`Invalid date provided for ${label}.`, 400);
    }
    return d;
}

function appendAuditRecord(doc, entry) {
    if (!Array.isArray(doc.auditLog)) {
        doc.auditLog = [];
    }
    doc.auditLog.push({
        adminId: entry.adminId || null,
        operation: entry.operation,
        reason: entry.reason || 'Admin season management update',
        affectedCollection: entry.affectedCollection || 'Season',
        affectedIds: entry.affectedIds || [String(doc._id)],
        before: entry.before ?? null,
        after: entry.after ?? null,
        timestamp: new Date()
    });
}

function getSeasonNumber(seasonDoc) {
    return Number(seasonDoc?.seasonNumber ?? seasonDoc?.season ?? 1);
}

/**
 * Checks whether a user is authorized to view a Parent Tournament.
 */
export function isUserAuthorizedForParentTournament(parentTournament, user, parentMemberships = []) {
    if (!parentTournament || !user) return false;
    if (user.role === 'admin') return true;

    const userIdStr = normalizeId(user.userId || user._id);
    const allowedList = Array.isArray(parentTournament.allowedUserIds)
        ? parentTournament.allowedUserIds.map(id => String(id))
        : [];
    const isExplicitlyAllowed = Boolean(userIdStr && allowedList.includes(userIdStr));
    const hasMemberSeason = Array.isArray(parentMemberships) && parentMemberships.length > 0;

    if (allowedList.length > 0 && !isExplicitlyAllowed && !hasMemberSeason) {
        return false;
    }

    if (parentTournament.status === 'INACTIVE' || parentTournament.status === 'ARCHIVED' || parentTournament.isActive === false) {
        return hasMemberSeason || isExplicitlyAllowed;
    }

    return true;
}

/**
 * Checks whether a user is authorized to view/enter a specific Child Season.
 * Ensures cross-tournament isolation and protects closed/archived/restricted seasons.
 */
export function isUserAuthorizedForSeason(seasonDoc, parentTournament, user, membership = null) {
    if (!seasonDoc || !user) return false;
    if (user.role === 'admin') return true;

    if (parentTournament && !isUserAuthorizedForParentTournament(parentTournament, user, membership ? [membership] : [])) {
        return false;
    }

    const userIdStr = normalizeId(user.userId || user._id);
    const seasonAllowed = Array.isArray(seasonDoc.allowedUserIds)
        ? seasonDoc.allowedUserIds.map(id => String(id))
        : [];
    const parentAllowed = Array.isArray(parentTournament?.allowedUserIds)
        ? parentTournament.allowedUserIds.map(id => String(id))
        : [];

    const isExplicitlyAllowed = Boolean(
        userIdStr && (seasonAllowed.includes(userIdStr) || parentAllowed.includes(userIdStr))
    );
    const isMember = Boolean(membership);

    if (seasonAllowed.length > 0 && !isExplicitlyAllowed && !isMember) {
        return false;
    }

    const status = seasonDoc.status || TOURNAMENT_STATUSES.OPEN;
    const phase = resolveStoredSeasonPhase(seasonDoc);
    const isClosedOrArchived =
        status === TOURNAMENT_STATUSES.CLOSED ||
        status === TOURNAMENT_STATUSES.ARCHIVED ||
        phase === SEASON_PHASES.SEASON_ENDED;

    if (isClosedOrArchived) {
        return isMember || isExplicitlyAllowed;
    }

    return true;
}

// Keep export alias for compatibility
export const isUserAuthorizedForTournament = isUserAuthorizedForSeason;

/**
 * Validates sibling season links STRICTLY within the SAME parent tournament:
 * - No self-links
 * - Must belong to the exact same `tournamentId`
 * - prev.seasonNumber < current.seasonNumber < next.seasonNumber
 * - No circular loops
 * - No hijacking another sibling's link
 */
export async function validateAndResolveSiblingLinks(
    seasonDoc,
    nextPrevId,
    nextNextId,
    targetSeasonNumber,
    deps = {}
) {
    const SeasonModel = deps.Season || Season;
    const selfId = String(seasonDoc._id);
    const parentId = String(seasonDoc.tournamentId);

    let prevDoc = null;
    let nextDoc = null;

    if (nextPrevId) {
        if (!hasObjectId(nextPrevId)) {
            throw new SeasonManagementError('Invalid previousSeasonId format.', 400);
        }
        if (String(nextPrevId) === selfId) {
            throw new SeasonManagementError('A season cannot link to itself as its previous season.', 400);
        }
        prevDoc = await SeasonModel.findById(nextPrevId);
        if (!prevDoc) {
            throw new SeasonManagementError('Linked previous season not found.', 404);
        }
        if (String(prevDoc.tournamentId) !== parentId) {
            throw new SeasonManagementError('Cross-tournament season linking is prohibited: previous season belongs to a different parent tournament.', 400);
        }
        if (getSeasonNumber(prevDoc) >= Number(targetSeasonNumber)) {
            throw new SeasonManagementError(
                `Previous Season ${getSeasonNumber(prevDoc)} must have a lower season number than Season ${targetSeasonNumber}.`,
                400
            );
        }
        if (prevDoc.nextSeasonId && String(prevDoc.nextSeasonId) !== selfId) {
            const conflictingNext = await SeasonModel.findById(prevDoc.nextSeasonId).select('_id seasonNumber seasonName');
            if (conflictingNext) {
                throw new SeasonManagementError(
                    `Previous Season ${getSeasonNumber(prevDoc)} already links forward to Season ${conflictingNext.seasonNumber}.`,
                    409
                );
            }
        }
    }

    if (nextNextId) {
        if (!hasObjectId(nextNextId)) {
            throw new SeasonManagementError('Invalid nextSeasonId format.', 400);
        }
        if (String(nextNextId) === selfId) {
            throw new SeasonManagementError('A season cannot link to itself as its next season.', 400);
        }
        if (nextPrevId && String(nextPrevId) === String(nextNextId)) {
            throw new SeasonManagementError('Previous and next season cannot be the same season.', 400);
        }
        nextDoc = await SeasonModel.findById(nextNextId);
        if (!nextDoc) {
            throw new SeasonManagementError('Linked next season not found.', 404);
        }
        if (String(nextDoc.tournamentId) !== parentId) {
            throw new SeasonManagementError('Cross-tournament season linking is prohibited: next season belongs to a different parent tournament.', 400);
        }
        if (getSeasonNumber(nextDoc) <= Number(targetSeasonNumber)) {
            throw new SeasonManagementError(
                `Next Season ${getSeasonNumber(nextDoc)} must have a higher season number than Season ${targetSeasonNumber}.`,
                400
            );
        }
        if (nextDoc.previousSeasonId && String(nextDoc.previousSeasonId) !== selfId) {
            const conflictingPrev = await SeasonModel.findById(nextDoc.previousSeasonId).select('_id seasonNumber seasonName');
            if (conflictingPrev) {
                throw new SeasonManagementError(
                    `Next Season ${getSeasonNumber(nextDoc)} already links backward to Season ${conflictingPrev.seasonNumber}.`,
                    409
                );
            }
        }
    }

    const visited = new Set([selfId]);
    let cursor = prevDoc;
    let steps = 0;
    while (cursor && steps < 50) {
        const cid = String(cursor._id);
        if (visited.has(cid)) {
            throw new SeasonManagementError('Circular season relationship detected along previousSeasonId chain.', 409);
        }
        visited.add(cid);
        cursor = cursor.previousSeasonId
            ? await SeasonModel.findById(cursor.previousSeasonId).select('_id previousSeasonId tournamentId')
            : null;
        steps += 1;
    }

    cursor = nextDoc;
    steps = 0;
    while (cursor && steps < 50) {
        const cid = String(cursor._id);
        if (visited.has(cid)) {
            throw new SeasonManagementError('Circular season relationship detected along nextSeasonId chain.', 409);
        }
        visited.add(cid);
        cursor = cursor.nextSeasonId
            ? await SeasonModel.findById(cursor.nextSeasonId).select('_id nextSeasonId tournamentId')
            : null;
        steps += 1;
    }

    return { prevDoc, nextDoc };
}

export const validateAndResolveRelationshipLinks = validateAndResolveSiblingLinks;

/**
 * Loads scoped runtime models for a child Season (legacy Season 1 vs isolated SeasonTeam/Player/AuctionState).
 */
async function loadScopedRuntimeModels(seasonDoc, deps = {}) {
    const usesLegacy = Boolean(seasonDoc.usesLegacyCollections || seasonDoc.isDefaultLegacy);
    const seasonNumber = getSeasonNumber(seasonDoc);
    const AuctionStateModel = usesLegacy
        ? (deps.AuctionState || AuctionState)
        : (deps.SeasonAuctionState || SeasonAuctionState);
    const TeamModel = usesLegacy ? (deps.Team || Team) : (deps.SeasonTeam || SeasonTeam);
    const PlayerModel = usesLegacy ? (deps.Player || Player) : (deps.SeasonPlayer || SeasonPlayer);
    const scopeFilter = usesLegacy ? {} : { seasonId: seasonDoc._id };

    const [auctionState, teams, players] = await Promise.all([
        AuctionStateModel.findOne(scopeFilter).lean(),
        TeamModel.find(scopeFilter).lean(),
        PlayerModel.find(scopeFilter).select('status points').lean()
    ]);

    return { usesLegacy, seasonNumber, auctionState, teams, players };
}

/**
 * Validates all prerequisites before ending a specific Child Season.
 */
export async function validateClosureReadiness(seasonDoc, deps = {}) {
    const blockers = [];

    if (!seasonDoc) {
        return { ready: false, blockers: ['Season not found.'] };
    }

    const phase = resolveStoredSeasonPhase(seasonDoc);
    if (phase === SEASON_PHASES.SEASON_ENDED || seasonDoc.status === TOURNAMENT_STATUSES.CLOSED) {
        blockers.push('Season is already ended and closed.');
    }
    if (seasonDoc.status === TOURNAMENT_STATUSES.ARCHIVED) {
        blockers.push('Archived season is already closed.');
    }

    const { usesLegacy, seasonNumber, auctionState, teams, players } = await loadScopedRuntimeModels(seasonDoc, deps);

    // 1. Unresolved auction transaction
    if (auctionState) {
        if (auctionState.status === 'ACTIVE') {
            blockers.push('An active auction bidding round is currently running. Resolve or pause the round first.');
        } else if (auctionState.currentPlayer && auctionState.status === 'PAUSED') {
            blockers.push('A paused auction round still has an unresolved current player. Complete or end the turn first.');
        }

        // 2. Pending RTM decision (Season 2+)
        if (!usesLegacy && seasonNumber >= 2 && auctionState.rtmState) {
            const rtmPhase = auctionState.rtmState.phase || 'NONE';
            if (auctionState.rtmState.active === true || PENDING_RTM_PHASES.has(rtmPhase)) {
                blockers.push(`Pending RTM decision in progress (phase: ${rtmPhase}). Complete RTM before closing.`);
            }
        }
    }

    // 3. Incomplete retention operation (Season 2+)
    if (!usesLegacy && seasonNumber >= 2) {
        const maxRet = Number(seasonDoc.retentionConfig?.maxRetentions || 0);
        const baseRtm = Number(seasonDoc.retentionConfig?.baseRtmCards || 0);
        if ((maxRet > 0 || baseRtm > 0) && !seasonDoc.retentionLocked) {
            blockers.push('Season 2+ retention and RTM allocation must be locked before ending the season.');
        }
    }

    // 4. Required week finalization
    const weekData = Array.isArray(seasonDoc.weekData) ? seasonDoc.weekData : [];
    const unfinalizedWeeks = weekData
        .filter(w => w && w.startTime && !w.isFinalized)
        .map(w => w.week);
    if (unfinalizedWeeks.length > 0) {
        blockers.push(`Unfinalized week(s) must be finalized before closing: Week ${unfinalizedWeeks.join(', ')}.`);
    } else if (seasonDoc.weekStartTime) {
        const curWeekNum = Number(seasonDoc.currentWeek || 1);
        const curEntry = weekData.find(w => Number(w.week) === curWeekNum);
        if (!curEntry || !curEntry.isFinalized) {
            blockers.push(`Current week (Week ${curWeekNum}) has an active startTime and is not finalized.`);
        }
    }

    // 4b. Unresolved pending player replacements
    const PlayerReplacementModel = deps.PlayerReplacement || PlayerReplacement;
    let pendingReplacementsCount = 0;
    if (PlayerReplacementModel && typeof PlayerReplacementModel.countDocuments === 'function') {
        try {
            pendingReplacementsCount = await PlayerReplacementModel.countDocuments({
                seasonId: seasonDoc._id,
                status: 'PENDING'
            });
            if (pendingReplacementsCount > 0) {
                blockers.push(
                    `${pendingReplacementsCount} pending player replacement(s) must be applied or cancelled before closing the season.`
                );
            }
        } catch {
            // Non-fatal in mocked unit tests without PlayerReplacement collection
        }
    }

    // 5. Financial & points consistency
    for (const t of teams) {
        if (typeof t.remainingPurse === 'number' && !Number.isFinite(t.remainingPurse)) {
            blockers.push(`Team ${t.code} has an invalid remainingPurse value.`);
        }
        if (t.totalPoints !== undefined && t.totalPoints !== null && !Number.isFinite(Number(t.totalPoints))) {
            blockers.push(`Team ${t.code} has corrupted non-numeric totalPoints.`);
        }
    }
    for (const p of players) {
        if (p.points?.total !== undefined && !Number.isFinite(Number(p.points.total))) {
            blockers.push('One or more players contain invalid/corrupted points data.');
            break;
        }
    }

    return {
        ready: blockers.length === 0,
        blockers,
        summary: {
            teamsCount: teams.length,
            playersCount: players.length,
            finalizedWeeksCount: weekData.filter(w => w.isFinalized).length,
            pendingReplacementsCount
        }
    };
}

// ── Parent Tournament Admin Methods ───────────────────────────────────────────

export async function getAdminParentTournamentsOverview(deps = {}) {
    const TournamentModel = deps.Tournament || Tournament;
    const SeasonModel = deps.Season || Season;
    const includeMatchStatus = Boolean(deps.includeMatchStatus);

    const [parents, allSeasons] = await Promise.all([
        TournamentModel.find({}).sort({ createdAt: -1 }).lean(),
        SeasonModel.find({}).sort({ seasonNumber: 1, createdAt: 1 }).lean()
    ]);

    const autoMatchStatus = includeMatchStatus ? await detectAutomaticIplMatchStatus(null, deps) : null;
    const seasonsByParent = new Map();
    const seasonById = new Map(allSeasons.map(s => [String(s._id), s]));

    for (const s of allSeasons) {
        const pid = String(s.tournamentId);
        if (!seasonsByParent.has(pid)) seasonsByParent.set(pid, []);
        const eff = computeEffectiveDisplayStatus(s, autoMatchStatus);
        const prev = s.previousSeasonId ? seasonById.get(String(s.previousSeasonId)) : null;
        const next = s.nextSeasonId ? seasonById.get(String(s.nextSeasonId)) : null;

        seasonsByParent.get(pid).push({
            ...s,
            season: getSeasonNumber(s),
            seasonPhase: resolveStoredSeasonPhase(s),
            effectiveStatus: eff,
            previousSeason: prev ? { _id: prev._id, seasonNumber: getSeasonNumber(prev), seasonName: prev.seasonName } : null,
            nextSeason: next ? { _id: next._id, seasonNumber: getSeasonNumber(next), seasonName: next.seasonName } : null
        });
    }

    return {
        tournaments: parents.map(p => {
            const children = (seasonsByParent.get(String(p._id)) || []).sort((a, b) => b.seasonNumber - a.seasonNumber);
            const activeCount = children.filter(c => !['CLOSED', 'ARCHIVED'].includes(c.status)).length;
            return {
                ...p,
                seasonsCount: children.length,
                activeSeasonsCount: activeCount,
                latestSeason: children[0] || null,
                seasons: children
            };
        }),
        autoMatchStatus
    };
}

export async function getAdminParentTournamentDetail(parentTournamentId, deps = {}) {
    const TournamentModel = deps.Tournament || Tournament;
    const SeasonModel = deps.Season || Season;
    if (!hasObjectId(parentTournamentId)) {
        throw new SeasonManagementError('Invalid tournamentId format.', 400);
    }

    const parent = await TournamentModel.findById(parentTournamentId).lean();
    if (!parent) {
        throw new SeasonManagementError('Parent tournament not found.', 404);
    }

    const [childSeasons, autoMatchStatus] = await Promise.all([
        SeasonModel.find({ tournamentId: parent._id }).sort({ seasonNumber: -1 }).lean(),
        deps.includeMatchStatus === false ? Promise.resolve(null) : detectAutomaticIplMatchStatus(null, deps)
    ]);

    const byId = new Map(childSeasons.map(s => [String(s._id), s]));
    const enrichedSeasons = childSeasons.map(s => {
        const eff = computeEffectiveDisplayStatus(s, autoMatchStatus);
        const prev = s.previousSeasonId ? byId.get(String(s.previousSeasonId)) : null;
        const next = s.nextSeasonId ? byId.get(String(s.nextSeasonId)) : null;
        return {
            ...s,
            season: getSeasonNumber(s),
            seasonPhase: resolveStoredSeasonPhase(s),
            effectiveStatus: eff,
            previousSeason: prev ? { _id: prev._id, seasonNumber: getSeasonNumber(prev), seasonName: prev.seasonName } : null,
            nextSeason: next ? { _id: next._id, seasonNumber: getSeasonNumber(next), seasonName: next.seasonName } : null
        };
    });

    return {
        tournament: parent,
        seasons: enrichedSeasons,
        autoMatchStatus
    };
}

export async function updateParentTournamentMetadata(parentTournamentId, updates = {}, adminUser = {}, deps = {}) {
    const TournamentModel = deps.Tournament || Tournament;
    if (!adminUser || adminUser.role !== 'admin') {
        throw new SeasonManagementError('Only administrators can edit parent tournaments.', 403);
    }
    if (!hasObjectId(parentTournamentId)) {
        throw new SeasonManagementError('Invalid tournamentId format.', 400);
    }

    const parent = await TournamentModel.findById(parentTournamentId);
    if (!parent) {
        throw new SeasonManagementError('Parent tournament not found.', 404);
    }

    const before = {
        name: parent.name,
        slug: parent.slug,
        description: parent.description,
        status: parent.status,
        isActive: parent.isActive,
        config: parent.config
    };

    if (updates.name !== undefined) {
        const trimmed = String(updates.name || '').trim();
        if (!trimmed) throw new SeasonManagementError('Tournament name cannot be empty.', 400);
        parent.name = trimmed;
    }
    if (updates.slug !== undefined && updates.slug) {
        parent.slug = String(updates.slug).trim().toLowerCase();
    }
    if (updates.description !== undefined) {
        parent.description = updates.description ? String(updates.description).trim() : '';
    }
    if (updates.logo !== undefined) {
        parent.logo = updates.logo || null;
    }
    if (updates.status !== undefined) {
        if (!['ACTIVE', 'INACTIVE', 'ARCHIVED'].includes(updates.status)) {
            throw new SeasonManagementError('Invalid parent tournament status.', 400);
        }
        parent.status = updates.status;
        parent.isActive = updates.status === 'ACTIVE';
    }
    if (updates.isActive !== undefined && updates.status === undefined) {
        parent.isActive = Boolean(updates.isActive);
        parent.status = parent.isActive ? 'ACTIVE' : 'INACTIVE';
    }
    if (updates.config && typeof updates.config === 'object') {
        const existingCfg = parent.config?.toObject ? parent.config.toObject() : (parent.config || {});
        const mergedCfg = { ...existingCfg, ...updates.config };
        if (
            mergedCfg.defaultSelectionMode !== undefined &&
            !['USER_CHOICE', 'ADMIN_ASSIGN'].includes(mergedCfg.defaultSelectionMode)
        ) {
            throw new SeasonManagementError('defaultSelectionMode must be USER_CHOICE or ADMIN_ASSIGN.', 400);
        }
        let validatedCfg;
        try {
            validatedCfg = validateAuctionConfigFields(updates.config, existingCfg);
        } catch (err) {
            if (err instanceof AcquisitionError) {
                throw new SeasonManagementError(err.message, err.statusCode);
            }
            throw err;
        }
        parent.config = {
            ...mergedCfg,
            leagueType: (mergedCfg.leagueType && String(mergedCfg.leagueType).trim()) || 'IPL',
            defaultSelectionMode: mergedCfg.defaultSelectionMode || 'USER_CHOICE',
            ...validatedCfg
        };
    }
    if (Array.isArray(updates.allowedUserIds)) {
        parent.allowedUserIds = updates.allowedUserIds;
    }

    appendAuditRecord(parent, {
        adminId: adminUser.userId,
        operation: 'EDIT_PARENT_TOURNAMENT',
        reason: updates.reason || 'Updated parent tournament metadata',
        affectedCollection: 'Tournament',
        before,
        after: {
            name: parent.name,
            slug: parent.slug,
            description: parent.description,
            status: parent.status,
            isActive: parent.isActive,
            config: parent.config
        }
    });

    await parent.save();
    return parent;
}

// ── Child Season Admin Methods (Strictly scoped by seasonId) ──────────────────

export async function getAdminSeasonDetail(seasonId, deps = {}) {
    const SeasonModel = deps.Season || Season;
    const TournamentModel = deps.Tournament || Tournament;
    if (!hasObjectId(seasonId)) {
        throw new SeasonManagementError('Invalid seasonId format.', 400);
    }

    const seasonDoc = await SeasonModel.findById(seasonId).lean();
    if (!seasonDoc) {
        throw new SeasonManagementError('Season not found.', 404);
    }

    const [parentTournament, siblingSeasons, autoMatchStatus, readiness] = await Promise.all([
        seasonDoc.tournamentId
            ? TournamentModel.findById(seasonDoc.tournamentId).select('_id name slug description status config').lean()
            : Promise.resolve(null),
        SeasonModel.find({ tournamentId: seasonDoc.tournamentId })
            .select('_id seasonNumber seasonName status seasonPhase')
            .sort({ seasonNumber: 1 })
            .lean(),
        detectAutomaticIplMatchStatus(seasonDoc, deps),
        validateClosureReadiness(seasonDoc, deps)
    ]);

    const prev = seasonDoc.previousSeasonId
        ? siblingSeasons.find(s => String(s._id) === String(seasonDoc.previousSeasonId)) || null
        : null;
    const next = seasonDoc.nextSeasonId
        ? siblingSeasons.find(s => String(s._id) === String(seasonDoc.nextSeasonId)) || null
        : null;

    const currentPhase = resolveStoredSeasonPhase(seasonDoc);
    const allowedNextPhases = SEASON_PHASE_TRANSITIONS[currentPhase] || [];
    const effectiveStatus = computeEffectiveDisplayStatus(seasonDoc, autoMatchStatus);

    return {
        parentTournament,
        season: {
            ...seasonDoc,
            season: getSeasonNumber(seasonDoc),
            seasonPhase: currentPhase,
            effectiveStatus
        },
        siblingSeasons,
        previousSeason: prev,
        nextSeason: next,
        allowedNextPhases: allowedNextPhases.map(p => ({
            phase: p,
            label: PHASE_LABELS[p] || p,
            lifecycleStatus: SEASON_PHASE_TO_LIFECYCLE[p]
        })),
        autoMatchStatus,
        closureReadiness: readiness
    };
}

export async function updateSeasonMetadata(seasonId, updates = {}, adminUser = {}, deps = {}) {
    const SeasonModel = deps.Season || Season;
    if (!adminUser || adminUser.role !== 'admin') {
        throw new SeasonManagementError('Only administrators can edit seasons.', 403);
    }
    if (!hasObjectId(seasonId)) {
        throw new SeasonManagementError('Invalid seasonId format.', 400);
    }

    const seasonDoc = await SeasonModel.findById(seasonId);
    if (!seasonDoc) {
        throw new SeasonManagementError('Season not found.', 404);
    }

    assertTournamentWritable(seasonDoc, TOURNAMENT_OPERATIONS.SEASON_METADATA, {
        userRole: adminUser.role,
        adminId: adminUser.userId,
        adminOverride: Boolean(updates.adminOverride),
        reason: updates.reason
    });

    const beforeSnapshot = {
        seasonName: seasonDoc.seasonName,
        seasonNumber: getSeasonNumber(seasonDoc),
        seasonYear: seasonDoc.seasonYear,
        description: seasonDoc.description,
        selectionMode: seasonDoc.selectionMode,
        previousSeasonId: normalizeId(seasonDoc.previousSeasonId),
        nextSeasonId: normalizeId(seasonDoc.nextSeasonId),
        schedules: seasonDoc.schedules || {},
        auctionConfig: seasonDoc.auctionConfig || {}
    };

    if (updates.seasonName !== undefined) {
        const trimmed = updates.seasonName ? String(updates.seasonName).trim() : null;
        if (trimmed) {
            const clash = await SeasonModel.findOne({
                tournamentId: seasonDoc.tournamentId,
                seasonName: trimmed,
                _id: { $ne: seasonDoc._id }
            }).select('_id');
            if (clash) {
                throw new SeasonManagementError(`Season name "${trimmed}" is already used in this tournament.`, 409);
            }
        }
        seasonDoc.seasonName = trimmed;
    }

    if (updates.seasonYear !== undefined) {
        seasonDoc.seasonYear = updates.seasonYear ? Number(updates.seasonYear) : null;
    }

    if (updates.description !== undefined) {
        seasonDoc.description = updates.description ? String(updates.description).trim() : '';
    }

    if (updates.selectionMode !== undefined) {
        if (!['USER_CHOICE', 'ADMIN_ASSIGN'].includes(updates.selectionMode)) {
            throw new SeasonManagementError('selectionMode must be USER_CHOICE or ADMIN_ASSIGN.', 400);
        }
        if ((seasonDoc.status || 'OPEN') !== 'OPEN' && seasonDoc.selectionMode !== updates.selectionMode) {
            throw new SeasonManagementError('selectionMode can only be changed while season lifecycle status is OPEN.', 409);
        }
        seasonDoc.selectionMode = updates.selectionMode;
    }

    let targetSeasonNumber = getSeasonNumber(seasonDoc);
    const requestedSeasonNum = updates.seasonNumber ?? updates.season;
    if (requestedSeasonNum !== undefined && Number(requestedSeasonNum) !== targetSeasonNumber) {
        const nextNum = Number(requestedSeasonNum);
        if (!Number.isInteger(nextNum) || nextNum < 1) {
            throw new SeasonManagementError('seasonNumber must be an integer >= 1.', 400);
        }
        const currentPhase = resolveStoredSeasonPhase(seasonDoc);
        if (currentPhase !== SEASON_PHASES.NOT_STARTED || seasonDoc.status !== TOURNAMENT_STATUSES.OPEN) {
            throw new SeasonManagementError('Season number can only be modified while season is NOT_STARTED and OPEN.', 409);
        }
        if (seasonDoc.isDefaultLegacy || seasonDoc.usesLegacyCollections) {
            throw new SeasonManagementError('Cannot change seasonNumber on the default legacy Season 1.', 409);
        }
        const clash = await SeasonModel.findOne({
            tournamentId: seasonDoc.tournamentId,
            seasonNumber: nextNum,
            _id: { $ne: seasonDoc._id }
        }).select('_id');
        if (clash) {
            throw new SeasonManagementError(`Season ${nextNum} already exists inside this parent tournament.`, 409);
        }
        const { auctionState } = await loadScopedRuntimeModels(seasonDoc, deps);
        if (auctionState && auctionState.status !== 'WAITING') {
            throw new SeasonManagementError('Cannot change seasonNumber after auction state has started.', 409);
        }
        seasonDoc.seasonNumber = nextNum;
        targetSeasonNumber = nextNum;
    }

    if (updates.auctionConfig && typeof updates.auctionConfig === 'object') {
        const existingAuctionCfg = seasonDoc.auctionConfig?.toObject
            ? seasonDoc.auctionConfig.toObject()
            : (seasonDoc.auctionConfig || {});
        let nextAuctionCfg;
        try {
            nextAuctionCfg = validateAuctionConfigFields(updates.auctionConfig, existingAuctionCfg);
        } catch (err) {
            if (err instanceof AcquisitionError) {
                throw new SeasonManagementError(err.message, err.statusCode);
            }
            throw err;
        }

        const currentPhase = resolveStoredSeasonPhase(seasonDoc);
        const { usesLegacy, auctionState, teams } = await loadScopedRuntimeModels(seasonDoc, deps);
        const hasSeededTeams = Array.isArray(teams) && teams.length > 0;
        const isAuctionWaiting = !auctionState || auctionState.status === 'WAITING';

        if (
            updates.auctionConfig.defaultPurse !== undefined &&
            Number(nextAuctionCfg.defaultPurse) !== Number(existingAuctionCfg.defaultPurse ?? 120) &&
            (hasSeededTeams || currentPhase !== SEASON_PHASES.NOT_STARTED || !isAuctionWaiting)
        ) {
            throw new SeasonManagementError(
                'Initial purse cannot be changed after teams have been seeded or season activities have begun; existing team purses are never altered.',
                409
            );
        }

        const structuralChanged =
            Number(nextAuctionCfg.maxSquadSize) !== Number(existingAuctionCfg.maxSquadSize ?? 25) ||
            Number(nextAuctionCfg.maxOverseas) !== Number(existingAuctionCfg.maxOverseas ?? 8);
        if (
            structuralChanged &&
            (currentPhase !== SEASON_PHASES.NOT_STARTED || !isAuctionWaiting || Boolean(seasonDoc.retentionLocked))
        ) {
            throw new SeasonManagementError(
                'Squad limits (Max Squad Size and Max Overseas) can only be updated before retention lock and auction start.',
                409
            );
        }

        if (auctionState?.rtmState?.active || auctionState?.status === 'RESOLVING') {
            throw new SeasonManagementError(
                'Auction timing settings cannot be changed while a turn resolution or RTM decision is in progress.',
                409
            );
        }

        seasonDoc.auctionConfig = {
            ...existingAuctionCfg,
            bidDuration: nextAuctionCfg.bidDuration,
            transitionDuration: nextAuctionCfg.transitionDuration,
            defaultPurse: nextAuctionCfg.defaultPurse,
            maxSquadSize: nextAuctionCfg.maxSquadSize,
            maxOverseas: nextAuctionCfg.maxOverseas,
            minSquadSize: nextAuctionCfg.minSquadSize,
            maxPurseCeiling: nextAuctionCfg.maxPurseCeiling
        };

        // Keep WAITING auction state bidDuration aligned without touching any active timer deadline
        if (auctionState && auctionState.status === 'WAITING' && updates.auctionConfig.bidDuration !== undefined) {
            const AuctionStateModel = usesLegacy
                ? (deps.AuctionState || AuctionState)
                : (deps.SeasonAuctionState || SeasonAuctionState);
            const scopeFilter = usesLegacy ? {} : { seasonId: seasonDoc._id };
            await AuctionStateModel.findOneAndUpdate(
                { ...scopeFilter, status: 'WAITING' },
                { $set: { bidDuration: nextAuctionCfg.bidDuration } }
            );
        }
    }

    if (updates.schedules && typeof updates.schedules === 'object') {
        const cur = seasonDoc.schedules || {};
        const nextSchedules = {
            retentionStartAt: updates.schedules.retentionStartAt !== undefined
                ? parseOptionalDate(updates.schedules.retentionStartAt, 'retentionStartAt')
                : (cur.retentionStartAt ?? null),
            retentionEndAt: updates.schedules.retentionEndAt !== undefined
                ? parseOptionalDate(updates.schedules.retentionEndAt, 'retentionEndAt')
                : (cur.retentionEndAt ?? null),
            auctionStartAt: updates.schedules.auctionStartAt !== undefined
                ? parseOptionalDate(updates.schedules.auctionStartAt, 'auctionStartAt')
                : (cur.auctionStartAt ?? null),
            auctionEndAt: updates.schedules.auctionEndAt !== undefined
                ? parseOptionalDate(updates.schedules.auctionEndAt, 'auctionEndAt')
                : (cur.auctionEndAt ?? null),
            tournamentStartAt: updates.schedules.tournamentStartAt !== undefined
                ? parseOptionalDate(updates.schedules.tournamentStartAt, 'tournamentStartAt')
                : (cur.tournamentStartAt ?? null),
            tournamentEndAt: updates.schedules.tournamentEndAt !== undefined
                ? parseOptionalDate(updates.schedules.tournamentEndAt, 'tournamentEndAt')
                : (cur.tournamentEndAt ?? null)
        };

        if (nextSchedules.retentionStartAt && nextSchedules.retentionEndAt && nextSchedules.retentionEndAt < nextSchedules.retentionStartAt) {
            throw new SeasonManagementError('Retention end date cannot precede retention start date.', 400);
        }
        if (nextSchedules.auctionStartAt && nextSchedules.auctionEndAt && nextSchedules.auctionEndAt < nextSchedules.auctionStartAt) {
            throw new SeasonManagementError('Auction end date cannot precede auction start date.', 400);
        }
        if (nextSchedules.tournamentStartAt && nextSchedules.tournamentEndAt && nextSchedules.tournamentEndAt < nextSchedules.tournamentStartAt) {
            throw new SeasonManagementError('Tournament end date cannot precede tournament start date.', 400);
        }
        seasonDoc.schedules = nextSchedules;
    }

    const prevProvided = Object.prototype.hasOwnProperty.call(updates, 'previousSeasonId') || Object.prototype.hasOwnProperty.call(updates, 'previousTournamentId');
    const nextProvided = Object.prototype.hasOwnProperty.call(updates, 'nextSeasonId') || Object.prototype.hasOwnProperty.call(updates, 'nextTournamentId');

    const desiredPrevId = prevProvided
        ? (updates.previousSeasonId || updates.previousTournamentId || null)
        : normalizeId(seasonDoc.previousSeasonId);
    const desiredNextId = nextProvided
        ? (updates.nextSeasonId || updates.nextTournamentId || null)
        : normalizeId(seasonDoc.nextSeasonId);

    const { prevDoc, nextDoc } = await validateAndResolveSiblingLinks(
        seasonDoc,
        desiredPrevId,
        desiredNextId,
        targetSeasonNumber,
        deps
    );

    const oldPrevId = normalizeId(seasonDoc.previousSeasonId);
    const oldNextId = normalizeId(seasonDoc.nextSeasonId);

    seasonDoc.previousSeasonId = prevDoc ? prevDoc._id : null;
    seasonDoc.nextSeasonId = nextDoc ? nextDoc._id : null;

    appendAuditRecord(seasonDoc, {
        adminId: adminUser.userId,
        operation: 'EDIT_SEASON_METADATA',
        reason: updates.reason || 'Updated season metadata/schedules',
        before: beforeSnapshot,
        after: {
            seasonName: seasonDoc.seasonName,
            seasonNumber: getSeasonNumber(seasonDoc),
            seasonYear: seasonDoc.seasonYear,
            description: seasonDoc.description,
            selectionMode: seasonDoc.selectionMode,
            previousSeasonId: normalizeId(seasonDoc.previousSeasonId),
            nextSeasonId: normalizeId(seasonDoc.nextSeasonId),
            schedules: seasonDoc.schedules,
            auctionConfig: seasonDoc.auctionConfig
        }
    });

    await seasonDoc.save();

    if (prevProvided && oldPrevId && oldPrevId !== normalizeId(desiredPrevId)) {
        await SeasonModel.findOneAndUpdate(
            { _id: oldPrevId, nextSeasonId: seasonDoc._id },
            { $set: { nextSeasonId: null } }
        );
    }
    if (prevDoc && String(prevDoc.nextSeasonId || '') !== String(seasonDoc._id)) {
        await SeasonModel.findByIdAndUpdate(prevDoc._id, { $set: { nextSeasonId: seasonDoc._id } });
    }

    if (nextProvided && oldNextId && oldNextId !== normalizeId(desiredNextId)) {
        await SeasonModel.findOneAndUpdate(
            { _id: oldNextId, previousSeasonId: seasonDoc._id },
            { $set: { previousSeasonId: null } }
        );
    }
    if (nextDoc && String(nextDoc.previousSeasonId || '') !== String(seasonDoc._id)) {
        await SeasonModel.findByIdAndUpdate(nextDoc._id, { $set: { previousSeasonId: seasonDoc._id } });
    }

    return seasonDoc;
}

/**
 * Transitions ONLY the specified Child Season's phase & technical lifecycle status.
 */
export async function transitionSeasonPhase(seasonId, targetPhase, adminUser = {}, options = {}, deps = {}) {
    const SeasonModel = deps.Season || Season;
    if (!adminUser || adminUser.role !== 'admin') {
        throw new SeasonManagementError('Only administrators can change season phases.', 403);
    }
    if (!VALID_PHASES_SET.has(targetPhase)) {
        throw new SeasonManagementError(`Invalid target season phase: "${targetPhase}".`, 400);
    }
    if (!hasObjectId(seasonId)) {
        throw new SeasonManagementError('Invalid seasonId format.', 400);
    }

    if (targetPhase === SEASON_PHASES.SEASON_ENDED) {
        return endSeasonWorkflow(seasonId, adminUser, options, deps);
    }

    const seasonDoc = await SeasonModel.findById(seasonId);
    if (!seasonDoc) {
        throw new SeasonManagementError('Season not found.', 404);
    }

    const fromPhase = resolveStoredSeasonPhase(seasonDoc);
    const fromStatus = seasonDoc.status || TOURNAMENT_STATUSES.OPEN;

    if (fromStatus === TOURNAMENT_STATUSES.ARCHIVED || fromStatus === TOURNAMENT_STATUSES.CLOSED || fromPhase === SEASON_PHASES.SEASON_ENDED) {
        throw new SeasonManagementError('Closed or archived seasons cannot transition phases via standard controls.', 409);
    }

    if (fromPhase === targetPhase) {
        return { season: seasonDoc, tournament: seasonDoc, fromPhase, toPhase: targetPhase, fromStatus, toStatus: fromStatus, unchanged: true };
    }

    const allowedTargets = SEASON_PHASE_TRANSITIONS[fromPhase] || [];
    if (!allowedTargets.includes(targetPhase)) {
        throw new SeasonManagementError(`Invalid phase transition from "${fromPhase}" to "${targetPhase}".`, 409);
    }

    const { usesLegacy, seasonNumber, auctionState, teams } = await loadScopedRuntimeModels(seasonDoc, deps);

    if (targetPhase === SEASON_PHASES.RETENTION_STARTED && (usesLegacy || seasonNumber < 2)) {
        throw new SeasonManagementError('Retention phase applies only to Season 2+ editions.', 400);
    }
    if (fromPhase === SEASON_PHASES.RETENTION_STARTED && targetPhase === SEASON_PHASES.NOT_STARTED) {
        if (seasonDoc.retentionLocked) {
            throw new SeasonManagementError('Cannot revert to NOT_STARTED after retention has been locked.', 409);
        }
        const anyRetained = teams.some(t => Array.isArray(t.retainedPlayers) && t.retainedPlayers.length > 0);
        if (anyRetained) {
            throw new SeasonManagementError('Cannot revert to NOT_STARTED while teams have selected retained players.', 409);
        }
    }
    if (!usesLegacy && seasonNumber >= 2) {
        const hasRetentionSlots =
            Number(seasonDoc.retentionConfig?.maxRetentions || 0) > 0 ||
            Number(seasonDoc.retentionConfig?.baseRtmCards || 0) > 0;

        if (
            hasRetentionSlots &&
            (targetPhase === SEASON_PHASES.RETENTION_ENDED ||
                targetPhase === SEASON_PHASES.AUCTION_STARTED ||
                targetPhase === SEASON_PHASES.TOURNAMENT_UPCOMING) &&
            !seasonDoc.retentionLocked
        ) {
            throw new SeasonManagementError(
                'Retention must be locked and RTM cards allocated before advancing past the retention phase.',
                409
            );
        }
    }

    if (targetPhase === SEASON_PHASES.AUCTION_ENDED) {
        if (auctionState?.status === 'ACTIVE' || (auctionState?.currentPlayer && auctionState?.status === 'PAUSED')) {
            throw new SeasonManagementError('Cannot end auction phase while an auction bidding round is active or paused.', 409);
        }
        if (!usesLegacy && seasonNumber >= 2 && (auctionState?.rtmState?.active || PENDING_RTM_PHASES.has(auctionState?.rtmState?.phase))) {
            throw new SeasonManagementError('Cannot end auction phase while an RTM decision is pending.', 409);
        }
    }

    if (
        fromPhase === SEASON_PHASES.TOURNAMENT_IN_PROGRESS &&
        targetPhase === SEASON_PHASES.TOURNAMENT_UPCOMING &&
        (seasonDoc.weekStartTime || (Array.isArray(seasonDoc.weekData) && seasonDoc.weekData.length > 0))
    ) {
        throw new SeasonManagementError('Cannot revert to TOURNAMENT_UPCOMING after tournament weeks have started.', 409);
    }

    if (targetPhase === SEASON_PHASES.TOURNAMENT_COMPLETED) {
        const unfinalized = (seasonDoc.weekData || []).filter(w => w.startTime && !w.isFinalized).map(w => w.week);
        if (unfinalized.length > 0) {
            throw new SeasonManagementError(
                `Finalize started week(s) (${unfinalized.join(', ')}) before marking tournament completed.`,
                409
            );
        }
    }

    const toStatus = SEASON_PHASE_TO_LIFECYCLE[targetPhase];
    const reason = options.reason ? String(options.reason).trim() : `Transitioned phase from ${fromPhase} to ${targetPhase}`;

    seasonDoc.seasonPhase = targetPhase;
    seasonDoc.status = toStatus;
    seasonDoc.phaseUpdatedAt = new Date();
    seasonDoc.phaseUpdatedBy = adminUser.userId || null;

    if (!Array.isArray(seasonDoc.phaseHistory)) {
        seasonDoc.phaseHistory = [];
    }
    seasonDoc.phaseHistory.push({
        fromPhase,
        toPhase: targetPhase,
        fromStatus,
        toStatus,
        adminId: adminUser.userId || null,
        reason,
        timestamp: new Date()
    });

    appendAuditRecord(seasonDoc, {
        adminId: adminUser.userId,
        operation: 'SEASON_PHASE_CHANGE',
        reason,
        before: { seasonPhase: fromPhase, status: fromStatus },
        after: { seasonPhase: targetPhase, status: toStatus }
    });

    await seasonDoc.save();

    return {
        season: seasonDoc,
        tournament: seasonDoc,
        fromPhase,
        toPhase: targetPhase,
        fromStatus,
        toStatus,
        unchanged: false
    };
}

export async function addSeasonAnnouncement(seasonId, message, adminUser = {}, deps = {}) {
    const SeasonModel = deps.Season || Season;
    if (!adminUser || adminUser.role !== 'admin') {
        throw new SeasonManagementError('Only administrators can post season announcements.', 403);
    }
    if (!hasObjectId(seasonId)) {
        throw new SeasonManagementError('Invalid seasonId format.', 400);
    }
    const trimmed = String(message || '').trim();
    if (!trimmed) {
        throw new SeasonManagementError('Announcement message cannot be empty.', 400);
    }

    const seasonDoc = await SeasonModel.findById(seasonId);
    if (!seasonDoc) {
        throw new SeasonManagementError('Season not found.', 404);
    }

    if (!Array.isArray(seasonDoc.announcements)) {
        seasonDoc.announcements = [];
    }
    const entry = {
        message: trimmed,
        createdBy: adminUser.userId || null,
        createdAt: new Date()
    };
    seasonDoc.announcements.push(entry);

    appendAuditRecord(seasonDoc, {
        adminId: adminUser.userId,
        operation: 'SEASON_ANNOUNCEMENT',
        reason: `Added announcement: ${trimmed.slice(0, 80)}`,
        after: { message: trimmed }
    });

    await seasonDoc.save();
    return { season: seasonDoc, announcement: entry };
}

/**
 * Ends ONLY the target Child Season, setting `seasonPhase = SEASON_ENDED`, `status = CLOSED`,
 * and preserving 100% of sibling seasons and other parent tournaments untouched.
 */
export async function endSeasonWorkflow(seasonId, adminUser = {}, options = {}, deps = {}) {
    const SeasonModel = deps.Season || Season;
    if (!adminUser || adminUser.role !== 'admin') {
        throw new SeasonManagementError('Only administrators can end a season.', 403);
    }
    if (!hasObjectId(seasonId)) {
        throw new SeasonManagementError('Invalid seasonId format.', 400);
    }

    const seasonDoc = await SeasonModel.findById(seasonId);
    if (!seasonDoc) {
        throw new SeasonManagementError('Season not found.', 404);
    }

    const fromPhase = resolveStoredSeasonPhase(seasonDoc);
    const fromStatus = seasonDoc.status || TOURNAMENT_STATUSES.OPEN;

    const readiness = await validateClosureReadiness(seasonDoc, deps);
    if (!readiness.ready) {
        throw new SeasonManagementError(
            `Cannot end season: ${readiness.blockers[0]}`,
            409,
            { blockers: readiness.blockers }
        );
    }

    const reason = options.reason ? String(options.reason).trim() : 'Season ended by administrator';
    const now = new Date();

    seasonDoc.seasonPhase = SEASON_PHASES.SEASON_ENDED;
    seasonDoc.status = TOURNAMENT_STATUSES.CLOSED;
    seasonDoc.endedAt = now;
    seasonDoc.endedBy = adminUser.userId || null;
    seasonDoc.phaseUpdatedAt = now;
    seasonDoc.phaseUpdatedBy = adminUser.userId || null;

    if (!Array.isArray(seasonDoc.phaseHistory)) {
        seasonDoc.phaseHistory = [];
    }
    seasonDoc.phaseHistory.push({
        fromPhase,
        toPhase: SEASON_PHASES.SEASON_ENDED,
        fromStatus,
        toStatus: TOURNAMENT_STATUSES.CLOSED,
        adminId: adminUser.userId || null,
        reason,
        timestamp: now
    });

    appendAuditRecord(seasonDoc, {
        adminId: adminUser.userId,
        operation: 'END_SEASON',
        reason,
        before: { seasonPhase: fromPhase, status: fromStatus, endedAt: null },
        after: { seasonPhase: SEASON_PHASES.SEASON_ENDED, status: TOURNAMENT_STATUSES.CLOSED, endedAt: now }
    });

    await seasonDoc.save();

    return {
        season: seasonDoc,
        tournament: seasonDoc,
        fromPhase,
        toPhase: SEASON_PHASES.SEASON_ENDED,
        fromStatus,
        toStatus: TOURNAMENT_STATUSES.CLOSED,
        readiness
    };
}

// ── User Hierarchical Discovery & First-Time Popup ────────────────────────────

/**
 * Resolves the next eligible (non-CLOSED, non-ARCHIVED, non-SEASON_ENDED) Child Season
 * belonging STRICTLY to the SAME parent `tournamentId`!
 * Never crosses parent tournaments and never guesses by number alone.
 */
export async function resolveEligibleNextSeason(seasonDoc, deps = {}) {
    const SeasonModel = deps.Season || Season;
    if (!seasonDoc) return { nextSeason: null, reason: 'Season not found.' };

    const parentId = String(seasonDoc.tournamentId);
    let candidate = null;

    if (seasonDoc.nextSeasonId) {
        candidate = await SeasonModel.findById(seasonDoc.nextSeasonId).lean();
    }
    if (!candidate) {
        candidate = await SeasonModel.findOne({
            tournamentId: seasonDoc.tournamentId,
            previousSeasonId: seasonDoc._id
        }).lean();
    }

    if (!candidate) {
        return { nextSeason: null, reason: 'The next season is not available yet for this tournament.' };
    }

    // Strict same-parent invariant
    if (String(candidate.tournamentId) !== parentId) {
        return { nextSeason: null, reason: 'No next season is available inside this parent tournament.' };
    }

    if (String(candidate._id) === String(seasonDoc._id)) {
        return { nextSeason: null, reason: 'Invalid self-referential next season configuration.' };
    }

    const candidatePhase = resolveStoredSeasonPhase(candidate);
    if (
        candidate.status === TOURNAMENT_STATUSES.CLOSED ||
        candidate.status === TOURNAMENT_STATUSES.ARCHIVED ||
        candidatePhase === SEASON_PHASES.SEASON_ENDED
    ) {
        return { nextSeason: null, reason: 'No active or upcoming next season is open yet for this tournament.' };
    }

    return {
        nextSeason: {
            _id: candidate._id,
            tournamentId: candidate.tournamentId,
            seasonNumber: getSeasonNumber(candidate),
            season: getSeasonNumber(candidate),
            seasonName: candidate.seasonName || `Season ${getSeasonNumber(candidate)}`,
            name: candidate.seasonName || `Season ${getSeasonNumber(candidate)}`,
            status: candidate.status,
            seasonPhase: candidatePhase,
            selectionMode: candidate.selectionMode || 'USER_CHOICE'
        },
        reason: null
    };
}

function shapeSeasonCardForUser(s, parentDoc, membership, interaction, allSiblingsMap, autoMatchStatus, user) {
    const effectiveStatus = computeEffectiveDisplayStatus(s, autoMatchStatus);
    const seasonEnded =
        effectiveStatus.phase === SEASON_PHASES.SEASON_ENDED ||
        s.status === TOURNAMENT_STATUSES.CLOSED ||
        s.status === TOURNAMENT_STATUSES.ARCHIVED;

    const shouldShowEndedPopup = Boolean(seasonEnded && !interaction && (membership || user.role === 'admin'));
    const prev = s.previousSeasonId ? allSiblingsMap.get(String(s.previousSeasonId)) : null;
    const next = s.nextSeasonId ? allSiblingsMap.get(String(s.nextSeasonId)) : null;
    const isNextEligible =
        next &&
        String(next.tournamentId) === String(s.tournamentId) &&
        next.status !== TOURNAMENT_STATUSES.CLOSED &&
        next.status !== TOURNAMENT_STATUSES.ARCHIVED &&
        resolveStoredSeasonPhase(next) !== SEASON_PHASES.SEASON_ENDED;

    const seasonNum = getSeasonNumber(s);
    const sName = s.seasonName || `Season ${seasonNum}`;

    return {
        _id: s._id,
        seasonId: s._id,
        tournamentId: s.tournamentId,
        parentTournamentName: parentDoc?.name || 'Tournament',
        name: sName,
        seasonName: sName,
        seasonNumber: seasonNum,
        season: seasonNum,
        seasonYear: s.seasonYear || null,
        description: s.description || '',
        status: s.status,
        seasonPhase: effectiveStatus.phase,
        displayKey: effectiveStatus.displayKey,
        displayLabel: effectiveStatus.displayLabel,
        isLive: effectiveStatus.isLive,
        isReadOnly: effectiveStatus.isReadOnly,
        recommendedAction: effectiveStatus.recommendedAction,
        schedules: s.schedules || {},
        announcements: Array.isArray(s.announcements) ? s.announcements.slice(-5).reverse() : [],
        endedAt: s.endedAt || null,
        selectionMode: s.selectionMode || 'USER_CHOICE',
        isJoined: Boolean(membership && membership.teamCode),
        inLobby: Boolean(membership),
        assignedTeamCode: membership?.teamCode || null,
        shouldShowEndedPopup,
        endedPromptInteraction: interaction
            ? {
                selectedAction: interaction.selectedAction,
                seasonEndedPromptSeenAt: interaction.seasonEndedPromptSeenAt
            }
            : null,
        previousSeason: prev
            ? { _id: prev._id, seasonNumber: getSeasonNumber(prev), seasonName: prev.seasonName || `Season ${getSeasonNumber(prev)}` }
            : null,
        nextSeason: isNextEligible
            ? { _id: next._id, seasonNumber: getSeasonNumber(next), seasonName: next.seasonName || `Season ${getSeasonNumber(next)}`, selectionMode: next.selectionMode || 'USER_CHOICE' }
            : null
    };
}

/**
 * Returns ONLY Parent Tournaments the authenticated user is authorized to access.
 */
export async function getAuthorizedParentTournamentsForUser(user = {}, deps = {}) {
    const TournamentModel = deps.Tournament || Tournament;
    const SeasonModel = deps.Season || Season;
    const TournamentUserModel = deps.TournamentUser || TournamentUser;

    const userId = user.userId || null;
    const [parents, allSeasons, memberships, autoMatchStatus] = await Promise.all([
        TournamentModel.find({}).sort({ createdAt: -1 }).lean(),
        SeasonModel.find({}).sort({ seasonNumber: -1 }).lean(),
        userId ? TournamentUserModel.find({ user: userId }).lean() : Promise.resolve([]),
        deps.skipMatchApi ? Promise.resolve(null) : detectAutomaticIplMatchStatus(null, deps)
    ]);

    const seasonToParentMap = new Map(allSeasons.map(s => [String(s._id), String(s.tournamentId)]));
    const membershipsByParent = new Map();
    const membershipBySeason = new Map();
    for (const m of memberships) {
        const legacySeasonKey = !m.seasonId && m.tournament && seasonToParentMap.has(String(m.tournament))
            ? String(m.tournament)
            : null;
        const resolvedSeasonKey = m.seasonId ? String(m.seasonId) : legacySeasonKey;
        const pid = resolvedSeasonKey
            ? (seasonToParentMap.get(resolvedSeasonKey) || String(m.tournament))
            : String(m.tournament);
        if (!membershipsByParent.has(pid)) membershipsByParent.set(pid, []);
        membershipsByParent.get(pid).push(m);
        if (resolvedSeasonKey) {
            membershipBySeason.set(resolvedSeasonKey, m);
        }
    }

    const result = [];
    for (const p of parents) {
        const pMemberships = membershipsByParent.get(String(p._id)) || [];
        if (!isUserAuthorizedForParentTournament(p, user, pMemberships)) {
            continue;
        }

        const pSeasons = allSeasons.filter(s => String(s.tournamentId) === String(p._id));
        const authorizedSeasons = pSeasons.filter(s =>
            isUserAuthorizedForSeason(s, p, user, membershipBySeason.get(String(s._id)) || null)
        );

        // If user is admin, or there are open/active/visible seasons or authorized ended seasons
        if (user.role !== 'admin' && authorizedSeasons.length === 0 && pSeasons.length > 0 && pSeasons.every(s => ['CLOSED', 'ARCHIVED'].includes(s.status))) {
            continue;
        }

        const latestSeason = authorizedSeasons[0] || null;
        const latestEff = latestSeason ? computeEffectiveDisplayStatus(latestSeason, autoMatchStatus) : null;
        const activeSeasonsCount = authorizedSeasons.filter(
            (s) => !['CLOSED', 'ARCHIVED'].includes(s.status) && resolveStoredSeasonPhase(s) !== SEASON_PHASES.SEASON_ENDED
        ).length;
        const hasJoinedSeason = authorizedSeasons.some((s) => Boolean(membershipBySeason.get(String(s._id))));

        result.push({
            _id: p._id,
            name: p.name,
            slug: p.slug,
            description: p.description || '',
            logo: p.logo || null,
            status: p.status,
            createdAt: p.createdAt,
            seasonsCount: authorizedSeasons.length,
            activeSeasonsCount,
            hasJoinedSeason,
            latestSeason: latestSeason
                ? {
                    _id: latestSeason._id,
                    seasonNumber: getSeasonNumber(latestSeason),
                    seasonName: latestSeason.seasonName || `Season ${getSeasonNumber(latestSeason)}`,
                    seasonYear: latestSeason.seasonYear || null,
                    displayLabel: latestEff.displayLabel,
                    displayKey: latestEff.displayKey,
                    isLive: latestEff.isLive
                }
                : null
        });
    }

    return { tournaments: result, autoMatchStatus };
}

/**
 * Returns ONLY Child Seasons belonging to `parentTournamentId` that the user is authorized to access.
 * Never returns seasons from any other parent tournament.
 */
export async function getAuthorizedSeasonsUnderTournamentForUser(parentTournamentId, user = {}, deps = {}) {
    const TournamentModel = deps.Tournament || Tournament;
    const SeasonModel = deps.Season || Season;
    const TournamentUserModel = deps.TournamentUser || TournamentUser;
    const InteractionModel = deps.SeasonUserInteraction || SeasonUserInteraction;

    if (!hasObjectId(parentTournamentId)) {
        throw new SeasonManagementError('Invalid tournamentId format.', 400);
    }

    const parentDoc = await TournamentModel.findById(parentTournamentId).lean();
    if (!parentDoc) {
        throw new SeasonManagementError('Parent tournament not found.', 404);
    }

    const userId = user.userId || null;
    const childSeasons = await SeasonModel.find({ tournamentId: parentDoc._id }).sort({ seasonNumber: -1 }).lean();
    const childSeasonIds = childSeasons.map(s => s._id);
    const membershipQuery = childSeasonIds.length > 0
        ? {
            user: userId,
            $or: [
                { tournament: parentDoc._id },
                { seasonId: { $in: childSeasonIds } },
                { tournament: { $in: childSeasonIds }, $or: [{ seasonId: { $exists: false } }, { seasonId: null }] }
            ]
        }
        : { user: userId, tournament: parentDoc._id };

    const [memberships, interactions, autoMatchStatus] = await Promise.all([
        userId ? TournamentUserModel.find(membershipQuery).lean() : Promise.resolve([]),
        userId ? InteractionModel.find({ userId, tournamentId: parentDoc._id }).lean() : Promise.resolve([]),
        deps.skipMatchApi ? Promise.resolve(null) : detectAutomaticIplMatchStatus(null, deps)
    ]);

    const membershipMap = new Map(memberships.map(m => [String(m.seasonId || m.tournament), m]));
    if (!isUserAuthorizedForParentTournament(parentDoc, user, memberships)) {
        throw new SeasonManagementError('You are not authorized to access this tournament.', 403);
    }

    const interactionMap = new Map(interactions.map(i => [String(i.seasonId), i]));
    const siblingMap = new Map(childSeasons.map(s => [String(s._id), s]));

    const seasons = [];
    for (const s of childSeasons) {
        const membership = membershipMap.get(String(s._id)) || null;
        if (!isUserAuthorizedForSeason(s, parentDoc, user, membership)) {
            continue;
        }
        seasons.push(
            shapeSeasonCardForUser(
                s,
                parentDoc,
                membership,
                interactionMap.get(String(s._id)) || null,
                siblingMap,
                autoMatchStatus,
                user
            )
        );
    }

    return {
        tournament: parentDoc,
        seasons,
        autoMatchStatus
    };
}

/**
 * Checks entry status & first-time Season Ended popup state for `{ userId, seasonId }`.
 */
export async function getSeasonEntryStatusForUser(seasonId, user = {}, deps = {}) {
    const TournamentModel = deps.Tournament || Tournament;
    const SeasonModel = deps.Season || Season;
    const TournamentUserModel = deps.TournamentUser || TournamentUser;
    const InteractionModel = deps.SeasonUserInteraction || SeasonUserInteraction;

    if (!hasObjectId(seasonId)) {
        throw new SeasonManagementError('Invalid seasonId format.', 400);
    }

    const seasonDoc = await SeasonModel.findById(seasonId).lean();
    if (!seasonDoc) {
        throw new SeasonManagementError('Season not found.', 404);
    }

    const parentDoc = seasonDoc.tournamentId
        ? await TournamentModel.findById(seasonDoc.tournamentId).lean()
        : null;

    const userId = user.userId || null;
    let membership = null;
    if (userId) {
        membership = await TournamentUserModel.findOne({ seasonId: seasonDoc._id, user: userId }).lean();
        if (!membership) {
            membership = await TournamentUserModel.findOne({
                tournament: seasonDoc._id,
                user: userId,
                $or: [{ seasonId: { $exists: false } }, { seasonId: null }]
            }).lean();
        }
    }

    if (!isUserAuthorizedForSeason(seasonDoc, parentDoc, user, membership)) {
        throw new SeasonManagementError('You are not authorized to access this season.', 403);
    }

    const [interaction, nextResolution] = await Promise.all([
        userId ? InteractionModel.findOne({ userId, seasonId: seasonDoc._id }).lean() : Promise.resolve(null),
        resolveEligibleNextSeason(seasonDoc, deps)
    ]);

    const currentPhase = resolveStoredSeasonPhase(seasonDoc);
    const seasonEnded =
        currentPhase === SEASON_PHASES.SEASON_ENDED ||
        seasonDoc.status === TOURNAMENT_STATUSES.CLOSED ||
        seasonDoc.status === TOURNAMENT_STATUSES.ARCHIVED;

    const seasonNum = getSeasonNumber(seasonDoc);
    const shapedSeason = {
        _id: seasonDoc._id,
        seasonId: seasonDoc._id,
        tournamentId: seasonDoc.tournamentId,
        parentTournamentName: parentDoc?.name || 'Tournament',
        name: parentDoc?.name || seasonDoc.seasonName || `Season ${seasonNum}`,
        seasonName: seasonDoc.seasonName || `Season ${seasonNum}`,
        seasonNumber: seasonNum,
        season: seasonNum,
        status: seasonDoc.status,
        seasonPhase: currentPhase,
        endedAt: seasonDoc.endedAt || null,
        schedules: seasonDoc.schedules || {},
        announcements: Array.isArray(seasonDoc.announcements) ? seasonDoc.announcements.slice(-5).reverse() : []
    };

    return {
        parentTournament: parentDoc,
        season: shapedSeason,
        tournament: shapedSeason,
        seasonEnded,
        isReadOnly: seasonEnded,
        shouldShowEndedPopup: Boolean(seasonEnded && !interaction),
        interaction: interaction || null,
        nextSeason: nextResolution.nextSeason,
        nextSeasonUnavailableReason: nextResolution.reason,
        membership: membership ? { teamCode: membership.teamCode || null } : null
    };
}

/**
 * Records user interaction for Season Ended popup atomically per `{ userId, seasonId }`.
 */
export async function recordSeasonEndedPromptAction(seasonId, action, user = {}, deps = {}) {
    const TournamentModel = deps.Tournament || Tournament;
    const SeasonModel = deps.Season || Season;
    const TournamentUserModel = deps.TournamentUser || TournamentUser;
    const InteractionModel = deps.SeasonUserInteraction || SeasonUserInteraction;

    if (action !== 'ENTER_NEW_SEASON' && action !== 'VIEW_PREVIOUS_SEASON') {
        throw new SeasonManagementError('selectedAction must be "ENTER_NEW_SEASON" or "VIEW_PREVIOUS_SEASON".', 400);
    }
    if (!hasObjectId(seasonId)) {
        throw new SeasonManagementError('Invalid seasonId format.', 400);
    }
    const userId = user.userId;
    if (!userId) {
        throw new SeasonManagementError('Authenticated userId is required.', 401);
    }

    const seasonDoc = await SeasonModel.findById(seasonId).lean();
    if (!seasonDoc) {
        throw new SeasonManagementError('Season not found.', 404);
    }
    const parentDoc = seasonDoc.tournamentId
        ? await TournamentModel.findById(seasonDoc.tournamentId).lean()
        : null;

    const membership = await TournamentUserModel.findOne({ seasonId: seasonDoc._id, user: userId }).lean();
    if (!isUserAuthorizedForSeason(seasonDoc, parentDoc, user, membership)) {
        throw new SeasonManagementError('You are not authorized to access this season.', 403);
    }

    const currentPhase = resolveStoredSeasonPhase(seasonDoc);
    const seasonEnded =
        currentPhase === SEASON_PHASES.SEASON_ENDED ||
        seasonDoc.status === TOURNAMENT_STATUSES.CLOSED ||
        seasonDoc.status === TOURNAMENT_STATUSES.ARCHIVED;

    if (!seasonEnded) {
        throw new SeasonManagementError('Season Ended popup can only be acknowledged after the season has ended.', 409);
    }

    const nextResolution = await resolveEligibleNextSeason(seasonDoc, deps);
    if (action === 'ENTER_NEW_SEASON' && !nextResolution.nextSeason) {
        throw new SeasonManagementError(
            nextResolution.reason || 'The next season is not available yet for this tournament.',
            409,
            { nextSeasonAvailable: false }
        );
    }

    let interaction;
    try {
        interaction = await InteractionModel.findOneAndUpdate(
            { userId, seasonId: seasonDoc._id },
            {
                $setOnInsert: {
                    userId,
                    seasonId: seasonDoc._id,
                    tournamentId: seasonDoc.tournamentId,
                    seasonEndedPromptSeenAt: new Date(),
                    selectedAction: action
                }
            },
            { upsert: true, new: true, setDefaultsOnInsert: true }
        ).lean();
    } catch (err) {
        if (err?.code === 11000) {
            interaction = await InteractionModel.findOne({ userId, seasonId: seasonDoc._id }).lean();
        } else {
            throw err;
        }
    }

    let nextSeasonMembership = null;
    if (action === 'ENTER_NEW_SEASON' && nextResolution.nextSeason) {
        nextSeasonMembership = await TournamentUserModel.findOne({
            seasonId: nextResolution.nextSeason._id,
            user: userId
        }).lean();
    }

    return {
        success: true,
        interaction,
        nextSeason: nextResolution.nextSeason,
        nextSeasonJoined: Boolean(nextSeasonMembership),
        nextSeasonHasTeam: Boolean(nextSeasonMembership?.teamCode),
        viewMode: action === 'VIEW_PREVIOUS_SEASON' ? 'READ_ONLY' : 'ENTER_NEW_SEASON'
    };
}

// ── Read-Only Admin Activity Logs & System Settings Status ────────────────────

const SENSITIVE_KEY_PATTERN = /(password|passhash|secret|token|jwt|apikey|api_key|mongo|uri|firebase|credential|private|authorization|cookie)/i;

/**
 * Recursively redacts sensitive keys from read-only audit snapshots so secrets,
 * JWTs, credentials, or DB URIs can never leak through Activity Logs.
 */
export function redactSensitiveAuditValue(value, depth = 0) {
    if (value === null || value === undefined) return value;
    if (depth > 5) return '[Truncated]';
    if (Array.isArray(value)) {
        return value.map((item) => redactSensitiveAuditValue(item, depth + 1));
    }
    if (value instanceof Date) {
        return value.toISOString();
    }
    if (typeof value === 'object') {
        const sanitized = {};
        for (const [key, val] of Object.entries(value)) {
            if (SENSITIVE_KEY_PATTERN.test(key)) {
                sanitized[key] = '[REDACTED]';
            } else {
                sanitized[key] = redactSensitiveAuditValue(val, depth + 1);
            }
        }
        return sanitized;
    }
    if (typeof value === 'string' && value.length > 500) {
        return `${value.slice(0, 500)}…`;
    }
    return value;
}

/**
 * Aggregates read-only administrative activity entries across Parent Tournaments
 * and Child Seasons (`Tournament.auditLog`, `Season.auditLog`, `Season.phaseHistory`,
 * `Season.rtmLockSummaries`). Never mutates or deletes any audit entry.
 */
export async function getAdminActivityLogs(filters = {}, deps = {}) {
    const TournamentModel = deps.Tournament || Tournament;
    const SeasonModel = deps.Season || Season;
    const UserModel = deps.User || User;

    const filterTournamentId = filters.tournamentId ? String(filters.tournamentId).trim() : '';
    const filterSeasonId = filters.seasonId ? String(filters.seasonId).trim() : '';
    const filterAction = filters.action ? String(filters.action).trim().toUpperCase() : '';
    const filterActor = filters.actor ? String(filters.actor).trim().toLowerCase() : '';
    const dateFrom = filters.dateFrom ? new Date(filters.dateFrom) : null;
    const dateTo = filters.dateTo ? new Date(filters.dateTo) : null;
    const validFrom = dateFrom && !Number.isNaN(dateFrom.getTime()) ? dateFrom : null;
    const validTo = dateTo && !Number.isNaN(dateTo.getTime()) ? dateTo : null;
    const rawLimit = Number(filters.limit || 200);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(500, Math.floor(rawLimit)) : 200;

    const [parents, seasons] = await Promise.all([
        TournamentModel.find({})
            .select('_id name slug status auditLog')
            .lean(),
        SeasonModel.find({})
            .select('_id tournamentId seasonNumber seasonName status seasonPhase auditLog phaseHistory rtmLockSummaries')
            .lean()
    ]);

    const parentById = new Map(parents.map((p) => [String(p._id), p]));
    const seasonById = new Map(seasons.map((s) => [String(s._id), s]));

    // Collect referenced admin user IDs cleanly without loading passwords or tokens
    const actorIds = new Set();
    for (const p of parents) {
        for (const entry of p.auditLog || []) {
            if (entry?.adminId && hasObjectId(entry.adminId)) actorIds.add(String(entry.adminId));
        }
    }
    for (const s of seasons) {
        for (const entry of s.auditLog || []) {
            if (entry?.adminId && hasObjectId(entry.adminId)) actorIds.add(String(entry.adminId));
        }
        for (const ph of s.phaseHistory || []) {
            if (ph?.adminId && hasObjectId(ph.adminId)) actorIds.add(String(ph.adminId));
        }
    }

    const actorUsers = actorIds.size > 0
        ? await UserModel.find({ _id: { $in: Array.from(actorIds) } })
            .select('_id name username email role')
            .lean()
        : [];
    const actorMap = new Map(actorUsers.map((u) => [String(u._id), u]));

    const formatActor = (adminId) => {
        if (!adminId) return { id: null, label: 'System / Unknown', email: null };
        const idStr = String(adminId);
        const u = actorMap.get(idStr);
        if (!u) return { id: idStr, label: `Admin (${idStr.slice(-6)})`, email: null };
        return {
            id: idStr,
            label: u.username || u.name || u.email || `Admin (${idStr.slice(-6)})`,
            email: u.email || null
        };
    };

    const records = [];

    for (const p of parents) {
        const pid = String(p._id);
        for (let idx = 0; idx < (p.auditLog || []).length; idx += 1) {
            const entry = p.auditLog[idx];
            const actor = formatActor(entry?.adminId);
            records.push({
                id: `tournament-audit:${pid}:${entry?._id || idx}`,
                source: 'TOURNAMENT_AUDIT',
                tournamentId: pid,
                tournamentName: p.name,
                seasonId: null,
                seasonNumber: null,
                seasonName: null,
                operation: entry?.operation || 'TOURNAMENT_EVENT',
                reason: entry?.reason || '',
                affectedCollection: entry?.affectedCollection || 'Tournament',
                affectedIds: Array.isArray(entry?.affectedIds) ? entry.affectedIds.map(String) : [],
                actorId: actor.id,
                actorLabel: actor.label,
                actorEmail: actor.email,
                before: redactSensitiveAuditValue(entry?.before ?? null),
                after: redactSensitiveAuditValue(entry?.after ?? null),
                timestamp: entry?.timestamp || null
            });
        }
    }

    for (const s of seasons) {
        const sid = String(s._id);
        const pid = s.tournamentId ? String(s.tournamentId) : null;
        const parent = pid ? parentById.get(pid) : null;
        const sNum = getSeasonNumber(s);
        const sLabel = s.seasonName || `Season ${sNum}`;

        for (let idx = 0; idx < (s.auditLog || []).length; idx += 1) {
            const entry = s.auditLog[idx];
            const actor = formatActor(entry?.adminId);
            records.push({
                id: `season-audit:${sid}:${entry?._id || idx}`,
                source: 'SEASON_AUDIT',
                tournamentId: pid,
                tournamentName: parent?.name || 'Parent Tournament',
                seasonId: sid,
                seasonNumber: sNum,
                seasonName: sLabel,
                operation: entry?.operation || 'SEASON_EVENT',
                reason: entry?.reason || '',
                affectedCollection: entry?.affectedCollection || 'Season',
                affectedIds: Array.isArray(entry?.affectedIds) ? entry.affectedIds.map(String) : [],
                actorId: actor.id,
                actorLabel: actor.label,
                actorEmail: actor.email,
                before: redactSensitiveAuditValue(entry?.before ?? null),
                after: redactSensitiveAuditValue(entry?.after ?? null),
                timestamp: entry?.timestamp || null
            });
        }

        // Include phaseHistory entries only if an equivalent SEASON_PHASE_CHANGE wasn't already captured at the exact timestamp
        const existingPhaseTimestamps = new Set(
            (s.auditLog || [])
                .filter((a) => a?.operation === 'SEASON_PHASE_CHANGE' && a?.timestamp)
                .map((a) => `${new Date(a.timestamp).getTime()}:${a?.after?.seasonPhase || ''}`)
        );

        for (let idx = 0; idx < (s.phaseHistory || []).length; idx += 1) {
            const ph = s.phaseHistory[idx];
            const tsKey = ph?.timestamp ? `${new Date(ph.timestamp).getTime()}:${ph?.toPhase || ''}` : '';
            if (tsKey && existingPhaseTimestamps.has(tsKey)) continue;
            const actor = formatActor(ph?.adminId);
            records.push({
                id: `phase-history:${sid}:${ph?._id || idx}`,
                source: 'PHASE_HISTORY',
                tournamentId: pid,
                tournamentName: parent?.name || 'Parent Tournament',
                seasonId: sid,
                seasonNumber: sNum,
                seasonName: sLabel,
                operation: 'SEASON_PHASE_CHANGE',
                reason: ph?.reason || `Phase transitioned ${ph?.fromPhase || 'N/A'} -> ${ph?.toPhase || 'N/A'}`,
                affectedCollection: 'Season',
                affectedIds: [sid],
                actorId: actor.id,
                actorLabel: actor.label,
                actorEmail: actor.email,
                before: { seasonPhase: ph?.fromPhase || null, status: ph?.fromStatus || null },
                after: { seasonPhase: ph?.toPhase || null, status: ph?.toStatus || null },
                timestamp: ph?.timestamp || null
            });
        }

        for (let idx = 0; idx < (s.rtmLockSummaries || []).length; idx += 1) {
            const lockEntry = s.rtmLockSummaries[idx];
            records.push({
                id: `rtm-lock:${sid}:${lockEntry?._id || idx}`,
                source: 'RTM_LOCK_SUMMARY',
                tournamentId: pid,
                tournamentName: parent?.name || 'Parent Tournament',
                seasonId: sid,
                seasonNumber: sNum,
                seasonName: sLabel,
                operation: 'RETENTION_RTM_LOCK_SNAPSHOT',
                reason: `Retention locked & RTM cards allocated for ${lockEntry?.teamCode || 'Team'}`,
                affectedCollection: 'SeasonTeam',
                affectedIds: [sid],
                actorId: null,
                actorLabel: 'Retention Lock Workflow',
                actorEmail: null,
                before: null,
                after: redactSensitiveAuditValue({
                    teamCode: lockEntry?.teamCode,
                    retainedCount: lockEntry?.retainedCount,
                    unusedRetentionSlots: lockEntry?.unusedRetentionSlots,
                    baseRtmCards: lockEntry?.baseRtmCards,
                    adminBonusRtmCards: lockEntry?.adminBonusRtmCards,
                    finalRtmCards: lockEntry?.finalRtmCards
                }),
                timestamp: lockEntry?.lockedAt || null
            });
        }
    }

    const filtered = records
        .filter((rec) => {
            if (filterTournamentId && String(rec.tournamentId || '') !== filterTournamentId) return false;
            if (filterSeasonId && String(rec.seasonId || '') !== filterSeasonId) return false;
            if (filterAction && !String(rec.operation || '').toUpperCase().includes(filterAction)) return false;
            if (filterActor) {
                const hay = `${rec.actorLabel || ''} ${rec.actorEmail || ''} ${rec.actorId || ''}`.toLowerCase();
                if (!hay.includes(filterActor)) return false;
            }
            if (validFrom && (!rec.timestamp || new Date(rec.timestamp) < validFrom)) return false;
            if (validTo) {
                const endOfDay = new Date(validTo);
                endOfDay.setHours(23, 59, 59, 999);
                if (!rec.timestamp || new Date(rec.timestamp) > endOfDay) return false;
            }
            return true;
        })
        .sort((a, b) => {
            const ta = a.timestamp ? new Date(a.timestamp).getTime() : 0;
            const tb = b.timestamp ? new Date(b.timestamp).getTime() : 0;
            return tb - ta;
        });

    const availableActions = Array.from(new Set(records.map((r) => r.operation))).sort();
    const totalMatching = filtered.length;
    const logs = filtered.slice(0, limit).map((rec) => {
        if (rec.seasonId && !rec.seasonName) {
            const sDoc = seasonById.get(rec.seasonId);
            if (sDoc) {
                rec.seasonName = sDoc.seasonName || `Season ${getSeasonNumber(sDoc)}`;
            }
        }
        return rec;
    });

    return {
        logs,
        totalMatching,
        totalAvailable: records.length,
        availableActions
    };
}

/**
 * Returns non-sensitive configuration status and runtime overview for Admin Settings.
 * Strictly excludes all credentials, database URIs, JWT secrets, API URLs, and .env secrets.
 */
export async function getAdminSystemSettingsStatus(deps = {}) {
    const TournamentModel = deps.Tournament || Tournament;
    const SeasonModel = deps.Season || Season;
    const syncStateFn = deps.getSyncState || getSyncState;
    const urlCheckFn = deps.getLivePointsApiUrl || getLivePointsApiUrl;

    let livePointsApiConfigured = false;
    try {
        urlCheckFn();
        livePointsApiConfigured = true;
    } catch {
        livePointsApiConfigured = false;
    }

    const syncState = syncStateFn();
    const [parentTournamentsCount, seasonsCount, activeSeasonsCount] = await Promise.all([
        TournamentModel.countDocuments({}),
        SeasonModel.countDocuments({}),
        SeasonModel.countDocuments({ status: { $nin: ['CLOSED', 'ARCHIVED'] } })
    ]);

    return {
        readOnly: true,
        pointsApi: {
            livePointsApiConfigured,
            isLiveSyncRunning: Boolean(syncState?.isLive),
            activeMatchCount: Array.isArray(syncState?.activeMatches) ? syncState.activeMatches.length : 0,
            lastUpdatedAt: syncState?.lastUpdatedAt || null
        },
        systemInfo: {
            nodeVersion: process.version,
            environment: process.env.NODE_ENV || 'development',
            databaseConnected: mongoose.connection?.readyState === 1,
            dream11Separated: true,
            jwtConfigured: Boolean(process.env.JWT_SECRET),
            hierarchyCounts: {
                parentTournaments: parentTournamentsCount,
                seasons: seasonsCount,
                activeSeasons: activeSeasonsCount
            }
        }
    };
}

/**
 * Authoritatively restores a season-scoped JWT session for an authenticated user.
 * - If `hintSeasonId` is supplied, validates ONLY that exact season (never falls back to another).
 * - If `hintSeasonId` is omitted, ONLY auto-resolves for non-admins with EXACTLY ONE authorized
 *   non-closed season membership containing an assigned teamCode. Never guesses across 2+ seasons
 *   or for admins/unassigned lobby rows/closed historical seasons.
 * - Enforces live DB authorization, membership, reassignment, removal, spectator read-only,
 *   and historical closed-season read-only restrictions.
 */
export async function restoreSeasonSessionForUser(reqUser = {}, hintSeasonId = null, deps = {}) {
    const userId = reqUser?.userId || null;
    if (!userId) {
        throw new SeasonManagementError('Authentication required to restore a season session.', 401, null, 'AUTH_REQUIRED');
    }

    const TournamentModel = deps.Tournament || Tournament;
    const SeasonModel = deps.Season || Season;
    const TournamentUserModel = deps.TournamentUser || TournamentUser;
    const TeamModelLegacy = deps.Team || Team;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const UserModel = deps.User || User;
    const secret = deps.jwtSecret || process.env.JWT_SECRET;
    const callerRole = String(reqUser.role || 'user').toLowerCase();

    let targetSeasonId = hintSeasonId ? String(hintSeasonId).trim() : null;
    let seasonDoc = null;
    let parentDoc = null;
    let membership = null;

    if (targetSeasonId) {
        if (!hasObjectId(targetSeasonId)) {
            throw new SeasonManagementError('Invalid season hint. Select a tournament and season to continue.', 400, null, 'SEASON_HINT_INVALID');
        }
        seasonDoc = await SeasonModel.findById(targetSeasonId).lean();
        if (!seasonDoc) {
            throw new SeasonManagementError('Previously selected season could not be found.', 404, null, 'SEASON_NOT_FOUND');
        }
        parentDoc = seasonDoc.tournamentId
            ? await TournamentModel.findById(seasonDoc.tournamentId).lean()
            : null;
        membership = await TournamentUserModel.findOne({ seasonId: seasonDoc._id, user: userId }).lean();
        if (!membership) {
            membership = await TournamentUserModel.findOne({
                tournament: seasonDoc._id,
                user: userId,
                $or: [{ seasonId: { $exists: false } }, { seasonId: null }]
            }).lean();
        }
    } else {
        // Without an explicit hint, NEVER auto-pick a season for admins or spectators
        if (callerRole === 'admin' || callerRole === 'spectator') {
            throw new SeasonManagementError('Select a tournament and season to continue.', 404, null, 'SEASON_SELECTION_REQUIRED');
        }
        const allMemberships = await TournamentUserModel.find({ user: userId }).lean();
        const assignedMemberships = allMemberships.filter((m) => m && m.teamCode && String(m.teamCode).trim());
        if (assignedMemberships.length === 0) {
            throw new SeasonManagementError('Select a tournament and season to continue.', 404, null, 'SEASON_SELECTION_REQUIRED');
        }

        const candidateIds = assignedMemberships
            .map((m) => m.seasonId || m.tournament)
            .filter((id) => id && hasObjectId(id));
        const candidateSeasons = candidateIds.length > 0
            ? await SeasonModel.find({ _id: { $in: candidateIds } }).lean()
            : [];
        const seasonMap = new Map(candidateSeasons.map((s) => [String(s._id), s]));

        const eligible = [];
        for (const m of assignedMemberships) {
            const sid = String(m.seasonId || m.tournament || '');
            const sDoc = seasonMap.get(sid);
            if (!sDoc) continue;
            const status = sDoc.status || TOURNAMENT_STATUSES.OPEN;
            const phase = resolveStoredSeasonPhase(sDoc);
            const isClosed =
                status === TOURNAMENT_STATUSES.CLOSED ||
                status === TOURNAMENT_STATUSES.ARCHIVED ||
                phase === SEASON_PHASES.SEASON_ENDED;
            if (isClosed) continue;
            const pDoc = sDoc.tournamentId
                ? await TournamentModel.findById(sDoc.tournamentId).lean()
                : null;
            if (!isUserAuthorizedForSeason(sDoc, pDoc, reqUser, m)) continue;
            eligible.push({ seasonDoc: sDoc, parentDoc: pDoc, membership: m });
        }

        if (eligible.length !== 1) {
            throw new SeasonManagementError('Select a tournament and season to continue.', 404, null, 'SEASON_SELECTION_REQUIRED');
        }
        seasonDoc = eligible[0].seasonDoc;
        parentDoc = eligible[0].parentDoc;
        membership = eligible[0].membership;
        targetSeasonId = String(seasonDoc._id);
    }

    if (!isUserAuthorizedForSeason(seasonDoc, parentDoc, reqUser, membership)) {
        throw new SeasonManagementError('You are not authorized to access this season.', 403, null, 'SEASON_UNAUTHORIZED');
    }

    const status = seasonDoc.status || TOURNAMENT_STATUSES.OPEN;
    const phase = resolveStoredSeasonPhase(seasonDoc);
    const isReadOnly =
        status === TOURNAMENT_STATUSES.CLOSED ||
        status === TOURNAMENT_STATUSES.ARCHIVED ||
        phase === SEASON_PHASES.SEASON_ENDED;
    const parentId = parentDoc?._id || seasonDoc.tournamentId || null;
    const seasonNumber = getSeasonNumber(seasonDoc);
    const seasonName = seasonDoc.seasonName || `Season ${seasonNumber}`;
    const assignedCode = membership?.teamCode ? String(membership.teamCode).trim().toUpperCase() : null;
    const userDoc = await UserModel.findById(userId).select('username firebaseUid').lean();

    // Admin restoration keeps admin privileges strictly scoped to the selected season
    if (callerRole === 'admin') {
        const teamCode = assignedCode || 'admin';
        const teamConfig = assignedCode ? (TEAMS.find((t) => t.id === assignedCode.toLowerCase()) || {}) : {};
        const sessionId = crypto.randomUUID();
        const token = jwt.sign(
            {
                userId,
                role: 'admin',
                teamCode,
                tournamentId: parentId,
                seasonId: seasonDoc._id,
                seasonNumber,
                sessionId,
                firebaseUid: userDoc?.firebaseUid || reqUser.firebaseUid || null,
                readOnly: isReadOnly
            },
            secret,
            { expiresIn: '24h' }
        );
        return {
            success: true,
            isReadOnly,
            token,
            team: {
                ...teamConfig,
                code: teamCode,
                teamCode,
                name: teamConfig.name || 'Administrator',
                role: 'admin',
                tournamentId: parentId,
                seasonId: seasonDoc._id,
                seasonNumber,
                seasonName,
                parentTournamentName: parentDoc?.name || null,
                username: userDoc?.username || null,
                readOnly: isReadOnly
            }
        };
    }

    // Spectator stays strictly spectator (never elevated to team permissions)
    if (callerRole === 'spectator' && reqUser.seasonId && String(reqUser.seasonId) === String(seasonDoc._id)) {
        const sessionId = crypto.randomUUID();
        const token = jwt.sign(
            {
                userId,
                role: 'spectator',
                teamCode: 'spectator',
                tournamentId: parentId,
                seasonId: seasonDoc._id,
                seasonNumber,
                sessionId,
                firebaseUid: userDoc?.firebaseUid || reqUser.firebaseUid || null,
                readOnly: isReadOnly
            },
            secret,
            { expiresIn: '24h' }
        );
        return {
            success: true,
            isReadOnly,
            token,
            team: {
                name: 'Spectator',
                role: 'spectator',
                code: 'spectator',
                teamCode: 'spectator',
                tournamentId: parentId,
                seasonId: seasonDoc._id,
                seasonNumber,
                seasonName,
                parentTournamentName: parentDoc?.name || null,
                remainingPurse: 0,
                squadSize: 0,
                overseasCount: 0,
                username: userDoc?.username || null,
                readOnly: isReadOnly
            }
        };
    }

    // Regular participant without an assigned franchise must go to team lobby (Wait / Select)
    if (!assignedCode) {
        throw new SeasonManagementError(
            'Select or wait for a franchise assignment before entering this season.',
            409,
            { seasonId: String(seasonDoc._id), parentTournamentId: parentId ? String(parentId) : null },
            'TEAM_SELECTION_REQUIRED'
        );
    }

    const usesLegacy = Boolean(seasonDoc.usesLegacyCollections || seasonDoc.isDefaultLegacy);
    const ActiveTeamModel = usesLegacy ? TeamModelLegacy : SeasonTeamModel;
    const scopeFilter = usesLegacy ? { code: assignedCode } : { seasonId: seasonDoc._id, code: assignedCode };
    const dbTeam = await ActiveTeamModel.findOne(scopeFilter).lean();
    if (!dbTeam) {
        throw new SeasonManagementError(
            'Assigned franchise record could not be found for this season.',
            404,
            { seasonId: String(seasonDoc._id) },
            'SEASON_NOT_FOUND'
        );
    }

    const sessionId = dbTeam.activeSessionId || crypto.randomUUID();
    const teamConfig = TEAMS.find((t) => t.id === assignedCode.toLowerCase()) || {};
    const token = jwt.sign(
        {
            userId,
            role: 'team',
            teamCode: dbTeam.code,
            tournamentId: parentId,
            seasonId: seasonDoc._id,
            seasonNumber,
            sessionId,
            firebaseUid: userDoc?.firebaseUid || reqUser.firebaseUid || null,
            readOnly: isReadOnly
        },
        secret,
        { expiresIn: '24h' }
    );

    return {
        success: true,
        isReadOnly,
        token,
        team: {
            ...teamConfig,
            remainingPurse: dbTeam.remainingPurse,
            squadSize: dbTeam.squadSize,
            overseasCount: dbTeam.overseasCount,
            role: 'team',
            code: dbTeam.code,
            teamCode: dbTeam.code,
            tournamentId: parentId,
            seasonId: seasonDoc._id,
            seasonNumber,
            seasonName,
            parentTournamentName: parentDoc?.name || null,
            logo: resolveTeamLogo(dbTeam.code, dbTeam.logo),
            username: userDoc?.username || null,
            readOnly: isReadOnly
        }
    };
}
