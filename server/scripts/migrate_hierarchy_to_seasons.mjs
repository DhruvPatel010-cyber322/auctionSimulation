/**
 * Safe, Idempotent, Recoverable Multi-Tournament -> Child Season Migration Script.
 *
 * 4-Stage Recoverable State Machine (handles MongoDB's DDL-outside-transaction constraint
 * and prevents E11000 / IndexOptionsConflict collisions when migrating populated data):
 *
 *   Pre-Flight Validation:
 *     - Validates optional explicit `groupingOverrides` (never guesses unlinked competitions by name).
 *     - Verifies any existing `legacy_flat_tournaments_backup` records match source flat docs.
 *     - Verifies any pre-existing Parent `Tournament` or Child `Season` records do not conflict.
 *
 *   Stage 1 (Transaction):
 *     - Upsert raw non-parent `tournaments` docs verbatim to `legacy_flat_tournaments_backup`.
 *     - Insert Parent `Tournament` docs & Child `Season` docs (preserving edition `_id`s).
 *     - Backfill ONLY `seasonId` (where missing or null) across season-scoped collections.
 *       (Old `tournamentId` / `tournament` values stay unchanged so flat unique indexes stay valid.)
 *     - Persist migration state & backfill map in `_migration_state`.
 *
 *   Stage 2 (Additive DDL, outside transaction):
 *     - Create new `seasonId`-scoped unique & query indexes via `createIndex` (NEVER `syncIndexes()`).
 *     - Defers `seasonauctionstates.tournamentId_1` (non-unique) until Stage 3 drops the old unique
 *       `seasonauctionstates.tournamentId_1` so MongoDB never hits IndexOptionsConflict (code 85).
 *     - Both old and new unique constraints coexist safely; unrelated indexes remain untouched.
 *
 *   Stage 3 (Targeted DDL, outside transaction):
 *     - Drop ONLY the 7 superseded flat unique indexes (idempotent if already absent).
 *     - Create deferred non-unique `seasonauctionstates.tournamentId_1` query index.
 *
 *   Stage 4 (Transaction):
 *     - Verify every flat doc to delete has BOTH a verified backup AND a matching Child `Season`,
 *       and zero scoped records remain without `seasonId`.
 *     - Rewrite `tournamentId` / `tournament` to `parentTournamentId` matched by `seasonId`.
 *     - Remove migrated non-parent docs from `tournaments`.
 *     - Mark `_migration_state` as `COMPLETED`.
 *
 * Safety:
 *   - Runs in `--dry-run` mode by default. Pass `--execute` to apply changes.
 *   - Uses ONLY STAGING_MONGO_URI or TARGET_MONGO_URI (never auto-reads MONGO_URI / DREAM11_MONGO_URI).
 */
import mongoose from 'mongoose';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export const MIGRATION_STATE_ID = 'hierarchy_to_seasons_v1';
export const TOURNAMENT_USERS_BACKUP_COL = 'legacy_tournamentusers_backup';
export const SEASON_SCOPED_BACKUP_COL = 'legacy_season_scoped_backup';

export const SEASON_SCOPED_COLLECTIONS = [
    'seasonteams',
    'seasonplayers',
    'seasonauctionstates',
    'seasontrades',
    'seasonuserinteractions'
];

export const OBSOLETE_FLAT_UNIQUE_INDEXES = [
    ['tournaments', 'isDefaultLegacy_1'],
    ['seasonteams', 'tournamentId_1_code_1'],
    ['seasonplayers', 'tournamentId_1_masterPlayerId_1'],
    ['seasonauctionstates', 'tournamentId_1'],
    ['tournamentusers', 'tournament_1_user_1'],
    ['tournamentusers', 'tournament_1_teamCode_1'],
    ['seasonuserinteractions', 'userId_1_tournamentId_1']
];

export const SEASON_SCOPED_CONFLICT_INDEX_NAMES = [
    ['seasonteams', 'seasonId_1_code_1'],
    ['seasonplayers', 'seasonId_1_globalPlayerId_1'],
    ['seasonplayers', 'seasonId_1_masterPlayerId_1'],
    ['seasonauctionstates', 'seasonId_1'],
    ['seasonuserinteractions', 'userId_1_seasonId_1'],
    ['tournamentusers', 'seasonId_1_user_1'],
    ['tournamentusers', 'seasonId_1_teamCode_1']
];

export const REPLACEMENT_INDEX_SPECS = [
    { collection: 'tournaments', keys: { slug: 1 }, options: { name: 'slug_1', unique: true, sparse: true } },
    { collection: 'seasons', keys: { tournamentId: 1, seasonNumber: 1 }, options: { name: 'tournamentId_1_seasonNumber_1', unique: true } },
    { collection: 'seasons', keys: { tournamentId: 1, seasonName: 1 }, options: { name: 'tournamentId_1_seasonName_1', unique: true, partialFilterExpression: { seasonName: { $type: 'string' } } } },
    { collection: 'seasons', keys: { isDefaultLegacy: 1 }, options: { name: 'isDefaultLegacy_1', unique: true, partialFilterExpression: { isDefaultLegacy: true } } },
    { collection: 'seasonteams', keys: { seasonId: 1, code: 1 }, options: { name: 'seasonId_1_code_1', unique: true } },
    { collection: 'seasonteams', keys: { tournamentId: 1, season: 1, code: 1 }, options: { name: 'tournamentId_1_season_1_code_1' } },
    { collection: 'seasonplayers', keys: { seasonId: 1, globalPlayerId: 1 }, options: { name: 'seasonId_1_globalPlayerId_1', unique: true, partialFilterExpression: { globalPlayerId: { $type: 'objectId' } } } },
    { collection: 'seasonplayers', keys: { seasonId: 1, masterPlayerId: 1 }, options: { name: 'seasonId_1_masterPlayerId_1', unique: true, partialFilterExpression: { masterPlayerId: { $type: 'objectId' } } } },
    { collection: 'seasonplayers', keys: { seasonId: 1, status: 1 }, options: { name: 'seasonId_1_status_1' } },
    { collection: 'seasonplayers', keys: { seasonId: 1, soldToTeam: 1 }, options: { name: 'seasonId_1_soldToTeam_1' } },
    { collection: 'seasonplayers', keys: { seasonId: 1, soldToTeam: 1, hasBeenTraded: 1 }, options: { name: 'seasonId_1_soldToTeam_1_hasBeenTraded_1' } },
    { collection: 'seasonplayers', keys: { tournamentId: 1, seasonId: 1 }, options: { name: 'tournamentId_1_seasonId_1' } },
    { collection: 'seasonauctionstates', keys: { seasonId: 1 }, options: { name: 'seasonId_1', unique: true } },
    { collection: 'seasontrades', keys: { seasonId: 1, status: 1 }, options: { name: 'seasonId_1_status_1' } },
    { collection: 'seasontrades', keys: { tournamentId: 1, seasonId: 1 }, options: { name: 'tournamentId_1_seasonId_1' } },
    { collection: 'seasonuserinteractions', keys: { userId: 1, seasonId: 1 }, options: { name: 'userId_1_seasonId_1', unique: true } },
    { collection: 'tournamentusers', keys: { seasonId: 1, user: 1 }, options: { name: 'seasonId_1_user_1', unique: true } },
    { collection: 'tournamentusers', keys: { seasonId: 1, teamCode: 1 }, options: { name: 'seasonId_1_teamCode_1', unique: true, partialFilterExpression: { teamCode: { $type: 'string' } } } }
];

// Same key `{ tournamentId: 1 }` as obsolete unique `seasonauctionstates.tournamentId_1` — must run AFTER Stage 3 drop
export const POST_DROP_INDEX_SPECS = [
    { collection: 'seasonauctionstates', keys: { tournamentId: 1 }, options: { name: 'tournamentId_1' } }
];

function deriveParentName(rootDoc) {
    const raw = String(rootDoc?.name || 'Fantasy League').trim();
    const cleaned = raw
        .replace(/\b(season|s)\s*\d+\b/i, '')
        .replace(/[-–:|]+$/g, '')
        .trim();
    return cleaned || raw;
}

function makeSlug(name, seedId) {
    const base = String(name || 'tournament')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
    return `${base || 'tournament'}-${String(seedId).slice(-6)}`;
}

function sameId(a, b) {
    return (a ? String(a) : null) === (b ? String(b) : null);
}

const VALID_SEASON_STATUSES = new Set(['OPEN', 'ACTIVE', 'RUNNING', 'CLOSED', 'ARCHIVED']);

function resolveHistoricalStatusAndPhase(sourceDoc = {}, override = null) {
    const rawStatus = String(override?.status ?? sourceDoc?.status ?? 'OPEN').trim().toUpperCase();
    let status = VALID_SEASON_STATUSES.has(rawStatus)
        ? rawStatus
        : (rawStatus === 'COMPLETED' ? 'CLOSED' : 'OPEN');

    const explicitPhase = override?.seasonPhase ?? sourceDoc?.seasonPhase ?? null;
    const endedAt = override?.endedAt !== undefined ? override.endedAt : (sourceDoc?.endedAt || null);
    const endedBy = override?.endedBy !== undefined ? override.endedBy : (sourceDoc?.endedBy || null);
    const isEnded = status === 'CLOSED' || status === 'ARCHIVED' || Boolean(endedAt) || Boolean(sourceDoc?.isEnded);

    if (rawStatus === 'COMPLETED' && !sourceDoc?.status) {
        status = 'CLOSED';
    }

    const seasonPhase = explicitPhase || (isEnded ? 'SEASON_ENDED' : 'NOT_STARTED');
    return { status, seasonPhase, endedAt, endedBy };
}

function buildSeasonDocFromSource(sourceDoc, {
    seasonId,
    parentId,
    seasonNum,
    isLegacyS1,
    override = null
}) {
    const { status, seasonPhase, endedAt, endedBy } = resolveHistoricalStatusAndPhase(sourceDoc, override);
    const createdYear = sourceDoc?.createdAt ? new Date(sourceDoc.createdAt).getFullYear() : new Date().getFullYear();

    const seasonDoc = {
        _id: seasonId,
        tournamentId: parentId,
        seasonNumber: seasonNum,
        seasonName: override?.seasonName || sourceDoc?.seasonName || `Season ${seasonNum}`,
        seasonYear: override?.seasonYear || sourceDoc?.seasonYear || createdYear,
        description: sourceDoc?.description || '',
        accessCode: override?.accessCode || sourceDoc?.accessCode || crypto.randomBytes(3).toString('hex').toUpperCase(),
        selectionMode: sourceDoc?.selectionMode || sourceDoc?.config?.defaultSelectionMode || 'USER_CHOICE',
        createdBy: sourceDoc?.createdBy || null,
        status,
        seasonPhase,
        isDefaultLegacy: isLegacyS1,
        usesLegacyCollections: isLegacyS1,
        previousSeasonId: sourceDoc?.previousTournamentId || null,
        nextSeasonId: sourceDoc?.nextTournamentId || null,
        isPlayingXILocked: Boolean(sourceDoc?.isPlayingXILocked),
        isCaptaincyLocked: Boolean(sourceDoc?.isCaptaincyLocked),
        currentWeek: Number(sourceDoc?.currentWeek || 1),
        weekStartTime: sourceDoc?.weekStartTime || null,
        weekData: sourceDoc?.weekData || [],
        retentionLocked: Boolean(sourceDoc?.retentionLocked),
        retentionConversionAppliedAt: sourceDoc?.retentionConversionAppliedAt || null,
        rtmLockSummaries: sourceDoc?.rtmLockSummaries || [],
        retentionConfig: sourceDoc?.retentionConfig || { maxRetentions: null, baseRtmCards: null, pricingMode: null, predefinedSlotPrices: [] },
        schedules: sourceDoc?.schedules || {},
        announcements: sourceDoc?.announcements || [],
        phaseUpdatedAt: sourceDoc?.phaseUpdatedAt || null,
        phaseUpdatedBy: sourceDoc?.phaseUpdatedBy || null,
        phaseHistory: sourceDoc?.phaseHistory || [],
        endedAt,
        endedBy,
        allowedUserIds: sourceDoc?.allowedUserIds || [],
        auditLog: sourceDoc?.auditLog || [],
        createdAt: sourceDoc?.createdAt || new Date(),
        updatedAt: new Date()
    };

    if (sourceDoc?.auctionConfig) {
        seasonDoc.auctionConfig = sourceDoc.auctionConfig;
    }
    return seasonDoc;
}

async function getCollectionIndexesSafe(col) {
    if (typeof col.indexes === 'function') {
        return await col.indexes();
    }
    if (typeof col.listIndexes === 'function') {
        const res = await col.listIndexes();
        return typeof res?.toArray === 'function' ? await res.toArray() : res;
    }
    return [];
}

function stableJson(val) {
    if (val === null || typeof val !== 'object') return JSON.stringify(val);
    if (Array.isArray(val)) return `[${val.map(stableJson).join(',')}]`;
    const keys = Object.keys(val).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${stableJson(val[k])}`).join(',')}}`;
}

/**
 * Collects positive database evidence for any already-converted parent tournament
 * (`isParentTournament: true`) that currently has 0 child `Season` documents,
 * plus any existing `Season`s whose records still lack `seasonId`.
 * NEVER associates empty parent tournaments with legacy data without positive evidence.
 */
export async function collectParentRecoveryEvidence(
    db,
    parentDocs = [],
    existingSeasons = [],
    existingState = null,
    groupingOverrides = null
) {
    const seasonsByParent = new Map();
    const seasonById = new Map();
    for (const s of existingSeasons) {
        seasonById.set(String(s._id), s);
        const pid = String(s.tournamentId);
        if (!seasonsByParent.has(pid)) seasonsByParent.set(pid, []);
        seasonsByParent.get(pid).push(s);
    }

    const emptyParents = parentDocs.filter(p => (seasonsByParent.get(String(p._id))?.length || 0) === 0);
    const byParentId = {};
    const orphanSeasonBackfills = [];
    let hasUnbackfilledRecords = false;

    const allTuDocs = await db.collection('tournamentusers').find({}).toArray();
    const scopedByCol = new Map();
    for (const colName of SEASON_SCOPED_COLLECTIONS) {
        scopedByCol.set(colName, await db.collection(colName).find({}).toArray());
    }
    const flatBackups = await db.collection('legacy_flat_tournaments_backup').find({}).toArray();
    const legacyTeamsCount = (await db.collection('teams').find({}).toArray()).length;
    const legacyPlayersCount = (await db.collection('players').find({}).toArray()).length;
    const legacyAuctionCount = (await db.collection('auctionstates').find({}).toArray()).length;
    const legacyTradesCount = (await db.collection('trades').find({}).toArray()).length;
    const hasLegacyCollections = (legacyTeamsCount + legacyPlayersCount + legacyAuctionCount + legacyTradesCount) > 0;

    // Detect existing seasons whose legacy flat refs still lack seasonId
    for (const s of existingSeasons) {
        const sidStr = String(s._id);
        const missingTu = allTuDocs.some(tu => String(tu.tournament) === sidStr && !tu.seasonId);
        let missingScoped = false;
        for (const docs of scopedByCol.values()) {
            if (docs.some(d => String(d.tournamentId) === sidStr && !d.seasonId)) {
                missingScoped = true;
                break;
            }
        }
        if (missingTu || missingScoped) {
            hasUnbackfilledRecords = true;
            orphanSeasonBackfills.push({
                oldFlatTournamentId: s._id,
                seasonId: s._id,
                parentTournamentId: s.tournamentId,
                seasonNumber: Number(s.seasonNumber || 1)
            });
        }
    }

    const stateBackfills = Array.isArray(existingState?.childBackfills) ? existingState.childBackfills : [];
    const backupById = new Map(flatBackups.map(b => [String(b._id), b]));

    const positiveParentCandidates = [];

    for (const p of emptyParents) {
        const pidStr = String(p._id);
        const override = groupingOverrides?.[pidStr] || null;
        const explicitOverride = Boolean(
            override && (override.recoverMissingSeason === true || override.seasonNumber !== undefined || override.isDefaultLegacy === true)
        );

        const matchingTu = allTuDocs.filter(
            tu => String(tu.tournament) === pidStr && (!tu.seasonId || !seasonById.has(String(tu.seasonId)))
        );
        const matchingScoped = [];
        for (const [colName, docs] of scopedByCol.entries()) {
            for (const d of docs) {
                if (String(d.tournamentId) === pidStr && (!d.seasonId || !seasonById.has(String(d.seasonId)))) {
                    matchingScoped.push({ colName, doc: d });
                }
            }
        }

        const stateBf = stateBackfills.find(
            bf => String(bf.parentTournamentId) === pidStr && !seasonById.has(String(bf.seasonId))
        ) || null;

        let backupDoc = backupById.get(pidStr) || null;
        if (!backupDoc && stateBf?.recoveryBackupId) {
            backupDoc = backupById.get(String(stateBf.recoveryBackupId)) || null;
        }
        if (!backupDoc && stateBf?.oldFlatTournamentId) {
            backupDoc = backupById.get(String(stateBf.oldFlatTournamentId)) || null;
        }
        if (!backupDoc && Array.isArray(p.auditLog)) {
            for (const entry of p.auditLog) {
                if (Array.isArray(entry?.affectedIds)) {
                    const hit = entry.affectedIds.find(aid => backupById.has(String(aid)));
                    if (hit) {
                        backupDoc = backupById.get(String(hit)) || null;
                        break;
                    }
                }
            }
        }

        const hasDbEvidence = matchingTu.length > 0 || matchingScoped.length > 0 || Boolean(stateBf) || Boolean(backupDoc);
        const hasPositiveEvidence = explicitOverride || hasDbEvidence;

        const evidenceReasons = [];
        if (explicitOverride) evidenceReasons.push('EXPLICIT_OVERRIDE');
        if (matchingTu.length > 0) evidenceReasons.push(`TOURNAMENT_USERS(${matchingTu.length})`);
        if (matchingScoped.length > 0) evidenceReasons.push(`SEASON_SCOPED_RECORDS(${matchingScoped.length})`);
        if (stateBf) evidenceReasons.push('MIGRATION_STATE_BACKFILL');
        if (backupDoc) evidenceReasons.push('FLAT_TOURNAMENT_BACKUP');

        const preferredSeasonId = stateBf?.seasonId
            || (backupDoc && String(backupDoc._id) !== pidStr ? backupDoc._id : null);

        const entry = {
            parentId: p._id,
            hasPositiveEvidence,
            evidenceReasons,
            matchingTuCount: matchingTu.length,
            matchingScopedCount: matchingScoped.length,
            backupDoc,
            stateBackfill: stateBf,
            preferredSeasonId,
            override,
            hasUnbackfilledRecords: matchingTu.some(tu => !tu.seasonId) || matchingScoped.some(m => !m.doc.seasonId),
            soleHistoricalLegacyClaim: false
        };

        byParentId[pidStr] = entry;
        if (hasPositiveEvidence) {
            positiveParentCandidates.push(entry);
            if (entry.hasUnbackfilledRecords) hasUnbackfilledRecords = true;
        }
    }

    // Mark soleHistoricalLegacyClaim ONLY when legacy singleton data exists, no Season owns it yet,
    // and exactly ONE empty parent with positive non-scoped DB evidence has a non-conflicting legacy claim
    const legacyAlreadyOwned = existingSeasons.some(s => s.isDefaultLegacy === true || s.usesLegacyCollections === true);
    if (hasLegacyCollections && !legacyAlreadyOwned) {
        const legacyCandidates = positiveParentCandidates.filter(c =>
            c.override?.isDefaultLegacy !== false &&
            (!c.backupDoc || c.backupDoc.isDefaultLegacy !== false) &&
            c.matchingScopedCount === 0
        );
        if (legacyCandidates.length === 1) {
            legacyCandidates[0].soleHistoricalLegacyClaim = true;
        }
    }

    return {
        byParentId,
        orphanSeasonBackfills,
        hasUnbackfilledRecords,
        hasLegacyCollections
    };
}

/**
 * Pure deterministic planner: groups legacy flat tournament documents into
 * Parent Tournaments + Child Seasons without mutating inputs.
 * Also plans safe missing-season recovery ONLY for already-converted Parent Tournaments
 * that have positive evidence in `recoveryEvidence` or `groupingOverrides`.
 */
export function planHierarchyMigration(
    flatDocs = [],
    existingParentTournaments = [],
    existingSeasons = [],
    groupingOverrides = null,
    recoveryEvidence = null
) {
    const byId = new Map(flatDocs.map(d => [String(d._id), d]));
    const existingSeasonById = new Map(existingSeasons.map(s => [String(s._id), s]));
    const parentBySlug = new Map(existingParentTournaments.map(p => [String(p.slug), p]));

    const visited = new Set();
    const chains = [];

    for (const doc of flatDocs) {
        const startId = String(doc._id);
        if (visited.has(startId)) continue;

        const queue = [startId];
        const component = [];
        const startOverrideKey = groupingOverrides?.[startId]?.parentKey || null;

        while (queue.length > 0) {
            const curId = queue.shift();
            if (visited.has(curId)) continue;
            const curDoc = byId.get(curId);
            if (!curDoc) continue;
            visited.add(curId);
            component.push(curDoc);

            if (curDoc.previousTournamentId && byId.has(String(curDoc.previousTournamentId))) {
                queue.push(String(curDoc.previousTournamentId));
            }
            if (curDoc.nextTournamentId && byId.has(String(curDoc.nextTournamentId))) {
                queue.push(String(curDoc.nextTournamentId));
            }
            for (const candidate of flatDocs) {
                const cid = String(candidate._id);
                if (
                    String(candidate.previousTournamentId) === curId ||
                    String(candidate.nextTournamentId) === curId ||
                    (startOverrideKey && groupingOverrides?.[cid]?.parentKey === startOverrideKey)
                ) {
                    queue.push(cid);
                }
            }
        }

        component.sort((a, b) => Number(a.season || 1) - Number(b.season || 1));
        chains.push(component);
    }

    const parentInserts = [];
    const seasonInserts = [];
    const childBackfills = [];
    const conflicts = [];
    const hasExplicitLegacy = flatDocs.some(d => d.isDefaultLegacy === true);
    const alreadyMigratedLegacy = existingSeasons.some(s => s.isDefaultLegacy === true || s.usesLegacyCollections === true);
    let legacyAssigned = alreadyMigratedLegacy;

    for (const chain of chains) {
        const root = chain[0];
        const overrideForRoot = groupingOverrides?.[String(root._id)] || null;
        const parentName = overrideForRoot?.parentName || deriveParentName(root);
        const deterministicSlug = makeSlug(parentName, root._id);

        const existingParent = parentBySlug.get(deterministicSlug);
        if (existingParent) {
            if (existingParent.isParentTournament !== true || existingParent.name !== parentName) {
                conflicts.push(
                    `Existing parent tournament ${existingParent._id} (slug=${deterministicSlug}) conflicts with planned parent "${parentName}"`
                );
            }
        }

        const parentId = existingParent ? existingParent._id : new mongoose.Types.ObjectId();

        if (!existingParent) {
            const parentDoc = {
                _id: parentId,
                name: parentName,
                slug: deterministicSlug,
                description: root.description || '',
                logo: null,
                config: {
                    leagueType: 'IPL',
                    defaultSelectionMode: root.selectionMode || 'USER_CHOICE',
                    defaultPurse: 120,
                    maxSquadSize: 25,
                    maxOverseas: 8
                },
                status: 'ACTIVE',
                isActive: true,
                isParentTournament: true,
                createdBy: root.createdBy || null,
                allowedUserIds: root.allowedUserIds || [],
                auditLog: [{
                    adminId: root.createdBy || null,
                    operation: 'HIERARCHY_MIGRATION_CREATE_PARENT',
                    reason: `Grouped ${chain.length} flat edition(s) under parent tournament`,
                    affectedIds: chain.map(c => String(c._id)),
                    timestamp: new Date()
                }],
                createdAt: root.createdAt || new Date(),
                updatedAt: new Date()
            };
            parentInserts.push(parentDoc);
            parentBySlug.set(deterministicSlug, parentDoc);
        }

        const usedNumbers = new Set(
            existingSeasons
                .filter(s => String(s.tournamentId) === String(parentId))
                .map(s => Number(s.seasonNumber))
        );

        for (const oldDoc of chain) {
            const existingSeason = existingSeasonById.get(String(oldDoc._id)) || null;
            const overrideNum = groupingOverrides?.[String(oldDoc._id)]?.seasonNumber;
            let seasonNum = Number(overrideNum ?? oldDoc.season ?? 1);
            if (!existingSeason) {
                while (usedNumbers.has(seasonNum)) {
                    seasonNum += 1;
                }
                usedNumbers.add(seasonNum);
            } else {
                if (!sameId(existingSeason.tournamentId, parentId)) {
                    conflicts.push(
                        `Existing Season ${existingSeason._id} has tournamentId=${existingSeason.tournamentId} which conflicts with planned parent ${parentId}`
                    );
                }
                if (Number(existingSeason.seasonNumber) !== Number(oldDoc.season || 1) && overrideNum === undefined) {
                    conflicts.push(
                        `Existing Season ${existingSeason._id} has seasonNumber=${existingSeason.seasonNumber} which conflicts with flat doc season=${oldDoc.season || 1}`
                    );
                }
                seasonNum = Number(existingSeason.seasonNumber);
            }

            const overrideForDoc = groupingOverrides?.[String(oldDoc._id)] || null;
            let isLegacyS1 = false;
            if (oldDoc.isDefaultLegacy === true || overrideForDoc?.isDefaultLegacy === true) {
                isLegacyS1 = true;
                legacyAssigned = true;
            } else if (
                !hasExplicitLegacy &&
                !legacyAssigned &&
                oldDoc.isDefaultLegacy !== false &&
                overrideForDoc?.isDefaultLegacy !== false &&
                seasonNum === 1 &&
                !oldDoc.retentionConfig?.pricingMode
            ) {
                isLegacyS1 = true;
                legacyAssigned = true;
            }

            const { status, seasonPhase, endedAt, endedBy } = resolveHistoricalStatusAndPhase(oldDoc, overrideForDoc);
            const seasonDoc = buildSeasonDocFromSource(
                { ...oldDoc, status, seasonPhase, endedAt, endedBy },
                {
                    seasonId: oldDoc._id,
                    parentId,
                    seasonNum,
                    isLegacyS1,
                    override: overrideForDoc
                }
            );

            if (!existingSeason) {
                seasonInserts.push(seasonDoc);
            }

            childBackfills.push({
                oldFlatTournamentId: oldDoc._id,
                seasonId: oldDoc._id,
                parentTournamentId: parentId,
                seasonNumber: seasonNum
            });
        }
    }

    // Safely recover missing Child Season 1 ONLY for already-converted Parent Tournaments with positive evidence
    const unlinkedEmptyParentIds = [];
    const recoveredParentIds = [];
    const seasonsByParent = new Map();
    for (const s of [...existingSeasons, ...seasonInserts]) {
        const pid = String(s.tournamentId);
        if (!seasonsByParent.has(pid)) seasonsByParent.set(pid, []);
        seasonsByParent.get(pid).push(s);
    }

    for (const parentDoc of existingParentTournaments) {
        const pidStr = String(parentDoc._id);
        if ((seasonsByParent.get(pidStr)?.length || 0) > 0) continue;

        const ev = recoveryEvidence?.byParentId?.[pidStr] || null;
        const override = groupingOverrides?.[pidStr] || ev?.override || null;
        const hasPositive = Boolean(
            ev?.hasPositiveEvidence ||
            (override && (override.recoverMissingSeason === true || override.seasonNumber !== undefined || override.isDefaultLegacy === true))
        );

        if (!hasPositive) {
            unlinkedEmptyParentIds.push(parentDoc._id);
            continue;
        }

        const existingLegacyOwner = existingSeasons.find(s => s.isDefaultLegacy === true || s.usesLegacyCollections === true)
            || seasonInserts.find(s => s.isDefaultLegacy === true || s.usesLegacyCollections === true);
        if (override?.isDefaultLegacy === true && existingLegacyOwner && !sameId(existingLegacyOwner.tournamentId, parentDoc._id)) {
            conflicts.push(
                `Cannot mark recovered Season for parent ${parentDoc._id} (${parentDoc.name}) as isDefaultLegacy because Season ${existingLegacyOwner._id} already owns legacy status`
            );
            continue;
        }

        let isLegacyS1 = false;
        if (!existingLegacyOwner && !legacyAssigned) {
            if (override?.isDefaultLegacy === true || ev?.backupDoc?.isDefaultLegacy === true || ev?.soleHistoricalLegacyClaim === true) {
                isLegacyS1 = true;
                legacyAssigned = true;
            }
        }

        const sourceDoc = ev?.backupDoc || parentDoc;
        const seasonNum = Number(override?.seasonNumber ?? ev?.backupDoc?.season ?? 1);
        const seasonId = ev?.preferredSeasonId || new mongoose.Types.ObjectId();

        // Check existing Season collision by ID or (tournamentId, seasonNumber)
        if (existingSeasonById.has(String(seasonId))) {
            continue;
        }

        const seasonDoc = buildSeasonDocFromSource(sourceDoc, {
            seasonId,
            parentId: parentDoc._id,
            seasonNum,
            isLegacyS1,
            override: {
                seasonName: override?.seasonName || ev?.backupDoc?.seasonName || `${parentDoc.name} Season ${seasonNum}`,
                ...override
            }
        });

        seasonInserts.push(seasonDoc);
        recoveredParentIds.push(parentDoc._id);
        childBackfills.push({
            oldFlatTournamentId: parentDoc._id,
            seasonId,
            parentTournamentId: parentDoc._id,
            seasonNumber: seasonNum,
            isParentRecovery: true,
            ...(ev?.backupDoc ? { recoveryBackupId: ev.backupDoc._id } : {})
        });
    }

    // Append orphan backfills for already-created seasons whose old flat ID still needs seasonId backfill
    if (Array.isArray(recoveryEvidence?.orphanSeasonBackfills)) {
        for (const ob of recoveryEvidence.orphanSeasonBackfills) {
            if (!childBackfills.some(bf => String(bf.seasonId) === String(ob.seasonId))) {
                childBackfills.push(ob);
            }
        }
    }

    return {
        parentInserts,
        seasonInserts,
        childBackfills,
        conflicts,
        recoveredParentIds,
        unlinkedEmptyParentIds
    };
}

function validateBackupMatchesRaw(existingBackup, rawDoc) {
    if (!existingBackup) return true;
    if (String(existingBackup._id) !== String(rawDoc._id)) return false;
    if ((existingBackup.name || null) !== (rawDoc.name || null)) return false;
    if (Number(existingBackup.season || 1) !== Number(rawDoc.season || 1)) return false;
    if (Boolean(existingBackup.isDefaultLegacy) !== Boolean(rawDoc.isDefaultLegacy)) return false;
    if (!sameId(existingBackup.previousTournamentId, rawDoc.previousTournamentId)) return false;
    if (!sameId(existingBackup.nextTournamentId, rawDoc.nextTournamentId)) return false;
    if ((existingBackup.status || null) !== (rawDoc.status || null)) return false;
    return true;
}

/**
 * Executes (or dry-runs) the 4-stage recoverable hierarchy migration against `db`.
 * Supports injected hooks (`stopAfterStage`, `stopAfterCreateIndexCount`, `stopAfterDropIndexCount`, `failInStage4`)
 * for deterministic crash/resume testing.
 */
export async function executeHierarchyMigration({
    db,
    startSession,
    execute = false,
    groupingOverrides = null,
    stopAfterStage = null,
    stopAfterCreateIndexCount = null,
    stopAfterDropIndexCount = null,
    failInStage4 = false,
    logger = console
}) {
    const tournamentsCol = db.collection('tournaments');
    const seasonsCol = db.collection('seasons');
    const backupCol = db.collection('legacy_flat_tournaments_backup');
    const stateCol = db.collection('_migration_state');

    const allTourDocs = await tournamentsCol.find({}).toArray();
    const flatDocs = allTourDocs.filter(d => d.isParentTournament !== true);
    const parentDocs = allTourDocs.filter(d => d.isParentTournament === true);
    const existingSeasons = await seasonsCol.find({}).toArray();
    const existingState = await stateCol.findOne({ _id: MIGRATION_STATE_ID });
    const recoveryEvidence = await collectParentRecoveryEvidence(
        db,
        parentDocs,
        existingSeasons,
        existingState,
        groupingOverrides
    );

    const plan = planHierarchyMigration(
        flatDocs,
        parentDocs,
        existingSeasons,
        groupingOverrides,
        recoveryEvidence
    );

    if (plan.conflicts.length > 0) {
        throw new Error(`Migration conflict detected: ${plan.conflicts.join('; ')}`);
    }

    // Validate any existing backups before making writes
    for (const raw of flatDocs) {
        const existingBackup = await backupCol.findOne({ _id: raw._id });
        if (existingBackup && !validateBackupMatchesRaw(existingBackup, raw)) {
            throw new Error(
                `Backup mismatch for flat tournament ${raw._id} (${raw.name}): existing backup does not match source document.`
            );
        }
    }

    const recoveredParentsCount = plan.recoveredParentIds?.length || 0;
    const unlinkedEmptyParentsCount = plan.unlinkedEmptyParentIds?.length || 0;

    logger.log(
        `[Migration Plan] flatDocs=${flatDocs.length}, newParents=${plan.parentInserts.length}, newSeasons=${plan.seasonInserts.length}, recoveredParents=${recoveredParentsCount}, unlinkedEmptyParents=${unlinkedEmptyParentsCount}, backfills=${plan.childBackfills.length}, priorState=${existingState?.stage || 'NONE'}`
    );

    if (!execute) {
        logger.log('[DRY-RUN] No database changes applied. Re-run with --execute to migrate safely.');
        return {
            executed: false,
            stage: existingState?.stage || 'DRY_RUN',
            plan
        };
    }

    const activeBackfills =
        plan.childBackfills.length > 0
            ? plan.childBackfills
            : (existingState?.childBackfills || []);
    const activeFlatIds =
        flatDocs.length > 0
            ? flatDocs.map(d => d._id)
            : (existingState?.flatIds || []);

    const nothingPending =
        flatDocs.length === 0 &&
        plan.parentInserts.length === 0 &&
        plan.seasonInserts.length === 0 &&
        !recoveryEvidence.hasUnbackfilledRecords;

    if (existingState?.stage === 'COMPLETED' && nothingPending && stopAfterStage === null && stopAfterCreateIndexCount === null && stopAfterDropIndexCount === null) {
        logger.log('[Migration] Already COMPLETED with no pending work; nothing to do.');
        return { executed: false, stage: 'COMPLETED', idempotent: true, plan, droppedIndexes: [] };
    }

    const inMiddleResume = existingState && ['STAGE_1_DONE', 'STAGE_2_NEW_INDEXES_DONE', 'STAGE_3_OLD_INDEXES_DROPPED'].includes(existingState.stage);
    const needsStage1 =
        !inMiddleResume ||
        plan.parentInserts.length > 0 ||
        plan.seasonInserts.length > 0 ||
        recoveryEvidence.hasUnbackfilledRecords;

    // Snapshot any pre-existing season-scoped indexes BEFORE Stage 2 modifies/drops/adds indexes
    // so rollback can restore pre-migration database index state identically.
    let preExistingConflictIndexes = Array.isArray(existingState?.preExistingConflictIndexes)
        ? existingState.preExistingConflictIndexes
        : null;
    if (!preExistingConflictIndexes) {
        preExistingConflictIndexes = [];
        const colsToCheck = Array.from(new Set(SEASON_SCOPED_CONFLICT_INDEX_NAMES.map(([c]) => c)));
        const idxByCol = new Map();
        for (const colName of colsToCheck) {
            try {
                const idxs = await getCollectionIndexesSafe(db.collection(colName));
                idxByCol.set(colName, idxs);
            } catch {
                idxByCol.set(colName, []);
            }
        }
        for (const [colName, idxName] of SEASON_SCOPED_CONFLICT_INDEX_NAMES) {
            const match = (idxByCol.get(colName) || []).find(i => i.name === idxName);
            if (match) {
                const opts = { name: match.name };
                if (match.unique) opts.unique = true;
                if (match.sparse) opts.sparse = true;
                if (match.partialFilterExpression) opts.partialFilterExpression = match.partialFilterExpression;
                preExistingConflictIndexes.push({ collection: colName, keys: match.key, options: opts });
            }
        }
    }

    // ── STAGE 1 (Transaction): Backup + Seed Parents/Seasons + Backfill ONLY seasonId ──
    if (needsStage1) {
        const session1 = await startSession();
        try {
            await session1.withTransaction(async () => {
                if (flatDocs.length > 0) {
                    for (const raw of flatDocs) {
                        await backupCol.updateOne({ _id: raw._id }, { $setOnInsert: raw }, { upsert: true, session: session1 });
                    }
                }
                for (const bf of activeBackfills) {
                    if (bf.isParentRecovery) {
                        const parentSnap = parentDocs.find(p => sameId(p._id, bf.parentTournamentId));
                        if (parentSnap) {
                            await backupCol.updateOne(
                                { _id: parentSnap._id },
                                { $setOnInsert: parentSnap },
                                { upsert: true, session: session1 }
                            );
                        }
                    }
                }

                if (plan.parentInserts.length > 0) {
                    await tournamentsCol.insertMany(plan.parentInserts, { session: session1 });
                }

                if (plan.seasonInserts.length > 0) {
                    await seasonsCol.insertMany(plan.seasonInserts, { session: session1 });
                }

                const tuBackupCol = db.collection(TOURNAMENT_USERS_BACKUP_COL);
                const scopedBackupCol = db.collection(SEASON_SCOPED_BACKUP_COL);
                const missingOrNullSeason = { $or: [{ seasonId: { $exists: false } }, { seasonId: null }] };

                for (const bf of activeBackfills) {
                    for (const colName of SEASON_SCOPED_COLLECTIONS) {
                        const scopedDocs = await db.collection(colName)
                            .find({ tournamentId: bf.oldFlatTournamentId }, { session: session1 })
                            .toArray();
                        for (const sd of scopedDocs) {
                            await scopedBackupCol.updateOne(
                                { _id: `${colName}:${sd._id}` },
                                {
                                    $setOnInsert: {
                                        _id: `${colName}:${sd._id}`,
                                        collection: colName,
                                        docId: sd._id,
                                        oldFlatTournamentId: bf.oldFlatTournamentId,
                                        seasonId: bf.seasonId,
                                        hasTournamentId: Object.prototype.hasOwnProperty.call(sd, 'tournamentId'),
                                        tournamentId: sd.tournamentId ?? null,
                                        hasSeasonId: Object.prototype.hasOwnProperty.call(sd, 'seasonId'),
                                        originalSeasonId: sd.seasonId ?? null
                                    }
                                },
                                { upsert: true, session: session1 }
                            );
                        }

                        await db.collection(colName).updateMany(
                            { tournamentId: bf.oldFlatTournamentId, ...missingOrNullSeason },
                            { $set: { seasonId: bf.seasonId } },
                            { session: session1 }
                        );
                    }

                    const tuDocs = await db.collection('tournamentusers')
                        .find({ tournament: bf.oldFlatTournamentId }, { session: session1 })
                        .toArray();
                    for (const tu of tuDocs) {
                        await tuBackupCol.updateOne(
                            { _id: tu._id },
                            {
                                $setOnInsert: {
                                    _id: tu._id,
                                    oldFlatTournamentId: bf.oldFlatTournamentId,
                                    seasonId: bf.seasonId,
                                    hasTournament: Object.prototype.hasOwnProperty.call(tu, 'tournament'),
                                    tournament: tu.tournament ?? null,
                                    hasTournamentId: Object.prototype.hasOwnProperty.call(tu, 'tournamentId'),
                                    tournamentId: tu.tournamentId ?? null,
                                    hasSeasonId: Object.prototype.hasOwnProperty.call(tu, 'seasonId'),
                                    originalSeasonId: tu.seasonId ?? null
                                }
                            },
                            { upsert: true, session: session1 }
                        );
                    }

                    await db.collection('tournamentusers').updateMany(
                        { tournament: bf.oldFlatTournamentId, ...missingOrNullSeason },
                        { $set: { seasonId: bf.seasonId } },
                        { session: session1 }
                    );
                }

                await stateCol.updateOne(
                    { _id: MIGRATION_STATE_ID },
                    {
                        $set: {
                            stage: 'STAGE_1_DONE',
                            childBackfills: activeBackfills,
                            flatIds: activeFlatIds,
                            preExistingConflictIndexes,
                            updatedAt: new Date()
                        }
                    },
                    { upsert: true, session: session1 }
                );
            });
        } finally {
            await session1.endSession();
        }
    }

    const stageAfter1 = needsStage1 ? 'STAGE_1_DONE' : existingState.stage;

    if (stopAfterStage === 1) {
        return { executed: true, stage: 'STAGE_1_DONE', plan };
    }

    // ── STAGE 2 (Additive DDL, outside txn): Create new seasonId-scoped indexes ──
    const needsStage2 = !['STAGE_2_NEW_INDEXES_DONE', 'STAGE_3_OLD_INDEXES_DROPPED'].includes(stageAfter1) || needsStage1;
    let createdIdxCount = 0;
    if (needsStage2) {
        for (const spec of REPLACEMENT_INDEX_SPECS) {
            const col = db.collection(spec.collection);
            try {
                await col.createIndex(spec.keys, spec.options);
            } catch (idxErr) {
                const isSpecConflict = idxErr?.code === 85 || idxErr?.code === 86 || /Index(?:Options|KeySpecs)Conflict/i.test(String(idxErr?.message));
                if (isSpecConflict && spec.options?.partialFilterExpression && spec.collection === 'seasonplayers') {
                    const existingIndexes = await getCollectionIndexesSafe(col);
                    const matchingKeyIdx = existingIndexes.find(ix =>
                        stableJson(ix.key) === stableJson(spec.keys) && !ix.partialFilterExpression
                    );
                    if (matchingKeyIdx) {
                        await col.dropIndex(matchingKeyIdx.name);
                        await col.createIndex(spec.keys, spec.options);
                    } else {
                        throw idxErr;
                    }
                } else {
                    throw idxErr;
                }
            }
            createdIdxCount += 1;
            if (stopAfterCreateIndexCount !== null && createdIdxCount >= stopAfterCreateIndexCount) {
                throw new Error(`Simulated crash after creating ${createdIdxCount} replacement index(es).`);
            }
        }
        await stateCol.updateOne(
            { _id: MIGRATION_STATE_ID },
            { $set: { stage: 'STAGE_2_NEW_INDEXES_DONE', updatedAt: new Date() } },
            { upsert: true }
        );
    }

    if (stopAfterStage === 2) {
        return { executed: true, stage: 'STAGE_2_NEW_INDEXES_DONE', plan };
    }

    // ── STAGE 3 (Targeted DDL, outside txn): Drop ONLY the 7 obsolete flat unique indexes + add post-drop non-unique indexes ──
    const stageAfter2 = needsStage2 ? 'STAGE_2_NEW_INDEXES_DONE' : stageAfter1;
    const needsStage3 = stageAfter2 !== 'STAGE_3_OLD_INDEXES_DROPPED';
    const droppedIndexes = [];
    if (needsStage3) {
        let droppedAttemptCount = 0;
        for (const [colName, idxName] of OBSOLETE_FLAT_UNIQUE_INDEXES) {
            try {
                await db.collection(colName).dropIndex(idxName);
                droppedIndexes.push(`${colName}.${idxName}`);
                logger.log(`[Index] Dropped superseded index ${colName}.${idxName}`);
            } catch {
                // Index or namespace may already be absent
            }
            droppedAttemptCount += 1;
            if (stopAfterDropIndexCount !== null && droppedAttemptCount >= stopAfterDropIndexCount) {
                throw new Error(`Simulated crash after processing ${droppedAttemptCount} obsolete index drop(s).`);
            }
        }
        for (const spec of POST_DROP_INDEX_SPECS) {
            await db.collection(spec.collection).createIndex(spec.keys, spec.options);
        }

        await stateCol.updateOne(
            { _id: MIGRATION_STATE_ID },
            { $set: { stage: 'STAGE_3_OLD_INDEXES_DROPPED', droppedIndexes, updatedAt: new Date() } },
            { upsert: true }
        );
    }

    if (stopAfterStage === 3) {
        return { executed: true, stage: 'STAGE_3_OLD_INDEXES_DROPPED', plan, droppedIndexes };
    }

    // ── STAGE 4 (Transaction): Verify backups & seasons, rewrite tournamentId/tournament -> parentTournamentId, clean flat docs ──
    const postDropState = await stateCol.findOne({ _id: MIGRATION_STATE_ID });
    if (postDropState?.stage !== 'COMPLETED') {
        const session4 = await startSession();
        try {
            await session4.withTransaction(async () => {
                // Verify every edition to migrate has a verified backup and Child Season before deleting flat doc
                for (const bf of activeBackfills) {
                    const bDoc = await backupCol.findOne({ _id: bf.oldFlatTournamentId });
                    if (!bDoc) {
                        throw new Error(`Stage 4 safety check failed: missing backup for ${bf.oldFlatTournamentId}`);
                    }
                    const sDoc = await seasonsCol.findOne({ _id: bf.seasonId, tournamentId: bf.parentTournamentId });
                    if (!sDoc) {
                        throw new Error(`Stage 4 safety check failed: missing Season ${bf.seasonId} under parent ${bf.parentTournamentId}`);
                    }
                }

                for (const bf of activeBackfills) {
                    for (const colName of SEASON_SCOPED_COLLECTIONS) {
                        await db.collection(colName).updateMany(
                            { seasonId: bf.seasonId },
                            { $set: { tournamentId: bf.parentTournamentId } },
                            { session: session4 }
                        );
                    }

                    await db.collection('tournamentusers').updateMany(
                        { seasonId: bf.seasonId },
                        { $set: { tournament: bf.parentTournamentId } },
                        { session: session4 }
                    );
                }

                if (failInStage4) {
                    throw new Error('Simulated crash during Stage 4 transaction.');
                }

                if (activeFlatIds.length > 0) {
                    await tournamentsCol.deleteMany(
                        { _id: { $in: activeFlatIds }, isParentTournament: { $ne: true } },
                        { session: session4 }
                    );
                }

                await stateCol.updateOne(
                    { _id: MIGRATION_STATE_ID },
                    {
                        $set: {
                            stage: 'COMPLETED',
                            completedAt: new Date(),
                            updatedAt: new Date()
                        }
                    },
                    { upsert: true, session: session4 }
                );
            });
        } finally {
            await session4.endSession();
        }
    }

    logger.log('HIERARCHY_MIGRATION_COMPLETE');
    return { executed: true, stage: 'COMPLETED', plan, droppedIndexes };
}

async function runCli() {
    const args = new Set(process.argv.slice(2));
    const isExecute = args.has('--execute');
    const mappingArg = process.argv.find(a => a.startsWith('--mapping='));
    let groupingOverrides = null;
    if (mappingArg) {
        const mappingPath = mappingArg.slice('--mapping='.length);
        groupingOverrides = JSON.parse(fs.readFileSync(mappingPath, 'utf8'));
    }

    const uri = process.env.TARGET_MONGO_URI || process.env.STAGING_MONGO_URI;

    if (!uri) {
        console.error('BLOCKED: Set STAGING_MONGO_URI (or TARGET_MONGO_URI). Never auto-reads production MONGO_URI or DREAM11_MONGO_URI.');
        process.exit(2);
    }

    await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
    await mongoose.connection.asPromise();
    const db = mongoose.connection.db;

    console.log(`[Migration] Connected to db=${mongoose.connection.name}, host=${mongoose.connection.host}, mode=${isExecute ? 'EXECUTE' : 'DRY-RUN'}`);

    try {
        await executeHierarchyMigration({
            db,
            startSession: () => mongoose.startSession(),
            execute: isExecute,
            groupingOverrides,
            logger: console
        });
    } finally {
        await mongoose.disconnect();
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    runCli().catch(err => {
        console.error('HIERARCHY_MIGRATION_FAILED:', err.message);
        process.exit(1);
    });
}
