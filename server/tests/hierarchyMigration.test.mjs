/**
 * Isolated Multi-Season Hierarchy Migration Test Suite.
 * Uses a constraint-enforcing in-memory MongoDB fixture (enforces unique/partial/sparse
 * indexes, E11000 duplicate key errors, and transaction rollback) — NEVER touches staging or production.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import {
    MIGRATION_STATE_ID,
    OBSOLETE_FLAT_UNIQUE_INDEXES,
    REPLACEMENT_INDEX_SPECS,
    POST_DROP_INDEX_SPECS,
    executeHierarchyMigration
} from '../scripts/migrate_hierarchy_to_seasons.mjs';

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

function createConstraintDb() {
    const collections = new Map(); // name -> { docs: [], indexes: Map<name, { keys, options }> }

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
                        const base = { ...(filter._id ? { _id: filter._id } : { _id: new mongoose.Types.ObjectId() }), ...(update.$setOnInsert || {}), ...(update.$set || {}) };
                        validateUniqueIndexes(col, [base]);
                        col.docs.push(base);
                        return { matchedCount: 0, upsertedCount: 1 };
                    }
                    if (update.$set) {
                        const updated = { ...col.docs[idx], ...update.$set };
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
                            updatedDocs.push({ idx, doc: { ...d, ...(update.$set || {}) } });
                        }
                    });
                    validateUniqueIndexes(col, updatedDocs.map(u => u.doc), matchedIndices);
                    for (const u of updatedDocs) {
                        col.docs[u.idx] = u.doc;
                    }
                    return { matchedCount: matchedIndices.size, modifiedCount: updatedDocs.length };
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
                    // Validate existing documents against new unique index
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
                async listIndexes() {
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
        }
    };

    return db;
}

async function seedMultiSeasonFixture(db) {
    const iplS1Id = new mongoose.Types.ObjectId();
    const iplS2Id = new mongoose.Types.ObjectId();
    const wcS1Id = new mongoose.Types.ObjectId();
    const p1Id = new mongoose.Types.ObjectId();
    const p2Id = new mongoose.Types.ObjectId();
    const u1Id = new mongoose.Types.ObjectId();
    const u2Id = new mongoose.Types.ObjectId();

    // Seed old flat unique indexes + unrelated indexes
    await db.collection('tournaments').createIndex({ season: 1 }, { name: 'season_1' });
    await db.collection('tournaments').createIndex({ isDefaultLegacy: 1 }, { name: 'isDefaultLegacy_1', unique: true, partialFilterExpression: { isDefaultLegacy: true } });
    await db.collection('players').createIndex({ srNo: 1 }, { name: 'srNo_1', unique: true });
    await db.collection('seasonteams').createIndex({ tournamentId: 1, code: 1 }, { name: 'tournamentId_1_code_1', unique: true });
    await db.collection('seasonplayers').createIndex({ tournamentId: 1, masterPlayerId: 1 }, { name: 'tournamentId_1_masterPlayerId_1', unique: true });
    await db.collection('seasonauctionstates').createIndex({ tournamentId: 1 }, { name: 'tournamentId_1', unique: true });
    await db.collection('seasontrades').createIndex({ tournamentId: 1, status: 1 }, { name: 'tournamentId_1_status_1' });
    await db.collection('tournamentusers').createIndex({ tournament: 1, user: 1 }, { name: 'tournament_1_user_1', unique: true });
    await db.collection('tournamentusers').createIndex({ tournament: 1, teamCode: 1 }, { name: 'tournament_1_teamCode_1', unique: true, partialFilterExpression: { teamCode: { $type: 'string' } } });
    await db.collection('seasonuserinteractions').createIndex({ userId: 1, tournamentId: 1 }, { name: 'userId_1_tournamentId_1', unique: true });

    await db.collection('players').insertMany([
        { _id: p1Id, srNo: 1, name: 'Virat Kohli', playerId: 101 },
        { _id: p2Id, srNo: 2, name: 'Rohit Sharma', playerId: 102 }
    ]);

    await db.collection('tournaments').insertMany([
        {
            _id: iplS1Id,
            name: 'IPL Fantasy League Season 1',
            season: 1,
            seasonName: 'IPL 2025',
            isDefaultLegacy: false,
            status: 'CLOSED',
            seasonPhase: 'SEASON_ENDED',
            nextTournamentId: iplS2Id,
            createdAt: new Date('2025-03-01')
        },
        {
            _id: iplS2Id,
            name: 'IPL Fantasy League Season 2',
            season: 2,
            seasonName: 'IPL 2026',
            status: 'OPEN',
            seasonPhase: 'NOT_STARTED',
            previousTournamentId: iplS1Id,
            retentionConfig: { maxRetentions: 3, baseRtmCards: 2, pricingMode: 'PREDEFINED_SLOTS', predefinedSlotPrices: [16, 14, 12] },
            createdAt: new Date('2026-01-01')
        },
        {
            _id: wcS1Id,
            name: 'World Cup Fantasy',
            season: 1,
            seasonName: 'WC 2026',
            isDefaultLegacy: false,
            status: 'OPEN',
            seasonPhase: 'NOT_STARTED',
            createdAt: new Date('2026-06-01')
        }
    ]);

    // Same team codes (MI, CSK), same masterPlayerId (p1Id, p2Id), independent auction states, and same users across IPL S1, IPL S2, and WC S1
    for (const [tid, seasonNum] of [[iplS1Id, 1], [iplS2Id, 2], [wcS1Id, 1]]) {
        await db.collection('seasonteams').insertMany([
            { tournamentId: tid, season: seasonNum, code: 'MI', name: 'Mumbai Indians', remainingPurse: 120 },
            { tournamentId: tid, season: seasonNum, code: 'CSK', name: 'Chennai Super Kings', remainingPurse: 120 }
        ]);
        await db.collection('seasonplayers').insertMany([
            { tournamentId: tid, season: seasonNum, masterPlayerId: p1Id, status: 'AVAILABLE' },
            { tournamentId: tid, season: seasonNum, masterPlayerId: p2Id, status: 'AVAILABLE' }
        ]);
        await db.collection('seasonauctionstates').insertOne({
            tournamentId: tid,
            season: seasonNum,
            status: 'WAITING',
            currentBid: 0
        });
        await db.collection('tournamentusers').insertMany([
            { tournament: tid, user: u1Id, teamCode: 'MI' },
            { tournament: tid, user: u2Id, teamCode: 'CSK' }
        ]);
    }

    await db.collection('seasonuserinteractions').insertOne({
        userId: u1Id,
        tournamentId: iplS1Id,
        selectedAction: 'ENTER_NEW_SEASON'
    });

    return { iplS1Id, iplS2Id, wcS1Id, p1Id, p2Id, u1Id, u2Id };
}

describe('Multi-Season Populated Fixture Migration Safety & Index Ordering', () => {
    test('dry run makes zero writes and zero index changes on populated fixture', async () => {
        const db = createConstraintDb();
        await seedMultiSeasonFixture(db);

        const res = await executeHierarchyMigration({
            db,
            startSession: () => db.startSession(),
            execute: false,
            logger: { log: () => {} }
        });

        assert.equal(res.executed, false);
        assert.equal((await db.collection('seasons').find().toArray()).length, 0);
        assert.equal((await db.collection('tournaments').find().toArray()).length, 3);
        assert.equal((await db.collection('seasonteams').find().toArray()).filter(t => t.seasonId).length, 0);
        const teamIndexes = (await db.collection('seasonteams').listIndexes()).map(i => i.name);
        assert.ok(teamIndexes.includes('tournamentId_1_code_1'));
        assert.ok(!teamIndexes.includes('seasonId_1_code_1'));
    });

    test('migrates IPL S1 + IPL S2 under same Parent without E11000, enforces seasonId uniqueness, and preserves unrelated indexes', async () => {
        const db = createConstraintDb();
        const ids = await seedMultiSeasonFixture(db);

        const res = await executeHierarchyMigration({
            db,
            startSession: () => db.startSession(),
            execute: true,
            logger: { log: () => {} }
        });

        assert.equal(res.stage, 'COMPLETED');

        // 1. Parent Tournaments & Child Seasons mapping
        const parents = await db.collection('tournaments').find().toArray();
        const seasons = await db.collection('seasons').find().toArray();
        const backups = await db.collection('legacy_flat_tournaments_backup').find().toArray();

        assert.equal(parents.length, 2);
        assert.ok(parents.every(p => p.isParentTournament === true));
        assert.equal(seasons.length, 3);
        assert.equal(backups.length, 3);

        const sIpl1 = seasons.find(s => String(s._id) === String(ids.iplS1Id));
        const sIpl2 = seasons.find(s => String(s._id) === String(ids.iplS2Id));
        const sWc1 = seasons.find(s => String(s._id) === String(ids.wcS1Id));

        assert.equal(String(sIpl1.tournamentId), String(sIpl2.tournamentId));
        assert.notEqual(String(sIpl1.tournamentId), String(sWc1.tournamentId));
        assert.notEqual(String(sIpl1._id), String(sIpl2._id));

        // 2. All season-scoped records carry exact seasonId AND parent tournamentId
        const allTeams = await db.collection('seasonteams').find().toArray();
        assert.equal(allTeams.length, 6);
        const iplTeams = allTeams.filter(t => String(t.tournamentId) === String(sIpl1.tournamentId));
        assert.equal(iplTeams.length, 4); // MI & CSK in S1 + MI & CSK in S2 under SAME parent tournamentId!
        assert.equal(new Set(iplTeams.map(t => String(t.seasonId))).size, 2);

        const allPlayers = await db.collection('seasonplayers').find().toArray();
        assert.equal(allPlayers.length, 6);
        assert.ok(allPlayers.every(p => p.seasonId && p.tournamentId));

        const allStates = await db.collection('seasonauctionstates').find().toArray();
        assert.equal(allStates.length, 3);
        assert.equal(new Set(allStates.map(s => String(s.seasonId))).size, 3);

        const allUsers = await db.collection('tournamentusers').find().toArray();
        assert.equal(allUsers.length, 6);
        assert.equal(allUsers.filter(u => String(u.tournament) === String(sIpl1.tournamentId)).length, 4);

        const interactions = await db.collection('seasonuserinteractions').find().toArray();
        assert.equal(interactions.length, 1);
        assert.equal(String(interactions[0].seasonId), String(ids.iplS1Id));
        assert.equal(String(interactions[0].tournamentId), String(sIpl1.tournamentId));

        // 3. Old obsolete flat unique indexes dropped; new indexes created; unrelated indexes intact
        for (const [colName, oldIdx] of OBSOLETE_FLAT_UNIQUE_INDEXES) {
            const idxList = await db.collection(colName).listIndexes();
            if (colName === 'seasonauctionstates' && oldIdx === 'tournamentId_1') {
                const recreated = idxList.find(i => i.name === oldIdx);
                assert.ok(recreated && !recreated.unique, 'seasonauctionstates.tournamentId_1 must be non-unique after Stage 3');
            } else {
                assert.ok(!idxList.some(i => i.name === oldIdx), `Obsolete index ${colName}.${oldIdx} should be dropped`);
            }
        }
        for (const spec of [...REPLACEMENT_INDEX_SPECS, ...POST_DROP_INDEX_SPECS]) {
            const idxName = spec.options.name;
            const idxNames = (await db.collection(spec.collection).listIndexes()).map(i => i.name);
            assert.ok(idxNames.includes(idxName), `Replacement index ${spec.collection}.${idxName} should exist`);
        }
        assert.ok((await db.collection('players').listIndexes()).some(i => i.name === 'srNo_1'));
        assert.ok((await db.collection('tournaments').listIndexes()).some(i => i.name === 'season_1'));
        assert.ok((await db.collection('seasontrades').listIndexes()).some(i => i.name === 'tournamentId_1_status_1'));

        // 4. Duplicate records within ONE season are rejected with E11000
        await assert.rejects(
            () => db.collection('seasonteams').insertOne({ tournamentId: sIpl1.tournamentId, seasonId: ids.iplS1Id, season: 1, code: 'MI', name: 'Dup MI', remainingPurse: 120 }),
            err => err.code === 11000
        );
        await assert.rejects(
            () => db.collection('seasonplayers').insertOne({ tournamentId: sIpl1.tournamentId, seasonId: ids.iplS1Id, season: 1, masterPlayerId: ids.p1Id }),
            err => err.code === 11000
        );
        await assert.rejects(
            () => db.collection('tournamentusers').insertOne({ tournament: sIpl1.tournamentId, seasonId: ids.iplS1Id, user: ids.u1Id, teamCode: 'RCB' }),
            err => err.code === 11000
        );

        // 5. Equivalent MI record in a DIFFERENT season (S3) under the SAME Parent Tournament succeeds!
        const iplS3Id = new mongoose.Types.ObjectId();
        await db.collection('seasonteams').insertOne({
            tournamentId: sIpl1.tournamentId,
            seasonId: iplS3Id,
            season: 3,
            code: 'MI',
            name: 'Mumbai Indians',
            remainingPurse: 120
        });
    });

    test('interrupted migration after Stage 1, Stage 2, and Stage 3 resumes cleanly and idempotently', async () => {
        for (const stopStage of [1, 2, 3]) {
            const db = createConstraintDb();
            const ids = await seedMultiSeasonFixture(db);

            const interrupted = await executeHierarchyMigration({
                db,
                startSession: () => db.startSession(),
                execute: true,
                stopAfterStage: stopStage,
                logger: { log: () => {} }
            });
            assert.notEqual(interrupted.stage, 'COMPLETED');

            // Resume execution without losing data or failing on partial state
            const resumed = await executeHierarchyMigration({
                db,
                startSession: () => db.startSession(),
                execute: true,
                logger: { log: () => {} }
            });
            assert.equal(resumed.stage, 'COMPLETED');

            // Re-run again idempotently
            const rerun = await executeHierarchyMigration({
                db,
                startSession: () => db.startSession(),
                execute: true,
                logger: { log: () => {} }
            });
            assert.equal(rerun.stage, 'COMPLETED');

            const stateDoc = await db.collection('_migration_state').findOne({ _id: MIGRATION_STATE_ID });
            assert.equal(stateDoc.stage, 'COMPLETED');
            assert.equal((await db.collection('seasons').find().toArray()).length, 3);
            assert.equal((await db.collection('seasonteams').find({ seasonId: ids.iplS1Id }).toArray()).length, 2);
            assert.equal((await db.collection('seasonteams').find({ seasonId: ids.iplS2Id }).toArray()).length, 2);
        }
    });

    test('recovers cleanly from crash after EVERY individual replacement index creation and EVERY old index drop', async () => {
        for (let i = 1; i <= REPLACEMENT_INDEX_SPECS.length; i++) {
            const db = createConstraintDb();
            await seedMultiSeasonFixture(db);
            await assert.rejects(
                () => executeHierarchyMigration({
                    db,
                    startSession: () => db.startSession(),
                    execute: true,
                    stopAfterCreateIndexCount: i,
                    logger: { log: () => {} }
                }),
                /Simulated crash after creating/
            );
            const resumed = await executeHierarchyMigration({
                db,
                startSession: () => db.startSession(),
                execute: true,
                logger: { log: () => {} }
            });
            assert.equal(resumed.stage, 'COMPLETED');
        }

        for (let j = 1; j <= OBSOLETE_FLAT_UNIQUE_INDEXES.length; j++) {
            const db = createConstraintDb();
            await seedMultiSeasonFixture(db);
            await assert.rejects(
                () => executeHierarchyMigration({
                    db,
                    startSession: () => db.startSession(),
                    execute: true,
                    stopAfterDropIndexCount: j,
                    logger: { log: () => {} }
                }),
                /Simulated crash after processing/
            );
            const resumed = await executeHierarchyMigration({
                db,
                startSession: () => db.startSession(),
                execute: true,
                logger: { log: () => {} }
            });
            assert.equal(resumed.stage, 'COMPLETED');
        }
    });

    test('rolls back Stage 1 crash after backup and Stage 4 crash cleanly, and resumes to completion', async () => {
        // Crash during Stage 1 after backup before parent/season insertion (transaction rolls back)
        const db1 = createConstraintDb();
        await seedMultiSeasonFixture(db1);
        const origInsertMany = db1.collection('tournaments').insertMany.bind(db1.collection('tournaments'));
        let failOnce = true;
        const db1Wrapped = {
            collection(name) {
                const c = db1.collection(name);
                if (name === 'tournaments') {
                    return {
                        ...c,
                        async insertMany(docs) {
                            if (failOnce) {
                                failOnce = false;
                                throw new Error('Simulated crash after backup before parent insert');
                            }
                            return origInsertMany(docs);
                        }
                    };
                }
                return c;
            },
            startSession: () => db1.startSession()
        };

        await assert.rejects(
            () => executeHierarchyMigration({
                db: db1Wrapped,
                startSession: () => db1Wrapped.startSession(),
                execute: true,
                logger: { log: () => {} }
            }),
            /Simulated crash after backup/
        );
        // Transaction rolled back backup & parents & seasons
        assert.equal((await db1.collection('legacy_flat_tournaments_backup').find().toArray()).length, 0);
        assert.equal((await db1.collection('seasons').find().toArray()).length, 0);

        const resumed1 = await executeHierarchyMigration({
            db: db1,
            startSession: () => db1.startSession(),
            execute: true,
            logger: { log: () => {} }
        });
        assert.equal(resumed1.stage, 'COMPLETED');

        // Crash during Stage 4 transaction (rolls back rewrite & flat deletion), then resume
        const db4 = createConstraintDb();
        await seedMultiSeasonFixture(db4);
        await assert.rejects(
            () => executeHierarchyMigration({
                db: db4,
                startSession: () => db4.startSession(),
                execute: true,
                failInStage4: true,
                logger: { log: () => {} }
            }),
            /Simulated crash during Stage 4/
        );
        assert.equal((await db4.collection('tournaments').find().toArray()).length, 5); // 3 flat + 2 parents still intact after Stage 4 rollback
        const resumed4 = await executeHierarchyMigration({
            db: db4,
            startSession: () => db4.startSession(),
            execute: true,
            logger: { log: () => {} }
        });
        assert.equal(resumed4.stage, 'COMPLETED');
        assert.equal((await db4.collection('tournaments').find().toArray()).length, 2);
    });

    test('aborts safely on corrupt backup, conflicting parent/season, or duplicate data blocking unique index, while preserving unrelated parent tournament', async () => {
        // 1. Corrupt existing backup stops without writing
        const dbBadBackup = createConstraintDb();
        const ids1 = await seedMultiSeasonFixture(dbBadBackup);
        await dbBadBackup.collection('legacy_flat_tournaments_backup').insertOne({
            _id: ids1.iplS1Id,
            name: 'CORRUPTED NAME',
            season: 1
        });
        await assert.rejects(
            () => executeHierarchyMigration({
                db: dbBadBackup,
                startSession: () => dbBadBackup.startSession(),
                execute: true,
                logger: { log: () => {} }
            }),
            /Backup mismatch/
        );
        assert.equal((await dbBadBackup.collection('seasons').find().toArray()).length, 0);

        // 2. Existing Season with conflicting tournamentId aborts cleanly
        const dbConflict = createConstraintDb();
        const ids2 = await seedMultiSeasonFixture(dbConflict);
        await dbConflict.collection('seasons').insertOne({
            _id: ids2.iplS1Id,
            tournamentId: new mongoose.Types.ObjectId(),
            seasonNumber: 1,
            seasonName: 'Conflicting'
        });
        await assert.rejects(
            () => executeHierarchyMigration({
                db: dbConflict,
                startSession: () => dbConflict.startSession(),
                execute: true,
                logger: { log: () => {} }
            }),
            /Migration conflict detected/
        );

        // 3. Duplicate data preventing replacement unique index aborts Stage 2 BEFORE Stage 3 drops old indexes
        const dbDup = createConstraintDb();
        const ids3 = await seedMultiSeasonFixture(dbDup);
        // Drop old unique index temporarily just to inject a duplicate (tournamentId, code) that violates new { seasonId, code }
        await dbDup.collection('seasonteams').dropIndex('tournamentId_1_code_1');
        await dbDup.collection('seasonteams').insertOne({
            tournamentId: ids3.iplS1Id,
            season: 1,
            code: 'MI',
            name: 'Duplicate MI',
            remainingPurse: 100
        });
        await dbDup.collection('seasonteams').createIndex({ tournamentId: 1, code: 1 }, { name: 'tournamentId_1_code_1' });
        await assert.rejects(
            () => executeHierarchyMigration({
                db: dbDup,
                startSession: () => dbDup.startSession(),
                execute: true,
                logger: { log: () => {} }
            }),
            err => err.code === 11000
        );
        // Stage 3 did NOT run, Stage 4 did NOT run (3 flat + 2 parents remain)
        assert.ok((await dbDup.collection('seasonplayers').listIndexes()).some(i => i.name === 'tournamentId_1_masterPlayerId_1'));
        assert.equal((await dbDup.collection('tournaments').find().toArray()).length, 5);

        // 4. Unrelated existing Parent Tournament and its Season remain completely untouched
        const dbIsolated = createConstraintDb();
        await seedMultiSeasonFixture(dbIsolated);
        const existingParentId = new mongoose.Types.ObjectId();
        const existingSeasonId = new mongoose.Types.ObjectId();
        await dbIsolated.collection('tournaments').insertOne({
            _id: existingParentId,
            name: 'Champions Trophy Fantasy',
            slug: 'champions-trophy-123456',
            isParentTournament: true,
            status: 'ACTIVE'
        });
        await dbIsolated.collection('seasons').insertOne({
            _id: existingSeasonId,
            tournamentId: existingParentId,
            seasonNumber: 1,
            seasonName: 'CT 2026',
            status: 'OPEN'
        });
        await dbIsolated.collection('seasonteams').insertOne({
            tournamentId: existingParentId,
            seasonId: existingSeasonId,
            season: 1,
            code: 'IND',
            name: 'India',
            remainingPurse: 120
        });

        const resIso = await executeHierarchyMigration({
            db: dbIsolated,
            startSession: () => dbIsolated.startSession(),
            execute: true,
            logger: { log: () => {} }
        });
        assert.equal(resIso.stage, 'COMPLETED');
        assert.equal((await dbIsolated.collection('tournaments').find().toArray()).length, 3); // 2 migrated + 1 unrelated
        const ctTeam = await dbIsolated.collection('seasonteams').findOne({ seasonId: existingSeasonId });
        assert.equal(String(ctTeam.tournamentId), String(existingParentId));
        assert.equal(ctTeam.code, 'IND');
    });

    test('supports explicit admin groupingOverrides for unlinked editions without name-guessing', async () => {
        const db = createConstraintDb();
        const u1 = new mongoose.Types.ObjectId();
        const u2 = new mongoose.Types.ObjectId();
        await db.collection('tournaments').insertMany([
            { _id: u1, name: 'IPL Alpha', season: 1, status: 'CLOSED' },
            { _id: u2, name: 'IPL Beta', season: 2, status: 'OPEN' } // Unlinked!
        ]);

        const res = await executeHierarchyMigration({
            db,
            startSession: () => db.startSession(),
            execute: true,
            groupingOverrides: {
                [String(u1)]: { parentKey: 'ipl', parentName: 'IPL Fantasy League', seasonNumber: 1 },
                [String(u2)]: { parentKey: 'ipl', parentName: 'IPL Fantasy League', seasonNumber: 2 }
            },
            logger: { log: () => {} }
        });

        assert.equal(res.stage, 'COMPLETED');
        const parents = await db.collection('tournaments').find().toArray();
        const seasons = await db.collection('seasons').find().toArray();
        assert.equal(parents.length, 1);
        assert.equal(parents[0].name, 'IPL Fantasy League');
        assert.equal(seasons.length, 2);
        assert.equal(String(seasons[0].tournamentId), String(seasons[1].tournamentId));
    });
});
