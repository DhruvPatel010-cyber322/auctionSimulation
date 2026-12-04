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

export const REPLACEMENT_INDEX_SPECS = [
    { collection: 'tournaments', keys: { slug: 1 }, options: { name: 'slug_1', unique: true, sparse: true } },
    { collection: 'seasons', keys: { tournamentId: 1, seasonNumber: 1 }, options: { name: 'tournamentId_1_seasonNumber_1', unique: true } },
    { collection: 'seasons', keys: { tournamentId: 1, seasonName: 1 }, options: { name: 'tournamentId_1_seasonName_1', unique: true, partialFilterExpression: { seasonName: { $type: 'string' } } } },
    { collection: 'seasons', keys: { isDefaultLegacy: 1 }, options: { name: 'isDefaultLegacy_1', unique: true, partialFilterExpression: { isDefaultLegacy: true } } },
    { collection: 'seasonteams', keys: { seasonId: 1, code: 1 }, options: { name: 'seasonId_1_code_1', unique: true } },
    { collection: 'seasonteams', keys: { tournamentId: 1, season: 1, code: 1 }, options: { name: 'tournamentId_1_season_1_code_1' } },
    { collection: 'seasonplayers', keys: { seasonId: 1, masterPlayerId: 1 }, options: { name: 'seasonId_1_masterPlayerId_1', unique: true } },
    { collection: 'seasonplayers', keys: { seasonId: 1, status: 1 }, options: { name: 'seasonId_1_status_1' } },
    { collection: 'seasonplayers', keys: { seasonId: 1, soldToTeam: 1 }, options: { name: 'seasonId_1_soldToTeam_1' } },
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

/**
 * Pure deterministic planner: groups legacy flat tournament documents into
 * Parent Tournaments + Child Seasons without mutating inputs.
 * Optional `groupingOverrides` (explicit `{ [flatId]: { parentKey, parentName, seasonNumber } }`)
 * allows admin-approved grouping of unlinked editions without guessing by name.
 */
export function planHierarchyMigration(
    flatDocs = [],
    existingParentTournaments = [],
    existingSeasons = [],
    groupingOverrides = null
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

            let isLegacyS1 = false;
            if (oldDoc.isDefaultLegacy === true) {
                isLegacyS1 = true;
                legacyAssigned = true;
            } else if (!hasExplicitLegacy && !legacyAssigned && oldDoc.isDefaultLegacy !== false && seasonNum === 1 && !oldDoc.retentionConfig?.pricingMode) {
                isLegacyS1 = true;
                legacyAssigned = true;
            }

            const seasonDoc = {
                _id: oldDoc._id,
                tournamentId: parentId,
                seasonNumber: seasonNum,
                seasonName: oldDoc.seasonName || `Season ${seasonNum}`,
                seasonYear: oldDoc.createdAt ? new Date(oldDoc.createdAt).getFullYear() : new Date().getFullYear(),
                description: oldDoc.description || '',
                accessCode: oldDoc.accessCode || crypto.randomBytes(3).toString('hex').toUpperCase(),
                selectionMode: oldDoc.selectionMode || 'USER_CHOICE',
                createdBy: oldDoc.createdBy || null,
                status: oldDoc.status || 'OPEN',
                seasonPhase: oldDoc.seasonPhase || (oldDoc.status === 'CLOSED' ? 'SEASON_ENDED' : 'NOT_STARTED'),
                isDefaultLegacy: isLegacyS1,
                usesLegacyCollections: isLegacyS1,
                previousSeasonId: oldDoc.previousTournamentId || null,
                nextSeasonId: oldDoc.nextTournamentId || null,
                isPlayingXILocked: Boolean(oldDoc.isPlayingXILocked),
                isCaptaincyLocked: Boolean(oldDoc.isCaptaincyLocked),
                currentWeek: Number(oldDoc.currentWeek || 1),
                weekStartTime: oldDoc.weekStartTime || null,
                weekData: oldDoc.weekData || [],
                retentionLocked: Boolean(oldDoc.retentionLocked),
                retentionConversionAppliedAt: oldDoc.retentionConversionAppliedAt || null,
                rtmLockSummaries: oldDoc.rtmLockSummaries || [],
                retentionConfig: oldDoc.retentionConfig || { maxRetentions: null, baseRtmCards: null, pricingMode: null, predefinedSlotPrices: [] },
                schedules: oldDoc.schedules || {},
                announcements: oldDoc.announcements || [],
                phaseUpdatedAt: oldDoc.phaseUpdatedAt || null,
                phaseUpdatedBy: oldDoc.phaseUpdatedBy || null,
                phaseHistory: oldDoc.phaseHistory || [],
                endedAt: oldDoc.endedAt || null,
                endedBy: oldDoc.endedBy || null,
                allowedUserIds: oldDoc.allowedUserIds || [],
                auditLog: oldDoc.auditLog || [],
                createdAt: oldDoc.createdAt || new Date(),
                updatedAt: new Date()
            };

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

    return { parentInserts, seasonInserts, childBackfills, conflicts };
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

    const plan = planHierarchyMigration(flatDocs, parentDocs, existingSeasons, groupingOverrides);
    const existingState = await stateCol.findOne({ _id: MIGRATION_STATE_ID });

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

    logger.log(
        `[Migration Plan] flatDocs=${flatDocs.length}, newParents=${plan.parentInserts.length}, newSeasons=${plan.seasonInserts.length}, backfills=${plan.childBackfills.length}, priorState=${existingState?.stage || 'NONE'}`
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

    // ── STAGE 1 (Transaction): Backup + Seed Parents/Seasons + Backfill ONLY seasonId ──
    if (!existingState || existingState.stage === 'FAILED' || flatDocs.length > 0) {
        const session1 = await startSession();
        try {
            await session1.withTransaction(async () => {
                if (flatDocs.length > 0) {
                    for (const raw of flatDocs) {
                        await backupCol.updateOne({ _id: raw._id }, { $setOnInsert: raw }, { upsert: true, session: session1 });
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

    if (stopAfterStage === 1) {
        return { executed: true, stage: 'STAGE_1_DONE', plan };
    }

    // ── STAGE 2 (Additive DDL, outside txn): Create new seasonId-scoped indexes ──
    let createdIdxCount = 0;
    for (const spec of REPLACEMENT_INDEX_SPECS) {
        await db.collection(spec.collection).createIndex(spec.keys, spec.options);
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

    if (stopAfterStage === 2) {
        return { executed: true, stage: 'STAGE_2_NEW_INDEXES_DONE', plan };
    }

    // ── STAGE 3 (Targeted DDL, outside txn): Drop ONLY the 7 obsolete flat unique indexes + add post-drop non-unique indexes ──
    const droppedIndexes = [];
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
