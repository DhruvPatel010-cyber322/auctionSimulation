import { calculatePointsForWindow } from '../utils/weekManager.js';
import {
    resolveControllerContext,
    SeasonContextError,
    hydrateSeasonPlayer,
    SEASON_PLAYER_POPULATE
} from '../utils/seasonContext.js';
import PlayerReplacement from '../models/PlayerReplacement.js';
import { TOURNAMENT_OPERATIONS, TournamentPolicyError } from '../utils/tournamentPolicy.js';
import { getFixturesForSeason } from '../services/scheduleService.js';
import { parseFlexibleScheduleTimestamp } from '../services/scheduleImportHelper.js';
import { resolveTeamLogo } from '../data/teams.js';
import { respondWithDomainError } from '../utils/errorResponse.js';

/**
 * Builds a full per-player breakdown for every player in the squad.
 * Shows: season total, total contributed to team (with C/VC bonus),
 * points not counted (benched weeks), live points, and week-by-week history.
 *
 * Gracefully handles Week 1 where no playing11History snapshot exists.
 *
 * @param {Object} team - Mongoose Team document (with playing11History)
 * @param {Object} tournament - Mongoose Tournament document (with weekData)
 * @param {Array}  squadPlayers - Fully populated Player documents (with perMatchPoints)
 * @param {Object} livePlayerPoints - Map of { playerId: { total, batting, bowling, fielding } } from calculatePointsForWindow
 * @returns {Object} breakdown map: { playerId: { seasonTotal, contributed, benched, livePoints, weekBreakdown } }
 */
async function buildPlayerBreakdown(team, tournament, squadPlayers, livePlayerPoints = {}, preloadedSchedule = null) {
    try {
        let schedule = Array.isArray(preloadedSchedule) ? preloadedSchedule : null;
        if (!schedule) {
            const res = await getFixturesForSeason(tournament);
            schedule = res.fixtures || [];
        }
        const breakdown = {};

        // --- Initialise breakdown for each player ---
        for (const player of squadPlayers) {
            const pid = player._id.toString();
            // perMatchPoints must be available (i.e. playersBought is populated)
            if (player.perMatchPoints === undefined) continue;

            const pmp = player.perMatchPoints || [];
            breakdown[pid] = {
                seasonTotal: Number(pmp.reduce((s, m) => s + (m.total || 0), 0).toFixed(1)),
                contributed: 0,
                benched: 0,
                preJoinPoints: 0,
                isReplacement: player.acquiredVia === 'REPLACEMENT' || player.replacementEffectiveWeek != null,
                isReplaced: player.status === 'REPLACED',
                replacementEffectiveWeek: player.replacementEffectiveWeek ?? null,
                name: player.name || null,
                livePoints: Number((livePlayerPoints[pid]?.total || 0).toFixed(1)),
                weekBreakdown: []
            };
        }

        if (Object.keys(breakdown).length === 0) return {};

        // --- Process each finalized week from playing11History ---
        const historySorted = [...(team.playing11History || [])].sort((a, b) => a.week - b.week);

        for (const weekHistory of historySorted) {
            const weekNum = weekHistory.week;
            const weekData = tournament?.weekData?.find(w => w.week === weekNum);

            // Week 1 (or any week) without timing data — history not available
            if (!weekData?.startTime || !weekData?.endTime) {
                for (const pid of Object.keys(breakdown)) {
                    // Only add placeholder if we don't already have this week
                    const alreadyAdded = breakdown[pid].weekBreakdown.some(w => w.week === weekNum);
                    if (!alreadyAdded) {
                        breakdown[pid].weekBreakdown.push({
                            week: weekNum,
                            rawPoints: null,
                            withBonus: null,
                            inXI: null,
                            role: 'History unavailable'
                        });
                    }
                }
                continue;
            }

            const startTime = new Date(weekData.startTime);
            const endTime = new Date(weekData.endTime);

            // Find all match IDs in this week's window
            const weekMatchIds = schedule
                .filter(m => {
                    const start = parseFlexibleScheduleTimestamp(m);
                    return start && start >= startTime && start <= endTime;
                })
                .map(m => Number(m.MatchID));

            const capId = weekHistory.captain?.toString();
            const vcId = weekHistory.viceCaptain?.toString();
            const playingIds = new Set((weekHistory.players || []).map(p => p.toString()));

            for (const player of squadPlayers) {
                const pid = player._id.toString();
                if (!breakdown[pid]) continue;

                const pmp = player.perMatchPoints || [];

                // Sum raw (no-multiplier) points for this week's matches
                const weekRaw = Number(
                    pmp
                        .filter(m => weekMatchIds.includes(Number(m.matchId)))
                        .reduce((s, m) => s + (m.total || 0), 0)
                        .toFixed(1)
                );

                const effectiveJoinWeek = player.replacementEffectiveWeek != null
                    ? Number(player.replacementEffectiveWeek)
                    : null;

                // Incoming replacement players must exclude all pre-join weeks from franchise scoring
                if (effectiveJoinWeek !== null && weekNum < effectiveJoinWeek) {
                    breakdown[pid].weekBreakdown.push({
                        week: weekNum,
                        rawPoints: weekRaw,
                        withBonus: 0,
                        inXI: false,
                        role: 'Pre-join'
                    });
                    breakdown[pid].preJoinPoints += weekRaw;
                    continue;
                }

                const inXI = playingIds.has(pid);
                let role = 'Benched';
                let multiplier = 1;

                if (inXI) {
                    if (pid === capId)      { role = 'Captain';      multiplier = 2;   }
                    else if (pid === vcId)  { role = 'Vice Captain'; multiplier = 1.5; }
                    else                    { role = 'Player';        multiplier = 1;   }
                }

                const withBonus = inXI ? Number((weekRaw * multiplier).toFixed(1)) : 0;

                breakdown[pid].weekBreakdown.push({
                    week: weekNum,
                    rawPoints: weekRaw,
                    withBonus,
                    inXI,
                    role
                });

                if (inXI) {
                    breakdown[pid].contributed += withBonus;
                } else {
                    breakdown[pid].benched += weekRaw;
                }
            }
        }

        // --- Round final totals ---
        for (const pid of Object.keys(breakdown)) {
            breakdown[pid].contributed = Number(breakdown[pid].contributed.toFixed(1));
            breakdown[pid].benched = Number(breakdown[pid].benched.toFixed(1));
            breakdown[pid].preJoinPoints = Number(breakdown[pid].preJoinPoints.toFixed(1));
        }

        return breakdown;
    } catch (err) {
        console.error('[PlayerBreakdown] Failed to build player breakdown:', err.message);
        return {};
    }
}


// --- REUSABLE SCORING LOGIC ---
export const getTeamScoringSummary = async (team, tournament, ctx = null) => {
    // 1. Finalized total from past weeks (already includes Week 1 from migration)
    let totalFinalized = team.totalPoints || 0;
    let currentWeekLivePoints = 0;
    let playerWeekPoints = {};

    // 2. Identify Current Week context
    const currentWeekNum = tournament?.currentWeek || 1;
    const weekStartTime = tournament?.weekStartTime;

    let seasonFixtures = null;
    if (weekStartTime || (team.playersBought?.[0] && typeof team.playersBought[0] === 'object' && team.playersBought[0].perMatchPoints !== undefined)) {
        try {
            const schedRes = await getFixturesForSeason(tournament);
            seasonFixtures = schedRes.fixtures || [];
        } catch {
            seasonFixtures = [];
        }
    }

    // 3. Add live points only for Week 2+ (or if Week 1 snapshot somehow existed)
    if (weekStartTime) {
        const snapshot = (team.playing11History || []).find(h => h.week === currentWeekNum);
        
        let actualStartTime = weekStartTime;
        const prevWeek = tournament?.weekData?.find(w => w.week === currentWeekNum - 1);
        if (prevWeek && prevWeek.endTime) {
            actualStartTime = prevWeek.endTime;
        }

        if (snapshot) {
            const result = await calculatePointsForWindow(
                team, 
                actualStartTime, 
                new Date(), // Current live window
                snapshot,
                {
                    ...(ctx ? { Player: ctx.models.Player, scopeFilter: ctx.scopeFilter } : {}),
                    schedule: seasonFixtures || [],
                    weekNum: currentWeekNum
                }
            );
            currentWeekLivePoints = result.total;
            playerWeekPoints = result.playerPoints;
        }
    }

    // 4. Points breakdown for frontend
    const pastWeeksMap = {};
    (team.weeklyPoints || []).forEach(wp => {
        pastWeeksMap[`week${wp.week}`] = wp.points;
    });

    // 5. Per-player full historical breakdown (includes active squad + replaced historical outgoing players)
    //    Only compute if playersBought is populated (has full Player objects with perMatchPoints)
    let replacementHistory = [];
    if (ctx?.seasonId && PlayerReplacement && typeof PlayerReplacement.find === 'function') {
        try {
            replacementHistory = await PlayerReplacement.find({
                seasonId: ctx.seasonId,
                teamCode: String(team.code || '').toUpperCase()
            })
                .sort({ createdAt: -1 })
                .lean();
        } catch {
            replacementHistory = [];
        }
    }

    let playerBreakdown = {};
    const firstPlayer = team.playersBought?.[0];
    const isPopulated = firstPlayer && typeof firstPlayer === 'object' && firstPlayer.perMatchPoints !== undefined;
    if (isPopulated) {
        const playersForBreakdown = [...(team.playersBought || [])];
        const existingIds = new Set(playersForBreakdown.map((p) => String(p._id)));

        // Include outgoing replaced players so their historical contributions stay visible after leaving squad
        const outgoingHistoricalIds = replacementHistory
            .filter((r) => r.status === 'APPLIED' && r.outgoingPlayerId && !existingIds.has(String(r.outgoingPlayerId)))
            .map((r) => r.outgoingPlayerId);

        if (outgoingHistoricalIds.length > 0 && ctx?.models?.Player && typeof ctx.models.Player.find === 'function') {
            try {
                let histQuery = ctx.models.Player.find({
                    ...ctx.scopeFilter,
                    _id: { $in: outgoingHistoricalIds }
                });
                if (!ctx.isSeasonOne && typeof histQuery.populate === 'function') {
                    histQuery = histQuery.populate(SEASON_PLAYER_POPULATE);
                }
                const histDocs = await histQuery.lean();
                for (const hDoc of histDocs) {
                    const hydratedHist = ctx.isSeasonOne ? hDoc : hydrateSeasonPlayer(hDoc);
                    playersForBreakdown.push(hydratedHist);
                    existingIds.add(String(hydratedHist._id));
                }
            } catch {
                // Non-fatal: active breakdown still renders
            }
        }

        playerBreakdown = await buildPlayerBreakdown(team, tournament, playersForBreakdown, playerWeekPoints, seasonFixtures);
    }

    return {
        id: team.code,
        name: team.name,
        logo: resolveTeamLogo(team.code, team.logo),
        totalPoints: Number((totalFinalized + currentWeekLivePoints).toFixed(2)),
        finalizedTotal: totalFinalized,
        livePoints: currentWeekLivePoints,
        playerWeekPoints, // Map of { playerId: { total, batting, bowling, fielding } }
        weeklyBreakdown: pastWeeksMap, // e.g. { week1: 846.5 }
        playing11Count: team.playing11.length,
        playerBreakdown,  // Full per-player historical breakdown (includes replaced players)
        replacementHistory
    };
};

export const getPointsTable = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, {
            requireTournament: true,
            operation: TOURNAMENT_OPERATIONS.READ
        });
        const { Team: TeamModel } = ctx.models;
        const teams = await TeamModel.find(ctx.scopeFilter).populate('playing11');

        const pointsTable = await Promise.all(teams.map(async team => {
            return await getTeamScoringSummary(team, ctx.tournament, ctx);
        }));

        // Sort by Grand Total (Descending)
        pointsTable.sort((a, b) => b.totalPoints - a.totalPoints);

        res.json({
            success: true,
            season: ctx.season,
            currentWeek: ctx.tournament?.currentWeek || 1,
            isWeekActive: !!ctx.tournament?.weekStartTime,
            pointsTable
        });

    } catch (error) {
        return respondWithDomainError(res, error, 'Failed to fetch points table.', {
            logLabel: '[GetPointsTable Error]',
            domainErrorClasses: [SeasonContextError, TournamentPolicyError]
        });
    }
};
