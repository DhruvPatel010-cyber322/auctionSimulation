/**
 * Non-Destructive Idempotent IPL Schedule Year Backfill & Index Migration Script.
 *
 * 1. Derives `iplYear` deterministically (Asia/Kolkata) on existing `iplschedule` docs lacking `iplYear`.
 * 2. Creates `{ iplYear: 1 }`, `{ iplYear: 1, MatchID: 1 }` (unique, partialFilterExpression),
 *    and `{ iplYear: 1, MATCH_COMMENCE_START_DATE: 1 }` indexes on `iplschedule`.
 * 3. Persists verbatim rollback metadata in `_migration_state` (`_id: 'ipl_schedule_year_v1'`) so
 *    `--rollback --execute` restores original document fields (`iplYear` presence/value) and indexes.
 *
 * Defaults to `--dry-run`. Pass `--execute` to apply changes, or `--rollback` to revert.
 * Never auto-reads `MONGO_URI` or `DREAM11_MONGO_URI`; requires explicit `TARGET_MONGO_URI` or `STAGING_MONGO_URI`.
 */
import mongoose from 'mongoose';
import { pathToFileURL } from 'node:url';
import { deriveIplYearFromScheduleDoc } from '../models/IplSchedule.js';

export const IPL_SCHEDULE_MIGRATION_STATE_ID = 'ipl_schedule_year_v1';

export const IPL_SCHEDULE_TARGET_INDEXES = [
    { collection: 'iplschedule', keys: { iplYear: 1 }, options: { name: 'iplYear_1' } },
    {
        collection: 'iplschedule',
        keys: { iplYear: 1, MatchID: 1 },
        options: {
            name: 'iplYear_1_MatchID_1',
            unique: true,
            partialFilterExpression: {
                iplYear: { $type: 'number' },
                MatchID: { $type: 'number' }
            }
        }
    },
    {
        collection: 'iplschedule',
        keys: { iplYear: 1, MATCH_COMMENCE_START_DATE: 1 },
        options: { name: 'iplYear_1_MATCH_COMMENCE_START_DATE_1' }
    }
];

function stableJson(val) {
    if (val === null || typeof val !== 'object') return JSON.stringify(val);
    if (Array.isArray(val)) return `[${val.map(stableJson).join(',')}]`;
    return `{${Object.keys(val).sort().map((k) => `${JSON.stringify(k)}:${stableJson(val[k])}`).join(',')}}`;
}

async function getIndexesSafe(col) {
    if (typeof col.indexes === 'function') return await col.indexes();
    if (typeof col.listIndexes === 'function') {
        const cur = await col.listIndexes();
        return typeof cur?.toArray === 'function' ? await cur.toArray() : cur;
    }
    return [];
}

export async function executeIplScheduleYearMigration({
    db,
    startSession = null,
    execute = false,
    logger = console
}) {
    const col = db.collection('iplschedule');
    const stateCol = db.collection('_migration_state');

    const docs = await col.find({}).toArray();
    const backfills = [];
    const conflicts = [];
    const seenYearMatch = new Map();

    for (const d of docs) {
        const derivedYear = deriveIplYearFromScheduleDoc(d);
        if (derivedYear === null) {
            conflicts.push({
                _id: String(d._id),
                MatchID: d.MatchID ?? null,
                message: `Cannot derive valid iplYear for iplschedule doc ${d._id}.`
            });
            continue;
        }
        const matchKey = `${derivedYear}:${d.MatchID}`;
        if (d.MatchID != null && seenYearMatch.has(matchKey)) {
            conflicts.push({
                _id: String(d._id),
                MatchID: d.MatchID,
                iplYear: derivedYear,
                message: `Duplicate (iplYear=${derivedYear}, MatchID=${d.MatchID}) detected.`
            });
            continue;
        }
        if (d.MatchID != null) seenYearMatch.set(matchKey, String(d._id));

        if (d.iplYear !== derivedYear) {
            backfills.push({
                docId: d._id,
                hadIplYear: Object.prototype.hasOwnProperty.call(d, 'iplYear'),
                previousIplYear: d.iplYear ?? null,
                derivedYear
            });
        }
    }

    if (conflicts.length > 0) {
        throw new Error(`IPL schedule migration aborted due to ${conflicts.length} conflict(s): ${conflicts[0].message}`);
    }

    const existingIndexes = await getIndexesSafe(col);
    const indexesToCreate = [];
    for (const spec of IPL_SCHEDULE_TARGET_INDEXES) {
        const match = existingIndexes.find((ix) => stableJson(ix.key) === stableJson(spec.keys));
        if (!match) {
            indexesToCreate.push(spec);
        }
    }

    const summary = {
        totalDocs: docs.length,
        backfillsCount: backfills.length,
        indexesToCreate: indexesToCreate.map((s) => s.options.name),
        conflictsCount: 0
    };
    logger.log('[IplScheduleMigration] Plan:', JSON.stringify(summary));

    if (!execute) {
        return { executed: false, mode: 'DRY_RUN', summary };
    }

    const existingState = await stateCol.findOne({ _id: IPL_SCHEDULE_MIGRATION_STATE_ID });
    if (existingState?.stage === 'COMPLETED' && backfills.length === 0 && indexesToCreate.length === 0) {
        logger.log('[IplScheduleMigration] Already COMPLETED; nothing to do.');
        return { executed: false, mode: 'EXECUTE', idempotent: true, stage: 'COMPLETED', summary };
    }

    const prevSnaps = new Map(
        (Array.isArray(existingState?.docSnapshots) ? existingState.docSnapshots : [])
            .map((s) => [String(s.docId), s])
    );
    for (const bf of backfills) {
        if (!prevSnaps.has(String(bf.docId))) {
            prevSnaps.set(String(bf.docId), {
                docId: bf.docId,
                hadIplYear: bf.hadIplYear,
                previousIplYear: bf.previousIplYear
            });
        }
    }

    const createdIdxSet = new Set(Array.isArray(existingState?.createdIndexes) ? existingState.createdIndexes : []);
    for (const spec of indexesToCreate) {
        createdIdxSet.add(spec.options.name);
    }

    const applyWrites = async (session = null) => {
        const opts = session ? { session } : {};
        for (const bf of backfills) {
            await col.updateOne({ _id: bf.docId }, { $set: { iplYear: bf.derivedYear } }, opts);
        }
        await stateCol.updateOne(
            { _id: IPL_SCHEDULE_MIGRATION_STATE_ID },
            {
                $set: {
                    stage: 'DATA_MIGRATED',
                    docSnapshots: Array.from(prevSnaps.values()),
                    createdIndexes: Array.from(createdIdxSet),
                    updatedAt: new Date()
                }
            },
            { upsert: true, ...opts }
        );
    };

    if (typeof startSession === 'function') {
        const session = await startSession();
        try {
            await session.withTransaction(async () => {
                await applyWrites(session);
            });
        } finally {
            await session.endSession();
        }
    } else {
        await applyWrites(null);
    }

    for (const spec of IPL_SCHEDULE_TARGET_INDEXES) {
        await col.createIndex(spec.keys, spec.options);
    }

    await stateCol.updateOne(
        { _id: IPL_SCHEDULE_MIGRATION_STATE_ID },
        { $set: { stage: 'COMPLETED', completedAt: new Date(), updatedAt: new Date() } },
        { upsert: true }
    );

    logger.log('[IplScheduleMigration] EXECUTION_COMPLETE.');
    return { executed: true, mode: 'EXECUTE', stage: 'COMPLETED', summary };
}

export async function rollbackIplScheduleYearMigration({
    db,
    startSession = null,
    execute = false,
    logger = console
}) {
    const col = db.collection('iplschedule');
    const stateCol = db.collection('_migration_state');

    const stateDoc = await stateCol.findOne({ _id: IPL_SCHEDULE_MIGRATION_STATE_ID });
    if (!stateDoc) {
        throw new Error(`Rollback aborted: state "${IPL_SCHEDULE_MIGRATION_STATE_ID}" not found.`);
    }
    if (stateDoc.stage === 'ROLLBACK_COMPLETED') {
        return { executed: false, stage: 'ROLLBACK_COMPLETED', idempotent: true };
    }

    const docSnapshots = Array.isArray(stateDoc.docSnapshots) ? stateDoc.docSnapshots : [];
    const createdIndexes = Array.isArray(stateDoc.createdIndexes) ? stateDoc.createdIndexes : [];
    const plan = { docRestores: docSnapshots.length, indexDrops: createdIndexes.length };
    logger.log('[IplScheduleRollback] Plan:', JSON.stringify(plan));

    if (!execute) {
        return { executed: false, stage: 'DRY_RUN', plan };
    }

    for (const idxName of createdIndexes) {
        try {
            await col.dropIndex(idxName);
        } catch {
            // Already dropped
        }
    }

    const applyRollback = async (session = null) => {
        const opts = session ? { session } : {};
        for (const snap of docSnapshots) {
            const update = snap.hadIplYear
                ? { $set: { iplYear: snap.previousIplYear } }
                : { $unset: { iplYear: '' } };
            await col.updateOne({ _id: snap.docId }, update, opts);
        }
    };

    if (typeof startSession === 'function') {
        const session = await startSession();
        try {
            await session.withTransaction(async () => {
                await applyRollback(session);
            });
        } finally {
            await session.endSession();
        }
    } else {
        await applyRollback(null);
    }

    await stateCol.deleteOne({ _id: IPL_SCHEDULE_MIGRATION_STATE_ID });
    logger.log('[IplScheduleRollback] ROLLBACK_COMPLETED.');
    return { executed: true, stage: 'ROLLBACK_COMPLETED', plan };
}

function assertSafeTargetUri(uri, env = process.env) {
    if (!uri) {
        throw new Error('BLOCKED: Set STAGING_MONGO_URI or TARGET_MONGO_URI explicitly.');
    }
    if (env.MONGO_URI && uri === env.MONGO_URI) {
        throw new Error('BLOCKED: Refusing to target MONGO_URI implicitly.');
    }
    if (env.DREAM11_MONGO_URI && uri === env.DREAM11_MONGO_URI) {
        throw new Error('BLOCKED: Refusing to target DREAM11_MONGO_URI.');
    }
    if (/dream11|fantasy/i.test(uri)) {
        throw new Error('BLOCKED: Refusing to target Dream11/Fantasy database.');
    }
}

async function runCli() {
    const args = new Set(process.argv.slice(2));
    const isExecute = args.has('--execute');
    const isRollback = args.has('--rollback');
    const uri = process.env.TARGET_MONGO_URI || process.env.STAGING_MONGO_URI;

    assertSafeTargetUri(uri);
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000, autoIndex: false });
    await mongoose.connection.asPromise();

    try {
        console.log(`[IplScheduleMigration] Connected to db=${mongoose.connection.name} (op=${isRollback ? 'ROLLBACK' : 'MIGRATE'}, mode=${isExecute ? 'EXECUTE' : 'DRY-RUN'})`);
        if (isRollback) {
            await rollbackIplScheduleYearMigration({
                db: mongoose.connection.db,
                startSession: () => mongoose.startSession(),
                execute: isExecute,
                logger: console
            });
        } else {
            await executeIplScheduleYearMigration({
                db: mongoose.connection.db,
                startSession: () => mongoose.startSession(),
                execute: isExecute,
                logger: console
            });
        }
    } finally {
        await mongoose.disconnect();
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    runCli().catch((err) => {
        console.error('IPL_SCHEDULE_MIGRATION_FAILED:', err.message);
        process.exit(1);
    });
}
