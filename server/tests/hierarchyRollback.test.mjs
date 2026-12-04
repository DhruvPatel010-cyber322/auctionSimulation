/**
 * Isolated Hierarchical Migration Rollback Test Suite.
 * Uses a constraint-enforcing in-memory MongoDB fixture — NEVER touches staging, production, or Dream11.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import {
    MIGRATION_STATE_ID,
    OBSOLETE_FLAT_UNIQUE_INDEXES,
    TOURNAMENT_USERS_BACKUP_COL,
    executeHierarchyMigration
} from '../scripts/migrate_hierarchy_to_seasons.mjs';
import {
    ORIGINAL_FLAT_INDEX_SPECS,
    assertSafeRollbackTarget,
    executeHierarchyRollback
} from '../scripts/rollback_hierarchy_migration.mjs';

function matchesPartial(doc, partial) {
    if (!partial) return true;
    for (const [field, cond] of Object.entries(partial)) {
        const val = doc[field];
        if (cond && typeof cond === 'object' && '$type' in cond) {
            if (cond.$type === 'string' && typeof val !== 'string') return false;
        } else if (val !== cond) {
            return false;
        }
    }
    return true;
}

function extractIndexKeyTuple(doc, keys) {
    return JSON.stringify(Object.keys(keys).map(k => (doc[k] === undefined ? null : String(doc[k]))));
}

function matchesFilter(doc, filter = {}) {
    for (const [k, v] of Object.entries(filter)) {
        if (k === '$or') {
            if (!v.some(sub => matchesFilter(doc, sub))) return false;
            continue;
        }
        const val = doc[k];
        if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof mongoose.Types.ObjectId)) {
            if ('$exists' in v) {
                const exists = val !== undefined;
                if (exists !== v.$exists) return false;
            }
            if ('$in' in v) {
                const set = v.$in.map(x => String(x));
                if (!set.includes(String(val))) return false;
            }
            if ('$ne' in v) {
                if (String(val) === String(v.$ne)) return false;
            }
        } else if (v === null) {
            if (val !== null && val !== undefined) return false;
        } else if (String(val) !== String(v)) {
            return false;
        }
    }
    return true;
}

function createRollbackConstraintDb() {
    const collections = new Map();

    function ensureCol(name) {
        if (!collections.has(name)) {
            const idxMap = new Map();
            idxMap.set('_id_', { keys: { _id: 1 }, options: { name: '_id_', unique: true } });
            collections.set(name, { docs: [], indexes: idxMap });
        }
        return collections.get(name);
    }

    function validateUniqueIndexes(col, candidateDocs, ignoreIndices = new Set()) {
        for (const [idxName, spec] of col.indexes.entries()) {
            if (!spec.options?.unique) continue;
            const seen = new Map();
            for (let i = 0; i < col.docs.length; i++) {
                if (ignoreIndices.has(i)) continue;
                const d = col.docs[i];
                if (!matchesPartial(d, spec.options.partialFilterExpression)) continue;
                if (spec.options.sparse && Object.keys(spec.keys).every(k => d[k] == null)) continue;
                seen.set(extractIndexKeyTuple(d, spec.keys), true);
            }
            for (const d of candidateDocs) {
                if (!matchesPartial(d, spec.options.partialFilterExpression)) continue;
                if (spec.options.sparse && Object.keys(spec.keys).every(k => d[k] == null)) continue;
                const tuple = extractIndexKeyTuple(d, spec.keys);
                if (seen.has(tuple)) {
                    const err = new Error(`E11000 duplicate key error collection: ${idxName} dup key: ${tuple}`);
                    err.code = 11000;
                    throw err;
                }
                seen.set(tuple, true);
            }
        }
    }

    function applyUpdate(doc, update) {
        const next = { ...doc };
        if (update.$set) {
            Object.assign(next, update.$set);
        }
        if (update.$unset) {
            for (const key of Object.keys(update.$unset)) {
                delete next[key];
            }
        }
        return next;
    }

    function snapshotDocs() {
        const snap = new Map();
        for (const [name, col] of collections.entries()) {
            snap.set(name, col.docs.map(d => ({ ...d })));
        }
        return snap;
    }

    function restoreDocs(snap) {
        for (const [name, col] of collections.entries()) {
            col.docs = snap.get(name) || [];
        }
    }

    const db = {
        collection(name) {
            const col = ensureCol(name);
            return {
                find(filter = {}) {
                    return {
                        toArray: async () => col.docs.filter(d => matchesFilter(d, filter)).map(d => ({ ...d }))
                    };
                },
                async findOne(filter = {}) {
                    const found = col.docs.find(d => matchesFilter(d, filter));
                    return found ? { ...found } : null;
                },
                async countDocuments(filter = {}) {
                    return col.docs.filter(d => matchesFilter(d, filter)).length;
                },
                async insertOne(doc) {
                    const clone = { _id: doc._id || new mongoose.Types.ObjectId(), ...doc };
                    validateUniqueIndexes(col, [clone]);
                    col.docs.push(clone);
                    return { insertedId: clone._id };
                },
                async insertMany(docs) {
                    const clones = docs.map(d => ({ _id: d._id || new mongoose.Types.ObjectId(), ...d }));
                    validateUniqueIndexes(col, clones);
                    col.docs.push(...clones);
                    return { insertedCount: clones.length };
                },
                async updateOne(filter, update, options = {}) {
                    const idx = col.docs.findIndex(d => matchesFilter(d, filter));
                    if (idx === -1) {
                        if (!options.upsert) return { matchedCount: 0, modifiedCount: 0 };
                        const base = applyUpdate(
                            { ...(filter._id ? { _id: filter._id } : { _id: new mongoose.Types.ObjectId() }), ...(update.$setOnInsert || {}) },
                            update
                        );
                        validateUniqueIndexes(col, [base]);
                        col.docs.push(base);
                        return { matchedCount: 0, upsertedCount: 1 };
                    }
                    if (update.$set || update.$unset) {
                        const updated = applyUpdate(col.docs[idx], update);
                        validateUniqueIndexes(col, [updated], new Set([idx]));
                        col.docs[idx] = updated;
                        return { matchedCount: 1, modifiedCount: 1 };
                    }
                    return { matchedCount: 1, modifiedCount: 0 };
                },
                async updateMany(filter, update) {
                    const matchedIndices = new Set();
                    const updatedDocs = [];
                    col.docs.forEach((d, idx) => {
                        if (matchesFilter(d, filter)) {
                            matchedIndices.add(idx);
                            updatedDocs.push({ idx, doc: applyUpdate(d, update) });
                        }
                    });
                    validateUniqueIndexes(col, updatedDocs.map(u => u.doc), matchedIndices);
                    for (const u of updatedDocs) {
                        col.docs[u.idx] = u.doc;
                    }
                    return { matchedCount: matchedIndices.size, modifiedCount: updatedDocs.length };
                },
                async deleteOne(filter) {
                    const idx = col.docs.findIndex(d => matchesFilter(d, filter));
                    if (idx === -1) return { deletedCount: 0 };
                    col.docs.splice(idx, 1);
                    return { deletedCount: 1 };
                },
                async deleteMany(filter) {
                    const before = col.docs.length;
                    col.docs = col.docs.filter(d => !matchesFilter(d, filter));
                    return { deletedCount: before - col.docs.length };
                },
                async createIndex(keys, options = {}) {
                    const idxName = options.name || Object.entries(keys).map(([k, v]) => `${k}_${v}`).join('_');
                    const keySig = JSON.stringify(keys);
                    for (const [existingName, existingSpec] of col.indexes.entries()) {
                        if (JSON.stringify(existingSpec.keys) === keySig) {
                            if (existingName === idxName && Boolean(existingSpec.options?.unique) === Boolean(options.unique)) {
                                return idxName;
                            }
                            const conflictErr = new Error(
                                `IndexOptionsConflict: Index with name ${existingName} already exists with different options on ${keySig}`
                            );
                            conflictErr.code = 85;
                            throw conflictErr;
                        }
                    }
                    if (col.indexes.has(idxName)) return idxName;
                    col.indexes.set(idxName, { keys, options });
                    if (options.unique) {
                        const existing = [...col.docs];
                        col.docs = [];
                        try {
                            validateUniqueIndexes(col, existing);
                            col.docs = existing;
                        } catch (err) {
                            col.docs = existing;
                            col.indexes.delete(idxName);
                            throw err;
                        }
                    }
                    return idxName;
                },
                async dropIndex(idxName) {
                    if (!col.indexes.has(idxName)) {
                        throw new Error(`IndexNotFound: ${idxName}`);
                    }
                    col.indexes.delete(idxName);
                },
                async indexes() {
                    return Array.from(col.indexes.entries()).map(([idxName, spec]) => ({
                        name: idxName,
                        key: spec.keys,
                        ...spec.options
                    }));
                }
            };
        },
        async startSession() {
            return {
                async withTransaction(fn) {
                    const snap = snapshotDocs();
                    try {
                        await fn();
                    } catch (err) {
                        restoreDocs(snap);
                        throw err;
                    }
                },
                async endSession() {}
            };
        },
        snapshotAll() {
            return snapshotDocs();
        }
    };

    return db;
}

async function seedFlatFixture(db) {
    for (const spec of ORIGINAL_FLAT_INDEX_SPECS) {
        await db.collection(spec.collection).createIndex(spec.keys, spec.options);
    }
    // Add unrelated indexes that must survive forward + rollback
    await db.collection('tournaments').createIndex({ season: 1 }, { name: 'season_1' });
    await db.collection('teams').createIndex({ code: 1 }, { name: 'code_1', unique: true });

    const flatId = new mongoose.Types.ObjectId('69a2b2ba532487310905ecab');
    const distinctTourId = new mongoose.Types.ObjectId('69a2b2ba532487310905eeee');
    const user1 = new mongoose.Types.ObjectId();
    const user2 = new mongoose.Types.ObjectId();
    const orphanUser = new mongoose.Types.ObjectId();

    await db.collection('tournaments').insertOne({
        _id: flatId,
        name: 'Epl-2026',
        status: 'OPEN',
        isDefaultLegacy: true
    });

    // Legacy runtime collections (must never be touched)
    await db.collection('teams').insertOne({ _id: new mongoose.Types.ObjectId(), code: 'GT', name: 'Gujarat Titans' });
    await db.collection('players').insertOne({ _id: new mongoose.Types.ObjectId(), srNo: 1, name: 'Test Player' });
    await db.collection('auctionstates').insertOne({ _id: new mongoose.Types.ObjectId(), status: 'WAITING' });
    await db.collection('trades').insertOne({ _id: new mongoose.Types.ObjectId(), status: 'PENDING' });

    // One membership WITHOUT tournamentId, one WITH distinct tournamentId, one orphaned user
    const tu1Id = new mongoose.Types.ObjectId();
    const tu2Id = new mongoose.Types.ObjectId();
    const tu3Id = new mongoose.Types.ObjectId();

    await db.collection('tournamentusers').insertMany([
        { _id: tu1Id, tournament: flatId, user: user1, teamCode: 'GT' },
        { _id: tu2Id, tournament: flatId, tournamentId: distinctTourId, user: user2, teamCode: 'RCB' },
        { _id: tu3Id, tournament: flatId, user: orphanUser, teamCode: null }
    ]);

    return { flatId, distinctTourId, tu1Id, tu2Id, tu3Id, user1, user2, orphanUser };
}

describe('Hierarchical Migration Rollback Safety & Recovery', () => {
    test('refuses to target production or Dream11 databases', () => {
        assert.throws(
            () => assertSafeRollbackTarget({ uri: 'mongodb://prod/auction_v2', dbName: 'auction_v2', env: {} }),
            /Refusing to run rollback against protected database/
        );
        assert.throws(
            () => assertSafeRollbackTarget({ uri: 'mongodb://x/dream11', dbName: 'dream11', env: {} }),
            /Refusing to run rollback against protected database/
        );
        assert.throws(
            () => assertSafeRollbackTarget({
                uri: 'mongodb://same-uri/test',
                dbName: 'test',
                env: { MONGO_URI: 'mongodb://same-uri/test' }
            }),
            /production MONGO_URI/
        );
        assert.throws(
            () => assertSafeRollbackTarget({
                uri: 'mongodb://d11-uri/test',
                dbName: 'test',
                env: { DREAM11_MONGO_URI: 'mongodb://d11-uri/test' }
            }),
            /DREAM11_MONGO_URI/
        );
    });

    test('forward migrate + rollback restores exact tournamentId, tournament, seasonId removal, flat Tournament, indexes, and legacy collections', async () => {
        const db = createRollbackConstraintDb();
        const { flatId, distinctTourId, tu1Id, tu2Id, tu3Id } = await seedFlatFixture(db);

        await executeHierarchyMigration({
            db,
            startSession: () => db.startSession(),
            execute: true,
            logger: { log() {} }
        });

        // Dry-run rollback makes zero changes
        const dryRes = await executeHierarchyRollback({
            db,
            startSession: () => db.startSession(),
            execute: false,
            logger: { log() {} }
        });
        assert.equal(dryRes.executed, false);
        assert.equal(await db.collection('seasons').countDocuments(), 1);

        // Execute rollback
        const rbRes = await executeHierarchyRollback({
            db,
            startSession: () => db.startSession(),
            execute: true,
            logger: { log() {} }
        });
        assert.equal(rbRes.stage, 'ROLLBACK_COMPLETED');

        // Flat tournament restored, parent/season removed
        const tours = await db.collection('tournaments').find({}).toArray();
        assert.equal(tours.length, 1);
        assert.equal(String(tours[0]._id), String(flatId));
        assert.equal(tours[0].name, 'Epl-2026');
        assert.equal(await db.collection('seasons').countDocuments(), 0);
        assert.equal(await db.collection('_migration_state').countDocuments(), 0);

        // Exact tournamentId, tournament, and seasonId removal on memberships
        const tu1 = await db.collection('tournamentusers').findOne({ _id: tu1Id });
        const tu2 = await db.collection('tournamentusers').findOne({ _id: tu2Id });
        const tu3 = await db.collection('tournamentusers').findOne({ _id: tu3Id });

        assert.equal(String(tu1.tournament), String(flatId));
        assert.equal(Object.prototype.hasOwnProperty.call(tu1, 'tournamentId'), false);
        assert.equal(Object.prototype.hasOwnProperty.call(tu1, 'seasonId'), false);
        assert.equal(tu1.teamCode, 'GT');

        assert.equal(String(tu2.tournament), String(flatId));
        assert.equal(String(tu2.tournamentId), String(distinctTourId));
        assert.equal(Object.prototype.hasOwnProperty.call(tu2, 'seasonId'), false);
        assert.equal(tu2.teamCode, 'RCB');

        assert.equal(String(tu3.tournament), String(flatId));
        assert.equal(Object.prototype.hasOwnProperty.call(tu3, 'seasonId'), false);
        assert.equal(tu3.teamCode, null);

        // Original 7 flat indexes + unrelated indexes restored
        for (const [colName, idxName] of OBSOLETE_FLAT_UNIQUE_INDEXES) {
            const idxs = await db.collection(colName).indexes();
            assert.ok(idxs.some(i => i.name === idxName && i.unique === true), `Missing restored ${colName}.${idxName}`);
        }
        const tourIdxs = await db.collection('tournaments').indexes();
        assert.ok(tourIdxs.some(i => i.name === 'season_1'));

        // Legacy collections untouched
        assert.equal(await db.collection('teams').countDocuments(), 1);
        assert.equal(await db.collection('players').countDocuments(), 1);
        assert.equal(await db.collection('auctionstates').countDocuments(), 1);
        assert.equal(await db.collection('trades').countDocuments(), 1);
    });

    test('idempotent rollback when already ROLLBACK_COMPLETED and safe re-run after interruptions across all stages', async () => {
        const db = createRollbackConstraintDb();
        const { flatId, tu1Id, tu2Id, distinctTourId } = await seedFlatFixture(db);

        await executeHierarchyMigration({
            db,
            startSession: () => db.startSession(),
            execute: true,
            logger: { log() {} }
        });

        // 1. Crash during Stage 1 index drop
        await assert.rejects(
            () => executeHierarchyRollback({
                db,
                startSession: () => db.startSession(),
                execute: true,
                stopAfterDropIndexCount: 2,
                logger: { log() {} }
            }),
            /Simulated crash after dropping 2 replacement index/
        );

        // 2. Crash during Stage 2 transaction (data rolled back cleanly)
        await assert.rejects(
            () => executeHierarchyRollback({
                db,
                startSession: () => db.startSession(),
                execute: true,
                failInStage2: true,
                logger: { log() {} }
            }),
            /Simulated crash during Rollback Stage 2/
        );
        assert.equal(await db.collection('seasons').countDocuments(), 1);

        // 3. Crash during Stage 3 index restoration
        await assert.rejects(
            () => executeHierarchyRollback({
                db,
                startSession: () => db.startSession(),
                execute: true,
                stopAfterCreateIndexCount: 3,
                logger: { log() {} }
            }),
            /Simulated crash after restoring 3 original index/
        );

        // 4. Crash right before Stage 4 cleanup
        await assert.rejects(
            () => executeHierarchyRollback({
                db,
                startSession: () => db.startSession(),
                execute: true,
                failBeforeCleanup: true,
                logger: { log() {} }
            }),
            /Simulated crash before Rollback Stage 4 cleanup/
        );

        // 5. Final resume succeeds cleanly
        const finalRes = await executeHierarchyRollback({
            db,
            startSession: () => db.startSession(),
            execute: true,
            logger: { log() {} }
        });
        assert.equal(finalRes.stage, 'ROLLBACK_COMPLETED');
        assert.equal(String((await db.collection('tournaments').findOne({}))._id), String(flatId));
        assert.equal(String((await db.collection('tournamentusers').findOne({ _id: tu2Id })).tournamentId), String(distinctTourId));
        assert.equal(Object.prototype.hasOwnProperty.call(await db.collection('tournamentusers').findOne({ _id: tu1Id }), 'seasonId'), false);

        // 6. Idempotent if state is ROLLBACK_COMPLETED
        await db.collection('_migration_state').insertOne({ _id: MIGRATION_STATE_ID, stage: 'ROLLBACK_COMPLETED' });
        const idemRes = await executeHierarchyRollback({
            db,
            startSession: () => db.startSession(),
            execute: true,
            logger: { log() {} }
        });
        assert.equal(idemRes.idempotent, true);
    });

    test('refuses rollback when backup data is incomplete or inconsistent', async () => {
        const db = createRollbackConstraintDb();
        const { flatId } = await seedFlatFixture(db);

        await executeHierarchyMigration({
            db,
            startSession: () => db.startSession(),
            execute: true,
            logger: { log() {} }
        });

        // Remove one membership backup -> must refuse without modifying DB
        const oneBackup = await db.collection(TOURNAMENT_USERS_BACKUP_COL).findOne({});
        await db.collection(TOURNAMENT_USERS_BACKUP_COL).deleteOne({ _id: oneBackup._id });

        await assert.rejects(
            () => executeHierarchyRollback({
                db,
                startSession: () => db.startSession(),
                execute: true,
                logger: { log() {} }
            }),
            /missing backup record for tournamentusers/
        );
        // State untouched
        assert.equal(await db.collection('seasons').countDocuments(), 1);

        // Remove flat backup -> must refuse
        await db.collection('legacy_flat_tournaments_backup').deleteOne({ _id: flatId });
        await assert.rejects(
            () => executeHierarchyRollback({
                db,
                startSession: () => db.startSession(),
                execute: true,
                logger: { log() {} }
            }),
            /missing or invalid flat tournament backup/
        );
    });
});
