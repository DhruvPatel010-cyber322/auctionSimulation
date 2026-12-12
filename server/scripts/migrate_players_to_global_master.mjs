/**
 * Non-Destructive Idempotent Initial Global Player Master Migration Script.
 *
 * Maps existing legacy `players` (e.g. initial 250 IPL catalog) into `globalplayers`,
 * preserves original ObjectIds & identity metadata, and safely backfills:
 *   - `players.globalPlayerId` (strictly additive reference; never alters status/soldPrice/soldToTeam/points/perMatchPoints)
 *   - `seasonplayers.globalPlayerId` (matching `masterPlayerId` -> `globalPlayer._id`)
 *
 * Never deletes or recreates legacy `players`.
 * Never guesses ambiguous names or duplicate identities — detects and reports conflicts first.
 * Runs in `--dry-run` mode by default. Pass `--execute` to apply writes.
 * Requires explicit `STAGING_MONGO_URI` or `TARGET_MONGO_URI` (refuses production/Dream11 auto-reads).
 */
import mongoose from 'mongoose';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
    GLOBAL_PLAYER_ROLES,
    normalizeGlobalPlayerName,
    formatGlobalPlayerCode
} from '../models/GlobalPlayer.js';

export const GLOBAL_PLAYER_MIGRATION_STATE_ID = 'global_player_master_v1';

export const PARTIAL_UNIQUE_INDEX_UPGRADES = [
    {
        collection: 'globalplayers',
        name: 'legacyPlayerId_1',
        keys: { legacyPlayerId: 1 },
        options: {
            name: 'legacyPlayerId_1',
            unique: true,
            partialFilterExpression: { legacyPlayerId: { $type: 'objectId' } }
        }
    },
    {
        collection: 'globalplayers',
        name: 'legacySrNo_1',
        keys: { legacySrNo: 1 },
        options: {
            name: 'legacySrNo_1',
            unique: true,
            partialFilterExpression: { legacySrNo: { $type: 'number' } }
        }
    },
    {
        collection: 'globalplayers',
        name: 'playerId_1',
        keys: { playerId: 1 },
        options: {
            name: 'playerId_1',
            unique: true,
            partialFilterExpression: { playerId: { $type: 'string' } }
        }
    },
    {
        collection: 'players',
        name: 'playerId_1',
        keys: { playerId: 1 },
        options: {
            name: 'playerId_1',
            unique: true,
            partialFilterExpression: { playerId: { $type: 'string' } }
        }
    }
];

export const GLOBAL_SUPPORTING_INDEXES = [
    { collection: 'globalplayers', keys: { globalPlayerId: 1 }, options: { name: 'globalPlayerId_1', unique: true } },
    { collection: 'globalplayers', keys: { normalizedName: 1 }, options: { name: 'normalizedName_1' } },
    { collection: 'globalplayers', keys: { status: 1, name: 1 }, options: { name: 'status_1_name_1' } },
    { collection: 'globalplayers', keys: { status: 1, country: 1, role: 1 }, options: { name: 'status_1_country_1_role_1' } },
    { collection: 'globalplayers', keys: { isOverseas: 1, status: 1 }, options: { name: 'isOverseas_1_status_1' } },
    { collection: 'players', keys: { globalPlayerId: 1 }, options: { name: 'globalPlayerId_1', sparse: true } }
];

function stableJson(val) {
    if (val === null || typeof val !== 'object') return JSON.stringify(val);
    if (Array.isArray(val)) return `[${val.map(stableJson).join(',')}]`;
    const keys = Object.keys(val).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(val[k])}`).join(',')}}`;
}

async function getIndexesSafe(col) {
    if (typeof col.indexes === 'function') return await col.indexes();
    if (typeof col.listIndexes === 'function') {
        const cur = await col.listIndexes();
        return typeof cur?.toArray === 'function' ? await cur.toArray() : cur;
    }
    return [];
}

const VALID_ROLES_SET = new Set(GLOBAL_PLAYER_ROLES);

function sameId(a, b) {
    return (a ? String(a) : null) === (b ? String(b) : null);
}

/**
 * Pure deterministic planner for Global Player Master migration.
 * Never mutates inputs. Flags all identity conflicts rather than guessing.
 */
export function planGlobalPlayerMigration(
    legacyPlayers = [],
    existingGlobalPlayers = [],
    existingSeasonPlayers = []
) {
    const conflicts = [];
    const globalInserts = [];
    const playerLinkBackfills = [];
    const seasonPlayerBackfills = [];

    const existingGlobalByLegacyId = new Map();
    const existingGlobalById = new Map();
    const existingGlobalByNormalizedName = new Map();
    const existingGlobalByExternalId = new Map();

    for (const gp of existingGlobalPlayers) {
        const gpIdStr = String(gp._id);
        existingGlobalById.set(gpIdStr, gp);
        if (gp.legacyPlayerId) {
            existingGlobalByLegacyId.set(String(gp.legacyPlayerId), gp);
        }
        const norm = gp.normalizedName || normalizeGlobalPlayerName(gp.name);
        if (norm) {
            if (!existingGlobalByNormalizedName.has(norm)) {
                existingGlobalByNormalizedName.set(norm, []);
            }
            existingGlobalByNormalizedName.get(norm).push(gp);
        }
        if (gp.playerId != null && String(gp.playerId).trim() !== '') {
            existingGlobalByExternalId.set(String(gp.playerId).trim(), gp);
        }
    }

    const usedCodes = new Set(
        existingGlobalPlayers.map((g) => String(g.globalPlayerId || '').toUpperCase()).filter(Boolean)
    );
    let maxCodeSeq = 0;
    for (const code of usedCodes) {
        const m = code.match(/^GPM-(\d+)$/);
        if (m) maxCodeSeq = Math.max(maxCodeSeq, Number.parseInt(m[1], 10));
    }
    for (const p of legacyPlayers) {
        if (Number.isInteger(Number(p.srNo)) && Number(p.srNo) > maxCodeSeq) {
            maxCodeSeq = Number(p.srNo);
        }
    }

    const allocateCode = (preferredSrNo) => {
        if (Number.isInteger(Number(preferredSrNo)) && Number(preferredSrNo) >= 1) {
            const candidate = formatGlobalPlayerCode(Number(preferredSrNo));
            if (!usedCodes.has(candidate)) {
                usedCodes.add(candidate);
                return candidate;
            }
        }
        maxCodeSeq += 1;
        let nextCode = formatGlobalPlayerCode(maxCodeSeq);
        while (usedCodes.has(nextCode)) {
            maxCodeSeq += 1;
            nextCode = formatGlobalPlayerCode(maxCodeSeq);
        }
        usedCodes.add(nextCode);
        return nextCode;
    };

    const seenSourceIds = new Set();
    const seenSourceSrNos = new Map();
    const seenSourceExternalIds = new Map();
    const seenSourceNormalizedNames = new Map();

    const masterTargetByLegacyId = new Map();
    let alreadyLinkedPlayers = 0;

    for (let idx = 0; idx < legacyPlayers.length; idx += 1) {
        const p = legacyPlayers[idx];
        const legacyIdStr = p?._id ? String(p._id) : null;

        if (!legacyIdStr || !mongoose.Types.ObjectId.isValid(legacyIdStr)) {
            conflicts.push({
                type: 'INVALID_ID',
                index: idx,
                name: p?.name || null,
                srNo: p?.srNo ?? null,
                message: 'Missing or invalid legacy Player _id.'
            });
            continue;
        }

        if (seenSourceIds.has(legacyIdStr)) {
            conflicts.push({
                type: 'DUPLICATE_LEGACY_ID',
                legacyPlayerId: legacyIdStr,
                name: p.name,
                message: `Duplicate legacy Player _id: ${legacyIdStr}`
            });
            continue;
        }
        seenSourceIds.add(legacyIdStr);

        const trimmedName = String(p.name || '').trim();
        const trimmedCountry = String(p.country || '').trim();
        const trimmedRole = String(p.role || '').trim();

        if (!trimmedName || !trimmedCountry || !VALID_ROLES_SET.has(trimmedRole)) {
            conflicts.push({
                type: 'INVALID_PROFILE_FIELDS',
                legacyPlayerId: legacyIdStr,
                srNo: p.srNo ?? null,
                name: trimmedName || null,
                country: trimmedCountry || null,
                role: trimmedRole || null,
                message: `Missing required permanent fields (name/country/valid role) on legacy Player "${trimmedName || legacyIdStr}".`
            });
            continue;
        }

        const normName = normalizeGlobalPlayerName(trimmedName);
        if (!normName) {
            conflicts.push({
                type: 'UNNORMALIZABLE_NAME',
                legacyPlayerId: legacyIdStr,
                name: trimmedName,
                message: `Could not derive normalized identity for "${trimmedName}".`
            });
            continue;
        }

        if (p.srNo !== undefined && p.srNo !== null) {
            if (seenSourceSrNos.has(p.srNo)) {
                conflicts.push({
                    type: 'DUPLICATE_SR_NO',
                    legacyPlayerId: legacyIdStr,
                    srNo: p.srNo,
                    conflictingId: seenSourceSrNos.get(p.srNo),
                    message: `Duplicate legacy srNo ${p.srNo} across "${trimmedName}" and "${seenSourceSrNos.get(p.srNo)}".`
                });
                continue;
            }
            seenSourceSrNos.set(p.srNo, `${trimmedName} (${legacyIdStr})`);
        }

        if (p.playerId !== undefined && p.playerId !== null && typeof p.playerId !== 'string') {
            conflicts.push({
                type: 'INCOMPATIBLE_PLAYER_ID_TYPE',
                legacyPlayerId: legacyIdStr,
                name: trimmedName,
                playerIdType: typeof p.playerId,
                message: `Legacy Player "${trimmedName}" has non-string playerId (${typeof p.playerId}); partial unique index expects string or null.`
            });
            continue;
        }
        if (typeof p.playerId === 'string' && p.playerId.trim() === '') {
            conflicts.push({
                type: 'EMPTY_STRING_PLAYER_ID',
                legacyPlayerId: legacyIdStr,
                name: trimmedName,
                message: `Legacy Player "${trimmedName}" has empty string playerId ""; normalize to null before indexing.`
            });
            continue;
        }

        const extId = p.playerId != null && String(p.playerId).trim() !== ''
            ? String(p.playerId).trim()
            : null;
        if (extId) {
            if (seenSourceExternalIds.has(extId)) {
                conflicts.push({
                    type: 'DUPLICATE_EXTERNAL_PLAYER_ID',
                    legacyPlayerId: legacyIdStr,
                    playerId: extId,
                    name: trimmedName,
                    conflictingPlayer: seenSourceExternalIds.get(extId),
                    message: `Duplicate external playerId "${extId}" on "${trimmedName}" and "${seenSourceExternalIds.get(extId)}".`
                });
                continue;
            }
            seenSourceExternalIds.set(extId, `${trimmedName} (${legacyIdStr})`);
        }

        if (seenSourceNormalizedNames.has(normName)) {
            const firstMatch = seenSourceNormalizedNames.get(normName);
            conflicts.push({
                type: 'AMBIGUOUS_DUPLICATE_NAME',
                legacyPlayerId: legacyIdStr,
                name: trimmedName,
                normalizedName: normName,
                conflictingPlayer: firstMatch,
                message: `Ambiguous normalized name "${trimmedName}" matches existing source player "${firstMatch.name}" (${firstMatch.legacyIdStr}). Manual resolution required.`
            });
            continue;
        }
        seenSourceNormalizedNames.set(normName, { legacyIdStr, name: trimmedName });

        // Check match against existing GlobalPlayers (idempotent re-run or pre-existing conflict checks)
        let matchedGlobal =
            existingGlobalByLegacyId.get(legacyIdStr) ||
            existingGlobalById.get(legacyIdStr) ||
            null;

        if (!matchedGlobal && extId && existingGlobalByExternalId.has(extId)) {
            const extMatch = existingGlobalByExternalId.get(extId);
            if (extMatch.legacyPlayerId && !sameId(extMatch.legacyPlayerId, legacyIdStr)) {
                conflicts.push({
                    type: 'GLOBAL_EXTERNAL_ID_COLLISION',
                    legacyPlayerId: legacyIdStr,
                    playerId: extId,
                    existingGlobalId: String(extMatch._id),
                    message: `Existing GlobalPlayer ${extMatch.globalPlayerId} already claims external playerId "${extId}" for a different legacy player.`
                });
                continue;
            }
            matchedGlobal = extMatch;
        }

        if (!matchedGlobal) {
            const nameCandidates = existingGlobalByNormalizedName.get(normName) || [];
            if (nameCandidates.length > 1) {
                conflicts.push({
                    type: 'AMBIGUOUS_EXISTING_GLOBAL',
                    legacyPlayerId: legacyIdStr,
                    name: trimmedName,
                    message: `Multiple existing GlobalPlayer records share normalized name "${normName}". Refusing to guess.`
                });
                continue;
            }
            if (nameCandidates.length === 1) {
                const candidate = nameCandidates[0];
                if (candidate.legacyPlayerId && !sameId(candidate.legacyPlayerId, legacyIdStr)) {
                    conflicts.push({
                        type: 'EXISTING_GLOBAL_CONFLICT',
                        legacyPlayerId: legacyIdStr,
                        name: trimmedName,
                        existingGlobalId: String(candidate._id),
                        message: `Existing GlobalPlayer "${candidate.name}" (${candidate.globalPlayerId}) is already linked to a different legacyPlayerId.`
                    });
                    continue;
                }
                matchedGlobal = candidate;
            }
        }

        const targetGlobalId = matchedGlobal ? matchedGlobal._id : p._id;
        masterTargetByLegacyId.set(legacyIdStr, targetGlobalId);

        if (!matchedGlobal) {
            const globalCode = allocateCode(p.srNo);
            const now = new Date();
            globalInserts.push({
                _id: new mongoose.Types.ObjectId(legacyIdStr),
                globalPlayerId: globalCode,
                legacyPlayerId: new mongoose.Types.ObjectId(legacyIdStr),
                legacySrNo: p.srNo ?? null,
                playerId: extId,
                name: trimmedName,
                normalizedName: normName,
                image: p.image ? String(p.image).trim() : null,
                country: trimmedCountry,
                role: trimmedRole,
                battingStyle: p.battingStyle ? String(p.battingStyle).trim() : null,
                bowlingStyle: p.bowlingStyle ? String(p.bowlingStyle).trim() : null,
                isOverseas: typeof p.isOverseas === 'boolean'
                    ? p.isOverseas
                    : !['india', 'ind'].includes(trimmedCountry.toLowerCase()),
                basePrice: Number(p.basePrice ?? 0.3),
                set: Number(p.set ?? 1),
                battingPositionGroup: p.battingPositionGroup ?? null,
                position: p.position ?? null,
                orgIPLTeam26: p.orgIPLTeam26 ?? null,
                status: 'ACTIVE',
                auditLog: [{
                    adminId: null,
                    operation: 'INITIAL_LEGACY_MIGRATION',
                    reason: `Migrated permanent identity from legacy Player (srNo=${p.srNo ?? 'N/A'})`,
                    after: { globalPlayerId: globalCode, name: trimmedName, country: trimmedCountry, role: trimmedRole },
                    timestamp: now
                }],
                createdAt: now,
                updatedAt: now
            });
        }

        if (!sameId(p.globalPlayerId, targetGlobalId)) {
            playerLinkBackfills.push({
                playerId: p._id,
                globalPlayerId: targetGlobalId
            });
        } else {
            alreadyLinkedPlayers += 1;
        }
    }

    // Plan SeasonPlayer globalPlayerId backfills using masterPlayerId -> targetGlobalId or existing GlobalPlayer
    let alreadyLinkedSeasonPlayers = 0;
    for (const sp of existingSeasonPlayers) {
        if (sp.globalPlayerId) {
            alreadyLinkedSeasonPlayers += 1;
            continue;
        }
        const mId = sp.masterPlayerId ? String(sp.masterPlayerId) : null;
        if (!mId) continue;
        const resolvedGlobal =
            masterTargetByLegacyId.get(mId) ||
            existingGlobalByLegacyId.get(mId)?._id ||
            existingGlobalById.get(mId)?._id ||
            null;
        if (resolvedGlobal) {
            seasonPlayerBackfills.push({
                seasonPlayerId: sp._id,
                globalPlayerId: resolvedGlobal
            });
        } else {
            conflicts.push({
                type: 'UNRESOLVED_SEASON_PLAYER_MASTER',
                seasonPlayerId: String(sp._id),
                masterPlayerId: mId,
                message: `SeasonPlayer ${sp._id} references masterPlayerId ${mId}, which has no resolvable GlobalPlayer identity.`
            });
        }
    }

    return {
        summary: {
            legacyPlayersCount: legacyPlayers.length,
            existingGlobalPlayersCount: existingGlobalPlayers.length,
            expectedGlobalInserts: globalInserts.length,
            expectedLegacyPlayerBackfills: playerLinkBackfills.length,
            alreadyLinkedLegacyPlayers: alreadyLinkedPlayers,
            existingSeasonPlayersCount: existingSeasonPlayers.length,
            expectedSeasonPlayerBackfills: seasonPlayerBackfills.length,
            alreadyLinkedSeasonPlayers,
            conflictsCount: conflicts.length
        },
        globalInserts,
        playerLinkBackfills,
        seasonPlayerBackfills,
        conflicts
    };
}

export async function inspectGlobalPlayerIndexPlan(db) {
    const partialUpgrades = [];
    const supportingCreates = [];

    for (const spec of PARTIAL_UNIQUE_INDEX_UPGRADES) {
        const col = db.collection(spec.collection);
        const existing = await getIndexesSafe(col);
        const matchingKey = existing.find((ix) => stableJson(ix.key) === stableJson(spec.keys));
        const isExactPartial = Boolean(
            matchingKey &&
            matchingKey.name === spec.name &&
            matchingKey.unique === true &&
            !matchingKey.sparse &&
            stableJson(matchingKey.partialFilterExpression || null) === stableJson(spec.options.partialFilterExpression)
        );
        if (isExactPartial) {
            partialUpgrades.push({
                collection: spec.collection,
                name: spec.name,
                action: 'ALREADY_COMPLIANT',
                existingIndex: matchingKey
            });
        } else if (matchingKey) {
            const backupOpts = { name: matchingKey.name };
            if (matchingKey.unique) backupOpts.unique = true;
            if (matchingKey.sparse) backupOpts.sparse = true;
            if (matchingKey.partialFilterExpression) backupOpts.partialFilterExpression = matchingKey.partialFilterExpression;
            partialUpgrades.push({
                collection: spec.collection,
                name: spec.name,
                action: matchingKey.sparse ? 'REPLACE_SPARSE_WITH_PARTIAL' : 'REPLACE_WITH_PARTIAL',
                existingIndex: { collection: spec.collection, keys: matchingKey.key, options: backupOpts },
                targetSpec: spec
            });
        } else {
            partialUpgrades.push({
                collection: spec.collection,
                name: spec.name,
                action: 'CREATE_PARTIAL',
                existingIndex: null,
                targetSpec: spec
            });
        }
    }

    for (const spec of GLOBAL_SUPPORTING_INDEXES) {
        const col = db.collection(spec.collection);
        const existing = await getIndexesSafe(col);
        const matchingKey = existing.find((ix) => stableJson(ix.key) === stableJson(spec.keys));
        supportingCreates.push({
            collection: spec.collection,
            name: spec.options.name,
            action: matchingKey ? 'ALREADY_EXISTS' : 'CREATE',
            targetSpec: spec
        });
    }

    return { partialUpgrades, supportingCreates };
}

export async function executeGlobalPlayerMigration({
    db,
    startSession = null,
    execute = false,
    stopAfterStage = null,
    logger = console
}) {
    const playersCol = db.collection('players');
    const globalPlayersCol = db.collection('globalplayers');
    const seasonPlayersCol = db.collection('seasonplayers');

    const supportsRealDdlAndState =
        typeof globalPlayersCol.indexes === 'function' &&
        typeof globalPlayersCol.dropIndex === 'function' &&
        typeof db.collection('_migration_state')?.findOne === 'function';

    const [legacyPlayers, existingGlobalPlayers, existingSeasonPlayers] = await Promise.all([
        playersCol.find({}).sort({ srNo: 1, _id: 1 }).toArray(),
        globalPlayersCol.find({}).toArray(),
        seasonPlayersCol.find({}).project({ _id: 1, seasonId: 1, masterPlayerId: 1, globalPlayerId: 1 }).toArray()
    ]);

    const plan = planGlobalPlayerMigration(
        legacyPlayers,
        existingGlobalPlayers,
        existingSeasonPlayers
    );

    if (plan.conflicts.length > 0) {
        logger.error('[GlobalPlayerMigration] CONFLICTS_DETECTED:', JSON.stringify(plan.conflicts, null, 2));
        throw new Error(`Migration aborted safely due to ${plan.conflicts.length} conflict(s).`);
    }

    const indexPlan = supportsRealDdlAndState
        ? await inspectGlobalPlayerIndexPlan(db)
        : null;

    logger.log(`[GlobalPlayerMigration] Dry-Run Plan:`, JSON.stringify({
        ...plan.summary,
        ...(indexPlan
            ? {
                partialIndexUpgrades: indexPlan.partialUpgrades.map((u) => `${u.collection}.${u.name}:${u.action}`),
                supportingIndexCreates: indexPlan.supportingCreates.filter((s) => s.action === 'CREATE').map((s) => `${s.collection}.${s.name}`)
            }
            : {})
    }, null, 2));

    if (!execute) {
        return { executed: false, mode: 'DRY_RUN', ...plan, indexPlan };
    }

    let stateCol = null;
    let existingState = null;
    if (supportsRealDdlAndState) {
        stateCol = db.collection('_migration_state');
        existingState = await stateCol.findOne({ _id: GLOBAL_PLAYER_MIGRATION_STATE_ID });
        const pendingIndexOps =
            (indexPlan?.partialUpgrades.some((u) => u.action !== 'ALREADY_COMPLIANT')) ||
            (indexPlan?.supportingCreates.some((s) => s.action === 'CREATE'));
        if (
            existingState?.stage === 'COMPLETED' &&
            plan.globalInserts.length === 0 &&
            plan.playerLinkBackfills.length === 0 &&
            plan.seasonPlayerBackfills.length === 0 &&
            !pendingIndexOps
        ) {
            logger.log('[GlobalPlayerMigration] Already COMPLETED with compliant indexes; nothing to do.');
            return { executed: false, mode: 'EXECUTE', idempotent: true, stage: 'COMPLETED', ...plan, indexPlan };
        }
    }

    // Snapshot pre-migration reference & index state BEFORE modifying data/indexes
    const legacyById = new Map(legacyPlayers.map((p) => [String(p._id), p]));
    const spById = new Map(existingSeasonPlayers.map((sp) => [String(sp._id), sp]));

    const newInsertedIds = plan.globalInserts.map((g) => g._id);
    const prevInsertedIds = Array.isArray(existingState?.insertedGlobalIds) ? existingState.insertedGlobalIds : [];
    const combinedInsertedMap = new Map();
    for (const id of [...prevInsertedIds, ...newInsertedIds]) {
        combinedInsertedMap.set(String(id), id);
    }

    const prevPlayerSnaps = new Map(
        (Array.isArray(existingState?.playerLinkSnapshots) ? existingState.playerLinkSnapshots : [])
            .map((s) => [String(s.playerId), s])
    );
    for (const item of plan.playerLinkBackfills) {
        const key = String(item.playerId);
        if (!prevPlayerSnaps.has(key)) {
            const orig = legacyById.get(key);
            prevPlayerSnaps.set(key, {
                playerId: item.playerId,
                hadGlobalPlayerId: Boolean(orig && Object.prototype.hasOwnProperty.call(orig, 'globalPlayerId')),
                previousGlobalPlayerId: orig?.globalPlayerId ?? null
            });
        }
    }

    const prevSpSnaps = new Map(
        (Array.isArray(existingState?.seasonPlayerLinkSnapshots) ? existingState.seasonPlayerLinkSnapshots : [])
            .map((s) => [String(s.seasonPlayerId), s])
    );
    for (const spItem of plan.seasonPlayerBackfills) {
        const key = String(spItem.seasonPlayerId);
        if (!prevSpSnaps.has(key)) {
            const orig = spById.get(key);
            prevSpSnaps.set(key, {
                seasonPlayerId: spItem.seasonPlayerId,
                hadGlobalPlayerId: Boolean(orig && Object.prototype.hasOwnProperty.call(orig, 'globalPlayerId')),
                previousGlobalPlayerId: orig?.globalPlayerId ?? null
            });
        }
    }

    const existingReplacedMap = new Map(
        (Array.isArray(existingState?.replacedIndexesBackup) ? existingState.replacedIndexesBackup : [])
            .map((b) => [`${b.collection}.${b.options?.name}`, b])
    );
    for (const u of (indexPlan?.partialUpgrades || [])) {
        if (u.existingIndex && u.action !== 'ALREADY_COMPLIANT') {
            const k = `${u.existingIndex.collection}.${u.existingIndex.options.name}`;
            if (!existingReplacedMap.has(k)) {
                existingReplacedMap.set(k, u.existingIndex);
            }
        }
    }

    const existingCreatedSupSet = new Set(
        Array.isArray(existingState?.createdSupportingIndexes) ? existingState.createdSupportingIndexes : []
    );
    for (const s of (indexPlan?.supportingCreates || [])) {
        if (s.action === 'CREATE') {
            existingCreatedSupSet.add(`${s.collection}.${s.name}`);
        }
    }

    // Stage 1 (DDL, outside txn): Save rollback backup & upgrade sparse unique indexes -> partial unique indexes
    // MUST run BEFORE insertMany(globalInserts) so multiple null optional fields never hit E11000 on old sparse indexes.
    if (supportsRealDdlAndState && indexPlan) {
        const needsPartialUpgrade = indexPlan.partialUpgrades.some((u) => u.action !== 'ALREADY_COMPLIANT');
        if (needsPartialUpgrade || !existingState) {
            await stateCol.updateOne(
                { _id: GLOBAL_PLAYER_MIGRATION_STATE_ID },
                {
                    $set: {
                        stage: existingState?.stage || 'INDEX_PRECHECK_SAVED',
                        replacedIndexesBackup: Array.from(existingReplacedMap.values()),
                        createdSupportingIndexes: Array.from(existingCreatedSupSet),
                        updatedAt: new Date()
                    }
                },
                { upsert: true }
            );
        }
        for (const u of indexPlan.partialUpgrades) {
            if (u.action === 'ALREADY_COMPLIANT') continue;
            const col = db.collection(u.collection);
            if (u.existingIndex) {
                await col.dropIndex(u.existingIndex.options.name);
            }
            await col.createIndex(u.targetSpec.keys, u.targetSpec.options);
        }
        await stateCol.updateOne(
            { _id: GLOBAL_PLAYER_MIGRATION_STATE_ID },
            { $set: { stage: 'INDEXES_UPGRADED', updatedAt: new Date() } },
            { upsert: true }
        );
        if (stopAfterStage === 'INDEXES_UPGRADED') {
            return { executed: true, mode: 'EXECUTE', stage: 'INDEXES_UPGRADED', ...plan, indexPlan };
        }
    }

    const applyWrites = async (session = null) => {
        const opts = session ? { session } : {};
        if (plan.globalInserts.length > 0) {
            await globalPlayersCol.insertMany(plan.globalInserts, { ordered: true, ...opts });
        }
        for (const item of plan.playerLinkBackfills) {
            await playersCol.updateOne(
                { _id: item.playerId },
                { $set: { globalPlayerId: item.globalPlayerId } },
                opts
            );
        }
        for (const spItem of plan.seasonPlayerBackfills) {
            await seasonPlayersCol.updateOne(
                { _id: spItem.seasonPlayerId },
                { $set: { globalPlayerId: spItem.globalPlayerId } },
                opts
            );
        }
        if (stateCol) {
            await stateCol.updateOne(
                { _id: GLOBAL_PLAYER_MIGRATION_STATE_ID },
                {
                    $set: {
                        stage: 'DATA_MIGRATED',
                        insertedGlobalIds: Array.from(combinedInsertedMap.values()),
                        playerLinkSnapshots: Array.from(prevPlayerSnaps.values()),
                        seasonPlayerLinkSnapshots: Array.from(prevSpSnaps.values()),
                        replacedIndexesBackup: Array.from(existingReplacedMap.values()),
                        createdSupportingIndexes: Array.from(existingCreatedSupSet),
                        updatedAt: new Date()
                    }
                },
                { upsert: true, ...opts }
            );
        }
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

    if (stopAfterStage === 'DATA_MIGRATED') {
        return { executed: true, mode: 'EXECUTE', stage: 'DATA_MIGRATED', ...plan, indexPlan };
    }

    // Stage 3 (Additive DDL, outside txn): Ensure remaining supporting indexes & mark COMPLETED
    if (supportsRealDdlAndState && indexPlan) {
        for (const s of indexPlan.supportingCreates) {
            if (s.action === 'CREATE') {
                await db.collection(s.collection).createIndex(s.targetSpec.keys, s.targetSpec.options);
            }
        }
        await stateCol.updateOne(
            { _id: GLOBAL_PLAYER_MIGRATION_STATE_ID },
            { $set: { stage: 'COMPLETED', completedAt: new Date(), updatedAt: new Date() } },
            { upsert: true }
        );
    } else {
        // Minimal stub/fakeDb compatibility path (exact partial index options instead of sparse)
        await globalPlayersCol.createIndex({ globalPlayerId: 1 }, { unique: true });
        await globalPlayersCol.createIndex(
            { legacyPlayerId: 1 },
            { unique: true, partialFilterExpression: { legacyPlayerId: { $type: 'objectId' } } }
        );
        await globalPlayersCol.createIndex(
            { legacySrNo: 1 },
            { unique: true, partialFilterExpression: { legacySrNo: { $type: 'number' } } }
        );
        await globalPlayersCol.createIndex(
            { playerId: 1 },
            { unique: true, partialFilterExpression: { playerId: { $type: 'string' } } }
        );
        await globalPlayersCol.createIndex({ normalizedName: 1 });
        await globalPlayersCol.createIndex({ status: 1, name: 1 });
    }

    logger.log(`[GlobalPlayerMigration] EXECUTION_COMPLETE.`);
    return { executed: true, mode: 'EXECUTE', stage: 'COMPLETED', ...plan, indexPlan };
}

/**
 * Safely rolls back an executed Global Player Master migration using `_migration_state` (`global_player_master_v1`).
 * Blocks cleanly if post-migration SeasonPlayer records outside the snapshot reference newly inserted GlobalPlayers.
 */
export async function rollbackGlobalPlayerMigration({
    db,
    startSession = null,
    execute = false,
    logger = console
}) {
    const stateCol = db.collection('_migration_state');
    const globalPlayersCol = db.collection('globalplayers');
    const playersCol = db.collection('players');
    const seasonPlayersCol = db.collection('seasonplayers');

    const stateDoc = await stateCol.findOne({ _id: GLOBAL_PLAYER_MIGRATION_STATE_ID });
    if (!stateDoc) {
        throw new Error(`Rollback aborted: migration state "${GLOBAL_PLAYER_MIGRATION_STATE_ID}" not found.`);
    }
    if (stateDoc.stage === 'ROLLBACK_COMPLETED') {
        logger.log('[GlobalPlayerRollback] Already ROLLBACK_COMPLETED; nothing to do.');
        return { executed: false, stage: 'ROLLBACK_COMPLETED', idempotent: true };
    }

    const insertedGlobalIds = Array.isArray(stateDoc.insertedGlobalIds) ? stateDoc.insertedGlobalIds : [];
    const playerLinkSnapshots = Array.isArray(stateDoc.playerLinkSnapshots) ? stateDoc.playerLinkSnapshots : [];
    const seasonPlayerLinkSnapshots = Array.isArray(stateDoc.seasonPlayerLinkSnapshots) ? stateDoc.seasonPlayerLinkSnapshots : [];
    const replacedIndexesBackup = Array.isArray(stateDoc.replacedIndexesBackup) ? stateDoc.replacedIndexesBackup : [];
    const createdSupportingIndexes = Array.isArray(stateDoc.createdSupportingIndexes) ? stateDoc.createdSupportingIndexes : [];

    // Guard: refuse rollback if post-migration SeasonPlayer docs (not in snapshot) reference inserted GlobalPlayers
    if (insertedGlobalIds.length > 0) {
        const snapshotSpIds = new Set(seasonPlayerLinkSnapshots.map((s) => String(s.seasonPlayerId)));
        const referencingSp = await seasonPlayersCol.find({ globalPlayerId: { $in: insertedGlobalIds } })
            .project({ _id: 1, seasonId: 1 })
            .toArray();
        const postMigrationDeps = referencingSp.filter((sp) => !snapshotSpIds.has(String(sp._id)));
        if (postMigrationDeps.length > 0) {
            throw new Error(
                `Rollback blocked: ${postMigrationDeps.length} post-migration SeasonPlayer record(s) depend on inserted GlobalPlayers. Remove or migrate those seasons first.`
            );
        }
    }

    const plan = {
        globalDeletes: insertedGlobalIds.length,
        playerLinkRestores: playerLinkSnapshots.length,
        seasonPlayerLinkRestores: seasonPlayerLinkSnapshots.length,
        indexRestores: replacedIndexesBackup.length,
        supportingIndexDrops: createdSupportingIndexes.length
    };
    logger.log('[GlobalPlayerRollback] Plan:', JSON.stringify(plan));

    if (!execute) {
        return { executed: false, stage: 'DRY_RUN', plan };
    }

    const applyRollbackWrites = async (session = null) => {
        const opts = session ? { session } : {};
        for (const snap of playerLinkSnapshots) {
            const update = snap.hadGlobalPlayerId
                ? { $set: { globalPlayerId: snap.previousGlobalPlayerId } }
                : { $unset: { globalPlayerId: '' } };
            await playersCol.updateOne({ _id: snap.playerId }, update, opts);
        }
        for (const spSnap of seasonPlayerLinkSnapshots) {
            const update = spSnap.hadGlobalPlayerId
                ? { $set: { globalPlayerId: spSnap.previousGlobalPlayerId } }
                : { $unset: { globalPlayerId: '' } };
            await seasonPlayersCol.updateOne({ _id: spSnap.seasonPlayerId }, update, opts);
        }
        if (insertedGlobalIds.length > 0) {
            await globalPlayersCol.deleteMany({ _id: { $in: insertedGlobalIds } }, opts);
        }
        await stateCol.updateOne(
            { _id: GLOBAL_PLAYER_MIGRATION_STATE_ID },
            { $set: { stage: 'ROLLBACK_DATA_RESTORED', updatedAt: new Date() } },
            opts
        );
    };

    if (typeof startSession === 'function') {
        const session = await startSession();
        try {
            await session.withTransaction(async () => {
                await applyRollbackWrites(session);
            });
        } finally {
            await session.endSession();
        }
    } else {
        await applyRollbackWrites(null);
    }

    // Restore original replaced indexes (e.g., original sparse unique definitions) outside txn
    for (const orig of replacedIndexesBackup) {
        const col = db.collection(orig.collection);
        try {
            const cur = await getIndexesSafe(col);
            const conflicting = cur.find((ix) => stableJson(ix.key) === stableJson(orig.keys));
            if (conflicting) {
                await col.dropIndex(conflicting.name);
            }
        } catch {
            // Ignore if absent
        }
        await col.createIndex(orig.keys, orig.options);
    }

    // Drop ONLY supporting indexes that were created solely by this migration
    for (const specStr of createdSupportingIndexes) {
        const dotIdx = specStr.indexOf('.');
        if (dotIdx <= 0) continue;
        const colName = specStr.slice(0, dotIdx);
        const idxName = specStr.slice(dotIdx + 1);
        try {
            await db.collection(colName).dropIndex(idxName);
        } catch {
            // Already absent
        }
    }

    await stateCol.deleteOne({ _id: GLOBAL_PLAYER_MIGRATION_STATE_ID });
    logger.log('[GlobalPlayerRollback] ROLLBACK_COMPLETED.');
    return { executed: true, stage: 'ROLLBACK_COMPLETED', plan };
}

function assertSafeTargetUri(uri, env = process.env) {
    if (!uri) {
        throw new Error('BLOCKED: Set STAGING_MONGO_URI or TARGET_MONGO_URI explicitly. Never auto-reads MONGO_URI or DREAM11_MONGO_URI.');
    }
    if (env.MONGO_URI && uri === env.MONGO_URI) {
        throw new Error('BLOCKED: Refusing to target MONGO_URI implicitly; use controlled maintenance mode.');
    }
    if (env.DREAM11_MONGO_URI && uri === env.DREAM11_MONGO_URI) {
        throw new Error('BLOCKED: Refusing to target DREAM11_MONGO_URI.');
    }
    const lower = uri.toLowerCase();
    if (lower.includes('dream11') || lower.includes('fantasy')) {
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

    const dbName = String(mongoose.connection.name || '').trim().toLowerCase();
    if (dbName === 'dream11' || /dream11|production|^prod$/i.test(dbName)) {
        await mongoose.disconnect();
        throw new Error(`BLOCKED: Refusing to target protected database "${mongoose.connection.name}".`);
    }

    try {
        console.log(`[GlobalPlayerMigration] Connected to db=${mongoose.connection.name} (op=${isRollback ? 'ROLLBACK' : 'MIGRATE'}, mode=${isExecute ? 'EXECUTE' : 'DRY-RUN'})`);
        if (isRollback) {
            await rollbackGlobalPlayerMigration({
                db: mongoose.connection.db,
                startSession: () => mongoose.startSession(),
                execute: isExecute,
                logger: console
            });
        } else {
            await executeGlobalPlayerMigration({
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
        console.error('GLOBAL_PLAYER_MIGRATION_FAILED:', err.message);
        process.exit(1);
    });
}
