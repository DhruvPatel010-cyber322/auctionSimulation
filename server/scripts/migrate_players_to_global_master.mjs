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

export async function executeGlobalPlayerMigration({
    db,
    startSession = null,
    execute = false,
    logger = console
}) {
    const playersCol = db.collection('players');
    const globalPlayersCol = db.collection('globalplayers');
    const seasonPlayersCol = db.collection('seasonplayers');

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

    logger.log(`[GlobalPlayerMigration] Dry-Run Plan:`, JSON.stringify(plan.summary, null, 2));

    if (!execute) {
        return { executed: false, mode: 'DRY_RUN', ...plan };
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

    // Ensure indexes exist after write safely
    await globalPlayersCol.createIndex({ globalPlayerId: 1 }, { unique: true });
    await globalPlayersCol.createIndex({ legacyPlayerId: 1 }, { unique: true, sparse: true });
    await globalPlayersCol.createIndex({ legacySrNo: 1 }, { unique: true, sparse: true });
    await globalPlayersCol.createIndex({ playerId: 1 }, { unique: true, sparse: true });
    await globalPlayersCol.createIndex({ normalizedName: 1 });
    await globalPlayersCol.createIndex({ status: 1, name: 1 });

    logger.log(`[GlobalPlayerMigration] EXECUTION_COMPLETE.`);
    return { executed: true, mode: 'EXECUTE', ...plan };
}

function assertSafeTargetUri(uri) {
    if (!uri) {
        throw new Error('BLOCKED: Set STAGING_MONGO_URI or TARGET_MONGO_URI explicitly. Never auto-reads MONGO_URI or DREAM11_MONGO_URI.');
    }
    const lower = uri.toLowerCase();
    if (lower.includes('dream11') || lower.includes('fantasy')) {
        throw new Error('BLOCKED: Refusing to target Dream11/Fantasy database.');
    }
}

async function runCli() {
    const args = new Set(process.argv.slice(2));
    const isExecute = args.has('--execute');
    const uri = process.env.TARGET_MONGO_URI || process.env.STAGING_MONGO_URI;

    assertSafeTargetUri(uri);

    await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
    await mongoose.connection.asPromise();

    try {
        console.log(`[GlobalPlayerMigration] Connected to db=${mongoose.connection.name} (mode=${isExecute ? 'EXECUTE' : 'DRY-RUN'})`);
        await executeGlobalPlayerMigration({
            db: mongoose.connection.db,
            startSession: () => mongoose.startSession(),
            execute: isExecute,
            logger: console
        });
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
