import Team from '../models/Team.js';
import Tournament from '../models/Tournament.js';
import Season from '../models/Season.js';
import Player from '../models/Player.js';
import IplSchedule from '../models/IplSchedule.js';
import { fetchLivePointsApi, computeSeasonRawPoints } from '../config/livePointsApi.js';
import { findUniqueDbPlayer, normalizeApiName } from './playerMatcher.js';
import { getSeasonContext, hydrateSeasonPlayer, SEASON_PLAYER_POPULATE, resolveLegacySeasonOneTournament } from './seasonContext.js';
import { assertTournamentWritable, recordTournamentAudit, TOURNAMENT_OPERATIONS } from './tournamentPolicy.js';
import { parseFlexibleScheduleTimestamp } from '../services/scheduleImportHelper.js';
import { getFixturesForSeason } from '../services/scheduleService.js';
import { activateDuePendingReplacements } from '../services/playerReplacementService.js';

async function loadScheduleForSeasonDoc(tournamentDoc, deps = {}) {
    if (Array.isArray(deps.schedule)) {
        return deps.schedule;
    }
    if (!tournamentDoc) return [];
    const { fixtures } = await getFixturesForSeason(tournamentDoc, {
        IplSchedule: deps.IplSchedule || IplSchedule
    });
    return Array.isArray(fixtures) ? fixtures : [];
}

/**
 * Synchronizes points for a single match from the external API to the DB (Used during Audit)
 */
async function syncMatchPointsForAudit(matchId, ctx = null) {
    console.log(`[Audit] 🔍 Verifying points for match ${matchId}...`);
    try {
        const res = await fetchLivePointsApi(`/points?match_id=${matchId}`);
        if (!res.ok) {
            throw new Error(`Points API returned status ${res.status} for match ${matchId}`);
        }

        const json = await res.json();
        const apiPlayers = json?.data;
        if (!Array.isArray(apiPlayers) || apiPlayers.length === 0) {
            console.warn(`[Audit] ⚠️ No data found for match ${matchId}. Skipping.`);
            return;
        }

        const PlayerModel = ctx?.models?.Player || Player;
        const scopeFilter = ctx?.scopeFilter || {};
        const isSeasonOne = ctx ? ctx.isSeasonOne : true;

        const rawPlayersQuery = isSeasonOne
            ? PlayerModel.find(scopeFilter)
            : PlayerModel.find(scopeFilter).populate(SEASON_PLAYER_POPULATE);
        const rawPlayers = typeof rawPlayersQuery.lean === 'function'
            ? await rawPlayersQuery.lean()
            : await rawPlayersQuery;

        const matchablePlayers = isSeasonOne
            ? rawPlayers
            : rawPlayers.map(p => hydrateSeasonPlayer(p));

        let updatedCount = 0;
        const skippedAmbiguous = [];
        const skippedUnmatched = [];
        const bulkOps = [];
        const fallbackUpdates = [];

        for (const apiP of apiPlayers) {
            const normalized = normalizeApiName(apiP.player);
            const matchResult = findUniqueDbPlayer(matchablePlayers, apiP);

            if (matchResult.ambiguous) {
                skippedAmbiguous.push({ name: normalized, candidates: matchResult.candidates });
                console.warn(
                    `[Audit] ⚠️ Ambiguous match for "${normalized}" — candidates: [${matchResult.candidates.join(', ')}] — skipping`
                );
                continue;
            }

            const dbPlayer = matchResult.player;
            if (!dbPlayer) {
                skippedUnmatched.push(normalized);
                continue;
            }

            const base = Number(apiP.total) || 0;
            const bat = Number(apiP.bat) || 0;
            const bowl = Number(apiP.bowl) || 0;
            const field = Number(apiP.field) || 0;

            const rawMatchPoints = {
                matchId: Number(matchId),
                total: Number(base.toFixed(2)),
                batting: Number(bat.toFixed(2)),
                bowling: Number(bowl.toFixed(2)),
                fielding: Number(field.toFixed(2)),
                announcement: 0
            };

            const updateData = {};

            // 1. Update perMatchPoints history (ALWAYS store raw)
            let updatedPMP = [...(dbPlayer.perMatchPoints || [])];
            const idx = updatedPMP.findIndex(m => Number(m.matchId) === Number(matchId));
            if (idx !== -1) {
                updatedPMP[idx] = rawMatchPoints;
            } else {
                updatedPMP.push(rawMatchPoints);
            }
            updateData.perMatchPoints = updatedPMP;

            // 2. Standardize Player.points to always store season-total RAW points
            updateData.points = computeSeasonRawPoints(updatedPMP);

            // Queue batch update to scoped Player / SeasonPlayer
            bulkOps.push({
                updateOne: {
                    filter: { _id: dbPlayer._id },
                    update: { $set: updateData }
                }
            });
            fallbackUpdates.push({ id: dbPlayer._id, updateData });
            updatedCount++;
        }

        if (bulkOps.length > 0) {
            if (typeof PlayerModel.bulkWrite === 'function') {
                await PlayerModel.bulkWrite(bulkOps, { ordered: false });
            } else {
                for (const op of fallbackUpdates) {
                    await PlayerModel.findByIdAndUpdate(op.id, { $set: op.updateData });
                }
            }
        }
        console.log(
            `[Audit] ✅ Sync Complete for match ${matchId}. Updated: ${updatedCount} | Ambiguous skipped: ${skippedAmbiguous.length} | Unmatched: ${skippedUnmatched.length}`
        );
    } catch (err) {
        console.error(`[Audit] ❌ Failed to sync match ${matchId}:`, err.message);
        throw err;
    }
}

const activeFinalizations = new Set();

/**
 * Applies a finalized week's points to a team idempotently and recomputes totalPoints
 * from the team's weeklyPoints array (preserving existing/backfilled weeks).
 */
export function applyWeeklyScoreToTeam(team, weekNum, weekPoints) {
    const existingWeeklyPoints = Array.isArray(team.weeklyPoints) ? [...team.weeklyPoints] : [];
    const alreadyExists = existingWeeklyPoints.some(wp => Number(wp.week) === Number(weekNum));

    if (!alreadyExists) {
        existingWeeklyPoints.push({
            week: Number(weekNum),
            points: Number((Number(weekPoints) || 0).toFixed(2))
        });
    }

    const recomputedTotal = Number(
        existingWeeklyPoints
            .reduce((sum, wp) => sum + (Number(wp.points) || 0), 0)
            .toFixed(2)
    );

    team.weeklyPoints = existingWeeklyPoints;
    team.totalPoints = recomputedTotal;

    return { alreadyExists, totalPoints: recomputedTotal };
}

/**
 * Calculates raw points for a team based on a snapshot and a time window.
 */
export const calculatePointsForWindow = async (team, startTime, endTime, snapshot, deps = {}) => {
    const PlayerModel = deps.Player || Player;
    const scheduleData = deps.schedule !== undefined
        ? deps.schedule
        : (deps.tournament ? await loadScheduleForSeasonDoc(deps.tournament, deps) : []);

    // Safety check: if snapshot is missing (e.g. for Week 1 transition)
    if (!snapshot) {
        console.warn(`[PointsCalc] Missing snapshot for team ${team.code}. Window: ${startTime} - ${endTime}`);
        return { total: 0, playerPoints: {} };
    }
    if (!startTime) return { total: 0, playerPoints: {} };
    
    // Find MatchIDs that started within the window
    const windowMatchIds = scheduleData
        .filter(m => {
            const start = parseFlexibleScheduleTimestamp(m);
            return start && start >= new Date(startTime) && (!endTime || start <= new Date(endTime));
        })
        .map(m => Number(m.MatchID));

    if (windowMatchIds.length === 0) return { total: 0, playerPoints: {} };

    // Load all players in the snapshot to get their perMatchPoints
    const playerIds = snapshot.players.map(p => (p._id || p).toString());
    const scopeFilter = deps.scopeFilter || {};
    const players = await PlayerModel.find({ ...scopeFilter, _id: { $in: playerIds } }).lean();

    let totalWeekPoints = 0;

    const capId = snapshot.captain ? (snapshot.captain._id || snapshot.captain).toString() : null;
    const vcId = snapshot.viceCaptain ? (snapshot.viceCaptain._id || snapshot.viceCaptain).toString() : null;

    const playerWeekPoints = {};

    for (const player of players) {
        // Defensive safeguard: incoming replacement players never contribute to weeks before replacementEffectiveWeek
        if (
            deps.weekNum != null &&
            player.replacementEffectiveWeek != null &&
            Number(deps.weekNum) < Number(player.replacementEffectiveWeek)
        ) {
            continue;
        }
        // Find all match entries for this player that are in the current week's window
        const relevantMatchEntries = (player.perMatchPoints || [])
            .filter(mp => windowMatchIds.includes(Number(mp.matchId)));

        // Calculate raw sums (before multipliers)
        const rawPoints = {
            total: relevantMatchEntries.reduce((sum, mp) => sum + (mp.total || 0), 0),
            batting: relevantMatchEntries.reduce((sum, mp) => sum + (mp.batting || 0), 0),
            bowling: relevantMatchEntries.reduce((sum, mp) => sum + (mp.bowling || 0), 0),
            fielding: relevantMatchEntries.reduce((sum, mp) => sum + (mp.fielding || 0), 0)
        };

        // Determine multiplier
        let multiplier = 1;
        const pId = player._id.toString();
        if (pId === capId) multiplier = 2;
        else if (pId === vcId) multiplier = 1.5;

        // Add to team total (with multipliers)
        totalWeekPoints += (rawPoints.total * multiplier);

        // Store per-player breakdown with multipliers applied to the total
        playerWeekPoints[pId] = {
            total: Number((rawPoints.total * multiplier).toFixed(1)),
            batting: Number(rawPoints.batting.toFixed(1)),
            bowling: Number(rawPoints.bowling.toFixed(1)),
            fielding: Number(rawPoints.fielding.toFixed(1))
        };
    }

    return {
        total: Number(totalWeekPoints.toFixed(2)),
        playerPoints: playerWeekPoints
    };
};

/**
 * Starts a new week:
 * 1. Locks current Playing 11 for all teams into their history for the current week.
 * 2. Sets weekStartTime to now in Tournament.
 */
export const startNewWeek = async (tournamentId = null, options = {}) => {
    const resolvedTournament = tournamentId
        ? null
        : await resolveLegacySeasonOneTournament();
    const ctx = await getSeasonContext(tournamentId || resolvedTournament?._id);

    const policyRes = assertTournamentWritable(ctx.tournament, TOURNAMENT_OPERATIONS.WEEK_MANAGE, {
        userRole: options.userRole,
        adminId: options.adminId,
        adminOverride: options.adminOverride,
        reason: options.reason
    });

    const tournament = ctx.tournament;
    const currentWeek = tournament.currentWeek;

    // Activate any due PENDING player replacements BEFORE freezing this week's Playing XI snapshots.
    // requireValidLineupForLock ensures a single team's pending swap NEVER freezes an invalid XI
    // and never interrupts scoring/locking for other franchises.
    if (typeof options.activatePendingReplacements !== 'function' && options.skipPendingReplacements !== true) {
        try {
            await activateDuePendingReplacements(ctx.seasonId, {
                targetWeek: currentWeek,
                requireValidLineupForLock: true,
                io: options.io || null
            });
        } catch (err) {
            console.error('[WeekManager] Non-fatal pending replacement activation error:', err.message);
        }
    } else if (typeof options.activatePendingReplacements === 'function') {
        await options.activatePendingReplacements(ctx.seasonId, currentWeek);
    }

    const teams = await ctx.models.Team.find(ctx.scopeFilter);

    for (const team of teams) {
        const snapshot = {
            week: currentWeek,
            players: team.playing11,
            captain: team.captain,
            viceCaptain: team.viceCaptain,
            isLocked: true
        };

        const historyIdx = team.playing11History.findIndex(h => h.week === currentWeek);
        if (historyIdx !== -1) {
            team.playing11History[historyIdx] = snapshot;
        } else {
            team.playing11History.push(snapshot);
        }
    }
    await Promise.all(teams.map((team) => team.save()));

    tournament.weekStartTime = new Date();
    const weekIdx = tournament.weekData.findIndex(w => w.week === currentWeek);
    if (weekIdx !== -1) {
        tournament.weekData[weekIdx].startTime = tournament.weekStartTime;
        tournament.weekData[weekIdx].isFinalized = false;
        tournament.weekData[weekIdx].playerPointsSyncStatus = 'PENDING';
        tournament.weekData[weekIdx].playerPointsSyncError = null;
    } else {
        tournament.weekData.push({
            week: currentWeek,
            startTime: tournament.weekStartTime,
            isFinalized: false,
            playerPointsSyncStatus: 'PENDING',
            playerPointsSyncError: null
        });
    }

    await tournament.save();

    if (policyRes.overrideUsed) {
        await recordTournamentAudit(Season, tournament._id, {
            adminId: options.adminId,
            operation: 'START_WEEK',
            reason: options.reason,
            affectedCollection: 'Season',
            affectedIds: [String(tournament._id)],
            after: { week: currentWeek, weekStartTime: tournament.weekStartTime }
        });
    }

    return { week: currentWeek, startTime: tournament.weekStartTime, season: ctx.season };
};

async function syncSeasonPlayerRawPointsPhase3(PlayerModel, scopeFilter) {
    const playersQuery = PlayerModel.find(scopeFilter);
    const projectedQuery = typeof playersQuery.select === 'function'
        ? playersQuery.select('_id perMatchPoints points')
        : playersQuery;
    const allPlayers = typeof projectedQuery.lean === 'function'
        ? await projectedQuery.lean()
        : await projectedQuery;

    const sumOps = [];
    const fallbackUpdates = [];
    for (const player of allPlayers) {
        const sumPoints = computeSeasonRawPoints(player.perMatchPoints || []);
        sumOps.push({
            updateOne: {
                filter: { _id: player._id },
                update: { $set: { points: sumPoints } }
            }
        });
        fallbackUpdates.push({ id: player._id, points: sumPoints });
    }

    if (sumOps.length > 0) {
        if (typeof PlayerModel.bulkWrite === 'function') {
            await PlayerModel.bulkWrite(sumOps, { ordered: false });
        } else {
            for (const op of fallbackUpdates) {
                await PlayerModel.findByIdAndUpdate(op.id, { $set: { points: op.points } });
            }
        }
    }
    return sumOps.length;
}

/**
 * Finalizes the current week:
 * 1. Guards against concurrent or duplicate finalization for the same tournament/week.
 * 2. Audits match points (with optional skipAudit fallback to already-saved perMatchPoints).
 * 3. Idempotently updates Team.weeklyPoints and recomputes Team.totalPoints.
 * 4. Checkpoints Phase 3 PENDING state BEFORE running raw player points bulkWrite.
 * 5. Marks week finalized (`isFinalized: true`, `playerPointsSyncStatus: 'COMPLETED'`),
 *    increments `currentWeek`, and clears `weekStartTime` ONLY after Phase 3 succeeds cleanly.
 *    If Phase 3 fails, keeps `isFinalized: false` & `playerPointsSyncStatus: 'FAILED'` so retries recover idempotently.
 */
export const finalizeWeek = async (tournamentId = null, options = {}) => {
    const skipAudit = Boolean(options.skipAudit);
    let ctx;
    let TournamentModel;
    let TeamModel;
    let PlayerModel;
    let auditFn;

    if (options.deps) {
        // Isolated test path with injected mocks
        TournamentModel = options.deps.Season || options.deps.Tournament || Season;
        TeamModel = options.deps.Team || Team;
        PlayerModel = options.deps.Player || Player;
        auditFn = options.deps.syncMatchPointsForAudit || syncMatchPointsForAudit;
        const query = tournamentId ? { _id: tournamentId } : {};
        const tournament = await TournamentModel.findOne(query).sort({ createdAt: -1 });
        const seasonNum = Number(tournament?.seasonNumber ?? tournament?.season ?? 1);
        const usesLegacy = Boolean(tournament?.isDefaultLegacy || tournament?.usesLegacyCollections || (!tournament?.tournamentId && seasonNum === 1));
        ctx = {
            tournament,
            tournamentId: tournament?._id,
            season: seasonNum,
            isSeasonOne: usesLegacy,
            scopeFilter: usesLegacy ? {} : { seasonId: tournament?._id }
        };
    } else {
        const targetId = tournamentId || (await resolveLegacySeasonOneTournament())._id;
        ctx = await getSeasonContext(targetId);
        TournamentModel = Season;
        TeamModel = ctx.models.Team;
        PlayerModel = ctx.models.Player;
        auditFn = (matchId) => syncMatchPointsForAudit(matchId, ctx);
    }

    const tournament = ctx.tournament;
    if (!tournament) {
        throw new Error('Active week not found or not started.');
    }

    const policyRes = options.deps
        ? { allowed: true, overrideUsed: false }
        : assertTournamentWritable(tournament, TOURNAMENT_OPERATIONS.WEEK_MANAGE, {
            userRole: options.userRole,
            adminId: options.adminId,
            adminOverride: options.adminOverride,
            reason: options.reason
        });

    // Determine target week (supports recovering incomplete sync where currentWeek wasn't advanced,
    // or a finalized entry still marked FAILED/PENDING).
    const rawIncompleteFinalized = (tournament.weekData || []).find(
        (w) => w.isFinalized && (w.playerPointsSyncStatus === 'FAILED' || w.playerPointsSyncStatus === 'PENDING')
    );

    const isRecoveringAlreadyFlaggedWeek = Boolean(rawIncompleteFinalized && !tournament.weekStartTime);
    if (!tournament.weekStartTime && !isRecoveringAlreadyFlaggedWeek) {
        throw new Error('Active week not found or not started.');
    }

    const currentWeek = isRecoveringAlreadyFlaggedWeek ? rawIncompleteFinalized.week : tournament.currentWeek;
    const lockKey = `${String(tournament._id)}:${currentWeek}`;

    const existingWeekEntry = (tournament.weekData || []).find(w => w.week === currentWeek);
    const syncStatus = existingWeekEntry?.playerPointsSyncStatus;
    const isSyncIncomplete = syncStatus === 'FAILED' || syncStatus === 'PENDING';
    if (existingWeekEntry?.isFinalized && !isSyncIncomplete) {
        throw new Error(`Week ${currentWeek} is already finalized.`);
    }

    // Concurrency guard: prevent simultaneous finalization attempts
    if (activeFinalizations.has(lockKey)) {
        throw new Error(`Week ${currentWeek} finalization is already in progress.`);
    }

    activeFinalizations.add(lockKey);

    try {
        // Reuse persisted endTime on retry of an interrupted Phase 3 so the match window stays deterministic
        const endTime = existingWeekEntry?.endTime
            ? new Date(existingWeekEntry.endTime)
            : (options.now ? new Date(options.now) : new Date());
        const teams = await TeamModel.find(ctx.scopeFilter);

        let actualStartTime = tournament.weekStartTime || existingWeekEntry?.startTime;
        const prevWeek = (tournament.weekData || []).find(w => w.week === currentWeek - 1);
        if (prevWeek && prevWeek.endTime) {
            actualStartTime = prevWeek.endTime;
        }

        // --- PHASE 1: Audit & Repair ---
        console.log(`[Finalize] 🚀 Starting Audit for Week ${currentWeek} (skipAudit=${skipAudit})...`);
        const schedule = await loadScheduleForSeasonDoc(tournament, options.deps || {});
        const windowMatchIds = schedule
            .filter(m => {
                const start = parseFlexibleScheduleTimestamp(m);
                return start && start >= new Date(actualStartTime) && start <= endTime;
            })
            .map(m => Number(m.MatchID));

        let usedSavedDataFallback = false;
        const auditErrors = [];

        if (windowMatchIds.length > 0) {
            console.log(`[Finalize] Found ${windowMatchIds.length} matches to audit: ${windowMatchIds.join(', ')}`);
            for (const matchId of windowMatchIds) {
                try {
                    await auditFn(matchId);
                } catch (err) {
                    if (!skipAudit) {
                        throw err;
                    }
                    usedSavedDataFallback = true;
                    auditErrors.push({ matchId, error: err.message });
                    console.warn(
                        `[Finalize] ⚠️ Audit failed for match ${matchId} (${err.message}). Continuing with already-saved perMatchPoints because skipAudit=true.`
                    );
                }
            }
        } else {
            console.log('[Finalize] No matches found in this week window. Skipping audit.');
        }

        // --- PHASE 2: Idempotent Team Scoring ---
        for (const team of teams) {
            const snapshot = (team.playing11History || []).find(h => h.week === currentWeek);
            if (!snapshot) {
                console.warn(`No snapshot found for Team ${team.code} in Week ${currentWeek}. Checking if already in weeklyPoints.`);
                const { alreadyExists } = applyWeeklyScoreToTeam(team, currentWeek, 0);
                if (alreadyExists) {
                    console.log(`Team ${team.code} Week ${currentWeek} already finalized. Preserved existing score.`);
                } else {
                    console.error(`FATAL: Missing snapshot for Team ${team.code} in mandatory Week ${currentWeek}. Points will be 0.`);
                }
                await team.save();
                continue;
            }

            const result = await calculatePointsForWindow(team, actualStartTime, endTime, snapshot, {
                Player: PlayerModel,
                scopeFilter: ctx.scopeFilter,
                schedule,
                weekNum: currentWeek
            });
            const weekPoints = result.total;

            const { alreadyExists } = applyWeeklyScoreToTeam(team, currentWeek, weekPoints);
            if (alreadyExists) {
                console.log(`[Finalize] Team ${team.code} already has Week ${currentWeek} in weeklyPoints — preserved without double-counting.`);
            }
            await team.save();
        }

        // Checkpoint pre-Phase-3 metadata WITHOUT marking isFinalized=true or incrementing currentWeek yet
        let weekIdx = (tournament.weekData || []).findIndex(w => w.week === currentWeek);
        if (weekIdx !== -1) {
            tournament.weekData[weekIdx].endTime = endTime;
            if (!isRecoveringAlreadyFlaggedWeek) {
                tournament.weekData[weekIdx].isFinalized = false;
            }
            tournament.weekData[weekIdx].playerPointsSyncStatus = 'PENDING';
            tournament.weekData[weekIdx].playerPointsSyncError = null;
        } else {
            tournament.weekData.push({
                week: currentWeek,
                startTime: tournament.weekStartTime || actualStartTime,
                endTime,
                isFinalized: false,
                playerPointsSyncStatus: 'PENDING',
                playerPointsSyncError: null
            });
            weekIdx = tournament.weekData.length - 1;
        }
        await tournament.save();

        // --- PHASE 3: Universal Summation (must succeed BEFORE marking week finalized!) ---
        console.log('[Finalize] 🔄 Running final universal summation...');
        try {
            await syncSeasonPlayerRawPointsPhase3(PlayerModel, ctx.scopeFilter);
        } catch (phase3Err) {
            tournament.weekData[weekIdx].playerPointsSyncStatus = 'FAILED';
            tournament.weekData[weekIdx].playerPointsSyncError = phase3Err?.message || 'Player raw points bulkWrite failed.';
            try {
                await tournament.save();
            } catch {
                // Best-effort failure persistence
            }
            console.error(`[Finalize] ❌ Phase 3 player points summation failed for Week ${currentWeek}:`, phase3Err.message);
            throw phase3Err;
        }
        console.log('[Finalize] ✅ Universal Summation Complete.');

        // Final commit only after Phase 3 succeeded cleanly
        const wasAlreadyFinalized = Boolean(tournament.weekData[weekIdx].isFinalized);
        tournament.weekData[weekIdx].isFinalized = true;
        tournament.weekData[weekIdx].playerPointsSyncStatus = 'COMPLETED';
        tournament.weekData[weekIdx].playerPointsSyncError = null;
        tournament.weekData[weekIdx].playerPointsSyncedAt = new Date();

        if (!wasAlreadyFinalized && !isRecoveringAlreadyFlaggedWeek) {
            tournament.currentWeek += 1;
            tournament.weekStartTime = null;
        }
        await tournament.save();

        if (policyRes.overrideUsed) {
            await recordTournamentAudit(TournamentModel, tournament._id, {
                adminId: options.adminId,
                operation: 'FINALIZE_WEEK',
                reason: options.reason,
                affectedCollection: ctx.isSeasonOne ? 'Team' : 'SeasonTeam',
                affectedIds: teams.map(t => String(t._id)),
                after: { finalizedWeek: currentWeek, endTime, playerPointsSyncStatus: 'COMPLETED' }
            });
        }

        return {
            finalizedWeek: currentWeek,
            endTime,
            recovered: Boolean(existingWeekEntry?.playerPointsSyncStatus === 'FAILED' || isRecoveringAlreadyFlaggedWeek),
            playerPointsSyncStatus: 'COMPLETED',
            auditStatus: usedSavedDataFallback ? 'FALLBACK_SAVED_DATA' : 'FRESH_AUDIT',
            auditErrors
        };
    } finally {
        activeFinalizations.delete(lockKey);
    }
};

/**
 * Recovers incomplete Phase 3 player raw-points updates after process crash or failed bulkWrite.
 * Invoked at startup without relying on future live match polling.
 */
export async function recoverIncompleteWeekFinalizations(deps = {}) {
    const SeasonModel = deps.Season || Season;
    const candidates = await SeasonModel.find({
        status: { $nin: ['CLOSED', 'ARCHIVED'] },
        seasonPhase: { $ne: 'SEASON_ENDED' },
        weekData: {
            $elemMatch: {
                playerPointsSyncStatus: { $in: ['FAILED', 'PENDING'] },
                endTime: { $ne: null }
            }
        }
    });

    const results = [];
    for (const seasonDoc of candidates || []) {
        const entry = (seasonDoc.weekData || []).find(
            (w) => w.endTime != null && (w.playerPointsSyncStatus === 'FAILED' || w.playerPointsSyncStatus === 'PENDING')
        );
        if (!entry) continue;

        try {
            const res = await finalizeWeek(seasonDoc._id, {
                skipAudit: true,
                ...(deps.finalizeDeps ? { deps: deps.finalizeDeps } : {})
            });
            results.push({ seasonId: String(seasonDoc._id), week: entry.week, status: 'RECOVERED', ...res });
        } catch (err) {
            results.push({ seasonId: String(seasonDoc._id), week: entry.week, status: 'FAILED', error: err.message });
        }
    }
    return results;
}
