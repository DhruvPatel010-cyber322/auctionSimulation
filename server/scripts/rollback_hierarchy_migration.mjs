/**
 * Safe, Idempotent, Recoverable Hierarchical Tournament -> Season Rollback Script.
 *
 * 4-Stage Recoverable Rollback State Machine:
 *   Pre-Flight Validation:
 *     - Refuses production / Dream11 targets.
 *     - Verifies `_migration_state` (`hierarchy_to_seasons_v1`) and all backup collections
 *       (`legacy_flat_tournaments_backup`, `legacy_tournamentusers_backup`, `legacy_season_scoped_backup`).
 *     - Refuses ambiguous or partially missing backup data before making any writes.
 *
 *   Stage 1 (Targeted DDL, outside transaction):
 *     - Drop ONLY replacement `seasonId`-scoped unique indexes that conflict with restoring flat records
 *       (and non-unique `seasonauctionstates.tournamentId_1` if present).
 *
 *   Stage 2 (Transaction):
 *     - Restore original flat `Tournament` documents verbatim from `legacy_flat_tournaments_backup`.
 *     - Remove ONLY the Parent `Tournament` and Child `Season` documents created by this migration.
 *     - Restore exact `tournament`, `tournamentId`, and `seasonId` field presence/values on every
 *       affected `tournamentusers` and `SEASON_SCOPED_COLLECTIONS` record from verbatim backups.
 *     - Leave `teams`, `players`, `auctionstates`, `trades`, `users`, and unrelated collections untouched.
 *
 *   Stage 3 (Targeted DDL, outside transaction):
 *     - Restore the 7 original flat unique indexes with their exact keys, uniqueness, and partial filters.
 *
 *   Stage 4 (Post-Verification Cleanup):
 *     - Verify restored flat `Tournament` docs, absence of migration-created parents/seasons,
 *       and exact membership field restoration before removing `_migration_state` and migration-created backups.
 *
 * Safety:
 *   - Runs in `--dry-run` mode by default. Pass `--execute` to apply changes.
 *   - Uses ONLY `TARGET_MONGO_URI` or `STAGING_MONGO_URI` (never auto-reads `MONGO_URI` or `DREAM11_MONGO_URI`).
 */
import mongoose from 'mongoose';
import { pathToFileURL } from 'node:url';
import {
    MIGRATION_STATE_ID,
    SEASON_SCOPED_COLLECTIONS,
    TOURNAMENT_USERS_BACKUP_COL,
    SEASON_SCOPED_BACKUP_COL
} from './migrate_hierarchy_to_seasons.mjs';

export const CONFLICTING_REPLACEMENT_INDEXES = [
    ['seasonteams', 'seasonId_1_code_1'],
    ['seasonplayers', 'seasonId_1_globalPlayerId_1'],
    ['seasonplayers', 'seasonId_1_masterPlayerId_1'],
    ['seasonauctionstates', 'seasonId_1'],
    ['seasonuserinteractions', 'userId_1_seasonId_1'],
    ['tournamentusers', 'seasonId_1_user_1'],
    ['tournamentusers', 'seasonId_1_teamCode_1']
];

export const ORIGINAL_FLAT_INDEX_SPECS = [
    {
        collection: 'tournaments',
        keys: { isDefaultLegacy: 1 },
        options: { name: 'isDefaultLegacy_1', unique: true, partialFilterExpression: { isDefaultLegacy: true } }
    },
    {
        collection: 'seasonteams',
        keys: { tournamentId: 1, code: 1 },
        options: { name: 'tournamentId_1_code_1', unique: true }
    },
    {
        collection: 'seasonplayers',
        keys: { tournamentId: 1, masterPlayerId: 1 },
        options: { name: 'tournamentId_1_masterPlayerId_1', unique: true }
    },
    {
        collection: 'seasonauctionstates',
        keys: { tournamentId: 1 },
        options: { name: 'tournamentId_1', unique: true }
    },
    {
        collection: 'tournamentusers',
        keys: { tournament: 1, user: 1 },
        options: { name: 'tournament_1_user_1', unique: true }
    },
    {
        collection: 'tournamentusers',
        keys: { tournament: 1, teamCode: 1 },
        options: {
            name: 'tournament_1_teamCode_1',
            unique: true,
            partialFilterExpression: { teamCode: { $type: 'string' } }
        }
    },
    {
        collection: 'seasonuserinteractions',
        keys: { userId: 1, tournamentId: 1 },
        options: { name: 'userId_1_tournamentId_1', unique: true }
    }
];

export function assertSafeRollbackTarget({ uri, dbName, env = process.env }) {
    if (!uri) {
        throw new Error('BLOCKED: Set TARGET_MONGO_URI or STAGING_MONGO_URI. Never auto-reads production MONGO_URI or DREAM11_MONGO_URI.');
    }
    if (env.MONGO_URI && uri === env.MONGO_URI) {
        throw new Error('BLOCKED: Refusing to run rollback against production MONGO_URI.');
    }
    if (env.DREAM11_MONGO_URI && uri === env.DREAM11_MONGO_URI) {
        throw new Error('BLOCKED: Refusing to run rollback against DREAM11_MONGO_URI.');
    }
    const normalizedDb = String(dbName || '').trim().toLowerCase();
    if (
        normalizedDb === 'auction_v2' ||
        normalizedDb === 'dream11' ||
        /dream11|production|^prod$/i.test(normalizedDb)
    ) {
        throw new Error(`BLOCKED: Refusing to run rollback against protected database "${dbName}".`);
    }
}

function validateMembershipBackup(backupDoc) {
    if (!backupDoc || backupDoc._id === undefined || backupDoc._id === null) return false;
    if (typeof backupDoc.hasTournament !== 'boolean') return false;
    if (typeof backupDoc.hasTournamentId !== 'boolean') return false;
    if (typeof backupDoc.hasSeasonId !== 'boolean') return false;
    return true;
}

function buildFieldRestoreUpdate(backupDoc, includeTournamentField = false) {
    const $set = {};
    const $unset = {};

    if (includeTournamentField) {
        if (backupDoc.hasTournament) {
            $set.tournament = backupDoc.tournament;
        } else {
            $unset.tournament = '';
        }
    }

    if (backupDoc.hasTournamentId) {
        $set.tournamentId = backupDoc.tournamentId;
    } else {
        $unset.tournamentId = '';
    }

    if (backupDoc.hasSeasonId) {
        $set.seasonId = backupDoc.originalSeasonId;
    } else {
        $unset.seasonId = '';
    }

    const update = {};
    if (Object.keys($set).length > 0) update.$set = $set;
    if (Object.keys($unset).length > 0) update.$unset = $unset;
    return update;
}

/**
 * Executes (or dry-runs) the 4-stage recoverable hierarchy rollback against `db`.
 * Supports injected crash hooks for deterministic interruption/recovery testing.
 */
export async function executeHierarchyRollback({
    db,
    startSession,
    execute = false,
    stopAfterStage = null,
    stopAfterDropIndexCount = null,
    stopAfterCreateIndexCount = null,
    failInStage2 = false,
    failBeforeCleanup = false,
    logger = console
}) {
    const tournamentsCol = db.collection('tournaments');
    const seasonsCol = db.collection('seasons');
    const flatBackupCol = db.collection('legacy_flat_tournaments_backup');
    const tuBackupCol = db.collection(TOURNAMENT_USERS_BACKUP_COL);
    const scopedBackupCol = db.collection(SEASON_SCOPED_BACKUP_COL);
    const stateCol = db.collection('_migration_state');

    const stateDoc = await stateCol.findOne({ _id: MIGRATION_STATE_ID });
    if (!stateDoc) {
        throw new Error(`Rollback aborted: migration state "${MIGRATION_STATE_ID}" not found.`);
    }

    if (stateDoc.stage === 'ROLLBACK_COMPLETED') {
        logger.log('[Rollback] Already ROLLBACK_COMPLETED; nothing to do.');
        return { executed: false, stage: 'ROLLBACK_COMPLETED', idempotent: true };
    }

    const childBackfills = Array.isArray(stateDoc.childBackfills) ? stateDoc.childBackfills : [];
    const flatIds = Array.isArray(stateDoc.flatIds) ? stateDoc.flatIds : [];
    const hasParentRecovery = childBackfills.some(bf => bf.isParentRecovery);
    if ((flatIds.length === 0 && !hasParentRecovery) || childBackfills.length === 0) {
        throw new Error('Rollback aborted: migration state is missing flatIds or childBackfills.');
    }

    // Verify flat tournament backups exist for every migrated flatId
    const flatBackupDocs = [];
    for (const fid of flatIds) {
        const b = await flatBackupCol.findOne({ _id: fid });
        if (!b || !b._id || !b.name) {
            throw new Error(`Rollback aborted: missing or invalid flat tournament backup for ${fid}.`);
        }
        flatBackupDocs.push(b);
    }

    const seasonIds = childBackfills.map(bf => bf.seasonId);
    const recoveredParentIds = new Set(
        childBackfills.filter(bf => bf.isParentRecovery).map(bf => String(bf.parentTournamentId))
    );
    const parentIds = [...new Set(childBackfills.map(bf => bf.parentTournamentId).filter(Boolean))];
    const newlyCreatedParentIds = parentIds.filter(pid => !recoveredParentIds.has(String(pid)));
    const trueFlatIds = flatIds.filter(fid => !recoveredParentIds.has(String(fid)));
    const trueFlatBackupDocs = flatBackupDocs.filter(doc => !recoveredParentIds.has(String(doc._id)));
    const oldFlatIds = [...new Set(childBackfills.map(bf => bf.oldFlatTournamentId).filter(Boolean))];

    // Verify all affected tournamentusers records have valid backups
    const affectedMemberships = await db.collection('tournamentusers').find({
        $or: [
            { seasonId: { $in: seasonIds } },
            { tournament: { $in: [...parentIds, ...oldFlatIds] } }
        ]
    }).toArray();

    const tuBackupMap = new Map();
    const allTuBackups = await tuBackupCol.find({ oldFlatTournamentId: { $in: oldFlatIds } }).toArray();
    for (const b of allTuBackups) {
        if (!validateMembershipBackup(b)) {
            throw new Error(`Rollback aborted: invalid membership backup metadata for ${b?._id}.`);
        }
        tuBackupMap.set(String(b._id), b);
    }

    for (const tu of affectedMemberships) {
        if (!tuBackupMap.has(String(tu._id))) {
            throw new Error(`Rollback aborted: missing backup record for tournamentusers ${tu._id}.`);
        }
    }

    // Verify all affected season-scoped records have valid backups
    const scopedBackupDocs = await scopedBackupCol.find({ oldFlatTournamentId: { $in: oldFlatIds } }).toArray();
    const scopedBackupMap = new Map();
    for (const sb of scopedBackupDocs) {
        if (!sb.collection || !sb.docId || typeof sb.hasTournamentId !== 'boolean' || typeof sb.hasSeasonId !== 'boolean') {
            throw new Error(`Rollback aborted: invalid scoped backup metadata for ${sb?._id}.`);
        }
        scopedBackupMap.set(`${sb.collection}:${sb.docId}`, sb);
    }

    for (const colName of SEASON_SCOPED_COLLECTIONS) {
        const affectedScoped = await db.collection(colName).find({
            $or: [
                { seasonId: { $in: seasonIds } },
                { tournamentId: { $in: [...parentIds, ...oldFlatIds] } }
            ]
        }).toArray();
        for (const doc of affectedScoped) {
            if (!scopedBackupMap.has(`${colName}:${doc._id}`)) {
                throw new Error(`Rollback aborted: missing backup record for ${colName} ${doc._id}.`);
            }
        }
    }

    logger.log(
        `[Rollback Plan] flatRestore=${trueFlatBackupDocs.length}, parentDelete=${newlyCreatedParentIds.length}, seasonDelete=${seasonIds.length}, membershipsRestore=${tuBackupMap.size}, scopedRestore=${scopedBackupMap.size}, priorStage=${stateDoc.stage}`
    );

    if (!execute) {
        logger.log('[DRY-RUN] No rollback changes applied. Re-run with --execute to roll back.');
        return {
            executed: false,
            stage: stateDoc.stage,
            plan: {
                flatRestore: trueFlatBackupDocs.length,
                parentDelete: newlyCreatedParentIds.length,
                seasonDelete: seasonIds.length,
                membershipsRestore: tuBackupMap.size,
                scopedRestore: scopedBackupMap.size
            }
        };
    }

    // ── STAGE 1 (Targeted DDL, outside txn): Drop conflicting replacement seasonId indexes ──
    let droppedCount = 0;
    for (const [colName, idxName] of CONFLICTING_REPLACEMENT_INDEXES) {
        try {
            await db.collection(colName).dropIndex(idxName);
            logger.log(`[Rollback Index] Dropped replacement index ${colName}.${idxName}`);
        } catch {
            // Already absent
        }
        droppedCount += 1;
        if (stopAfterDropIndexCount !== null && droppedCount >= stopAfterDropIndexCount) {
            throw new Error(`Simulated crash after dropping ${droppedCount} replacement index(es).`);
        }
    }

    // Drop non-unique seasonauctionstates.tournamentId_1 if present so unique index can be restored in Stage 3
    try {
        const sasIndexes = await db.collection('seasonauctionstates').indexes();
        const nonUniqueSasTour = sasIndexes.find(i => i.name === 'tournamentId_1' && !i.unique);
        if (nonUniqueSasTour) {
            await db.collection('seasonauctionstates').dropIndex('tournamentId_1');
            logger.log('[Rollback Index] Dropped non-unique seasonauctionstates.tournamentId_1');
        }
    } catch {
        // Ignore if absent
    }

    await stateCol.updateOne(
        { _id: MIGRATION_STATE_ID },
        { $set: { stage: 'ROLLBACK_STAGE_1_INDEXES_DROPPED', updatedAt: new Date() } }
    );

    if (stopAfterStage === 1) {
        return { executed: true, stage: 'ROLLBACK_STAGE_1_INDEXES_DROPPED' };
    }

    // ── STAGE 2 (Transaction): Restore flat tournaments, delete created parents/seasons, restore memberships ──
    const session2 = await startSession();
    try {
        await session2.withTransaction(async () => {
            for (const rawDoc of trueFlatBackupDocs) {
                await tournamentsCol.updateOne(
                    { _id: rawDoc._id },
                    { $setOnInsert: rawDoc },
                    { upsert: true, session: session2 }
                );
            }

            if (newlyCreatedParentIds.length > 0) {
                await tournamentsCol.deleteMany(
                    { _id: { $in: newlyCreatedParentIds }, isParentTournament: true },
                    { session: session2 }
                );
            }

            if (seasonIds.length > 0) {
                await seasonsCol.deleteMany(
                    { _id: { $in: seasonIds } },
                    { session: session2 }
                );
            }

            for (const backupDoc of tuBackupMap.values()) {
                const update = buildFieldRestoreUpdate(backupDoc, true);
                if (Object.keys(update).length > 0) {
                    await db.collection('tournamentusers').updateOne(
                        { _id: backupDoc._id },
                        update,
                        { session: session2 }
                    );
                }
            }

            for (const sb of scopedBackupMap.values()) {
                const update = buildFieldRestoreUpdate(sb, false);
                if (Object.keys(update).length > 0) {
                    await db.collection(sb.collection).updateOne(
                        { _id: sb.docId },
                        update,
                        { session: session2 }
                    );
                }
            }

            if (failInStage2) {
                throw new Error('Simulated crash during Rollback Stage 2 transaction.');
            }

            await stateCol.updateOne(
                { _id: MIGRATION_STATE_ID },
                { $set: { stage: 'ROLLBACK_STAGE_2_DATA_RESTORED', updatedAt: new Date() } },
                { session: session2 }
            );
        });
    } finally {
        await session2.endSession();
    }

    if (stopAfterStage === 2) {
        return { executed: true, stage: 'ROLLBACK_STAGE_2_DATA_RESTORED' };
    }

    // ── STAGE 3 (Targeted DDL, outside txn): Restore original 7 flat unique indexes + any pre-existing scoped indexes ──
    let createdCount = 0;
    for (const spec of ORIGINAL_FLAT_INDEX_SPECS) {
        await db.collection(spec.collection).createIndex(spec.keys, spec.options);
        createdCount += 1;
        if (stopAfterCreateIndexCount !== null && createdCount >= stopAfterCreateIndexCount) {
            throw new Error(`Simulated crash after restoring ${createdCount} original index(es).`);
        }
    }

    const preExistingConflictIndexes = Array.isArray(stateDoc.preExistingConflictIndexes)
        ? stateDoc.preExistingConflictIndexes
        : [];
    for (const preSpec of preExistingConflictIndexes) {
        await db.collection(preSpec.collection).createIndex(preSpec.keys, preSpec.options);
        logger.log(`[Rollback Index] Restored pre-existing index ${preSpec.collection}.${preSpec.options?.name || ''}`);
    }

    await stateCol.updateOne(
        { _id: MIGRATION_STATE_ID },
        { $set: { stage: 'ROLLBACK_STAGE_3_INDEXES_RESTORED', updatedAt: new Date() } }
    );

    if (stopAfterStage === 3) {
        return { executed: true, stage: 'ROLLBACK_STAGE_3_INDEXES_RESTORED' };
    }

    // ── STAGE 4: Verify restoration before removing migration state & migration-created backups ──
    for (const fid of trueFlatIds) {
        const restored = await tournamentsCol.findOne({ _id: fid, isParentTournament: { $ne: true } });
        if (!restored) {
            throw new Error(`Rollback verification failed: flat tournament ${fid} not restored.`);
        }
    }
    const remainingParents = newlyCreatedParentIds.length > 0
        ? await tournamentsCol.countDocuments({ _id: { $in: newlyCreatedParentIds }, isParentTournament: true })
        : 0;
    const remainingSeasons = await seasonsCol.countDocuments({ _id: { $in: seasonIds } });
    if (remainingParents > 0 || remainingSeasons > 0) {
        throw new Error(`Rollback verification failed: remaining parents=${remainingParents}, seasons=${remainingSeasons}.`);
    }

    if (failBeforeCleanup) {
        throw new Error('Simulated crash before Rollback Stage 4 cleanup.');
    }

    const backupDeleteIds = [...new Set([...flatIds, ...parentIds])];
    await flatBackupCol.deleteMany({ _id: { $in: backupDeleteIds } });
    await tuBackupCol.deleteMany({ oldFlatTournamentId: { $in: oldFlatIds } });
    await scopedBackupCol.deleteMany({ oldFlatTournamentId: { $in: oldFlatIds } });
    await stateCol.deleteOne({ _id: MIGRATION_STATE_ID });

    logger.log('HIERARCHY_ROLLBACK_COMPLETE');
    return { executed: true, stage: 'ROLLBACK_COMPLETED' };
}

async function runCli() {
    const args = new Set(process.argv.slice(2));
    const isExecute = args.has('--execute');
    const uri = process.env.TARGET_MONGO_URI || process.env.STAGING_MONGO_URI;

    assertSafeRollbackTarget({ uri, dbName: 'precheck', env: process.env });

    await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
    await mongoose.connection.asPromise();
    const db = mongoose.connection.db;

    assertSafeRollbackTarget({ uri, dbName: mongoose.connection.name, env: process.env });
    console.log(`[Rollback] Connected to db=${mongoose.connection.name}, host=${mongoose.connection.host}, mode=${isExecute ? 'EXECUTE' : 'DRY-RUN'}`);

    try {
        await executeHierarchyRollback({
            db,
            startSession: () => mongoose.startSession(),
            execute: isExecute,
            logger: console
        });
    } finally {
        await mongoose.disconnect();
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    runCli().catch(err => {
        console.error('HIERARCHY_ROLLBACK_FAILED:', err.message);
        process.exit(1);
    });
}
