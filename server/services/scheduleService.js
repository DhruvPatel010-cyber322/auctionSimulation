import IplSchedule from '../models/IplSchedule.js';
import GlobalPlayer from '../models/GlobalPlayer.js';
import Player from '../models/Player.js';
import TournamentUser from '../models/TournamentUser.js';
import { getSeasonContext, hydrateSeasonPlayer, SEASON_PLAYER_POPULATE, SeasonContextError } from '../utils/seasonContext.js';

const TEAM_SHORT_CODE_MAP = {
    'Royal Challengers Bengaluru': 'RCB',
    'Chennai Super Kings': 'CSK',
    'Mumbai Indians': 'MI',
    'Kolkata Knight Riders': 'KKR',
    'Sunrisers Hyderabad': 'SRH',
    'Delhi Capitals': 'DC',
    'Rajasthan Royals': 'RR',
    'Punjab Kings': 'PBKS',
    'Lucknow Super Giants': 'LSG',
    'Gujarat Titans': 'GT'
};

export function getTeamShortCode(name) {
    return TEAM_SHORT_CODE_MAP[name] || name;
}

export function formatScheduleFixtures(schedules = []) {
    return (Array.isArray(schedules) ? schedules : []).map((s) => {
        const formattedDate = s.MATCH_COMMENCE_START_DATE
            ? String(s.MATCH_COMMENCE_START_DATE).substring(0, 10)
            : s.MatchDate;

        return {
            MatchID: s.MatchID,
            MatchDate: formattedDate,
            MatchTime: s.MatchTime,
            MatchName: s.MatchName,
            Team1Code: getTeamShortCode(s.HomeTeamName),
            Team2Code: getTeamShortCode(s.AwayTeamName),
            Team1Logo: s.HomeTeamLogo,
            Team2Logo: s.AwayTeamLogo,
            Ground: s.GroundName,
            City: s.city,
            MatchStatus: s.MatchStatus
        };
    });
}

/**
 * Public real-world cricket fixtures shared across IPL editions.
 */
export async function getPublicRealWorldSchedule(deps = {}) {
    const IplScheduleModel = deps.IplSchedule || IplSchedule;
    const rows = await IplScheduleModel.find({}).sort({ MatchID: 1 });
    return formatScheduleFixtures(rows);
}

/**
 * Authorizes & resolves season-specific schedule context alongside shared real-world fixtures
 * when the parent tournament's leagueType matches the shared IPL schedule catalog.
 */
export async function getSeasonScopedSchedule(seasonId, actorUser = null, deps = {}) {
    const IplScheduleModel = deps.IplSchedule || IplSchedule;
    const TournamentUserModel = deps.TournamentUser || TournamentUser;

    const ctx = await getSeasonContext(seasonId, deps);
    const role = String(actorUser?.role || '').toLowerCase();

    if (role !== 'admin') {
        const tokenSeason = actorUser?.seasonId || actorUser?.tournamentId || null;
        if (tokenSeason && String(tokenSeason) !== String(ctx.seasonId)) {
            throw new SeasonContextError('Access denied: You cannot inspect schedule context for another season.', 403);
        }
        if (actorUser?.userId && role !== 'spectator') {
            let membership = await TournamentUserModel.findOne({ seasonId: ctx.seasonId, user: actorUser.userId });
            if (!membership) {
                membership = await TournamentUserModel.findOne({
                    tournament: ctx.seasonId,
                    user: actorUser.userId,
                    $or: [{ seasonId: { $exists: false } }, { seasonId: null }]
                });
            }
            if (!membership && !tokenSeason) {
                throw new SeasonContextError('Access denied: Not a member of this season.', 403);
            }
        }
    }

    const seasonDoc = ctx.seasonDoc || ctx.tournament;
    const parentDoc = ctx.parentTournament;
    const leagueType = String(parentDoc?.config?.leagueType || 'IPL').trim().toUpperCase();
    const isIplLeague = leagueType === 'IPL';

    let fixtures = [];
    let fixtureSource = 'NONE_CONFIGURED_FOR_LEAGUE';
    if (isIplLeague) {
        const rawFixtures = await IplScheduleModel.find({}).sort({ MatchID: 1 });
        fixtures = formatScheduleFixtures(rawFixtures);
        fixtureSource = 'SHARED_IPL_SCHEDULE';
    }

    const seasonStatus = seasonDoc?.status || 'ACTIVE';
    const seasonPhase = seasonDoc?.seasonPhase || 'NOT_STARTED';
    const isReadOnly =
        seasonStatus === 'CLOSED' ||
        seasonStatus === 'ARCHIVED' ||
        seasonPhase === 'SEASON_ENDED';

    return {
        success: true,
        tournamentId: ctx.parentTournamentId ? String(ctx.parentTournamentId) : null,
        tournamentName: parentDoc?.name || null,
        leagueType,
        seasonId: String(ctx.seasonId),
        seasonNumber: ctx.seasonNumber,
        seasonName: seasonDoc?.seasonName || `Season ${ctx.seasonNumber}`,
        seasonYear: seasonDoc?.seasonYear ?? null,
        status: seasonStatus,
        seasonPhase,
        isReadOnly,
        isDefaultLegacy: Boolean(seasonDoc?.isDefaultLegacy || ctx.isSeasonOne),
        schedules: seasonDoc?.schedules || {},
        fixtureSource,
        fixtures
    };
}

function toPublicRealSquadPlayer(doc) {
    return {
        _id: doc._id,
        globalPlayerId: doc.globalPlayerId || null,
        name: doc.name,
        country: doc.country,
        role: doc.role,
        image: doc.image ?? null,
        isOverseas: Boolean(doc.isOverseas),
        basePrice: doc.basePrice ?? null,
        orgIPLTeam26: doc.orgIPLTeam26
    };
}

/**
 * Returns real-world cricket squads grouped by `orgIPLTeam26` (distinct from fantasy ownership `soldToTeam`).
 * Prefers GlobalPlayer permanent identities (or active season's GlobalPlayer/SeasonPlayer pool if seasonId passed),
 * falling back cleanly to legacy Player catalog when GlobalPlayer has not yet been seeded.
 */
export async function getRealWorldSquadsGrouped({ seasonId = null, deps = {} } = {}) {
    const GlobalPlayerModel = deps.GlobalPlayer || GlobalPlayer;
    const PlayerModel = deps.Player || Player;

    let candidates = [];

    if (seasonId) {
        const ctx = await getSeasonContext(seasonId, deps);
        if (ctx.isSeasonOne) {
            const legDocs = await ctx.models.Player.find({ orgIPLTeam26: { $ne: null } }).sort({ basePrice: -1 });
            candidates = (Array.isArray(legDocs) ? legDocs : []).map(toPublicRealSquadPlayer);
        } else {
            const seasonDocs = await ctx.models.Player
                .find({ ...ctx.scopeFilter })
                .populate(SEASON_PLAYER_POPULATE);
            candidates = (Array.isArray(seasonDocs) ? seasonDocs : [])
                .map((sp) => hydrateSeasonPlayer(sp))
                .filter((p) => p && p.orgIPLTeam26)
                .sort((a, b) => Number(b.basePrice || 0) - Number(a.basePrice || 0))
                .map(toPublicRealSquadPlayer);
        }
    } else {
        const globalDocs = await GlobalPlayerModel.find({
            status: 'ACTIVE',
            orgIPLTeam26: { $ne: null }
        }).sort({ basePrice: -1 });

        if (Array.isArray(globalDocs) && globalDocs.length > 0) {
            candidates = globalDocs.map(toPublicRealSquadPlayer);
        } else {
            const legacyDocs = await PlayerModel.find({ orgIPLTeam26: { $ne: null } }).sort({ basePrice: -1 });
            candidates = (Array.isArray(legacyDocs) ? legacyDocs : []).map(toPublicRealSquadPlayer);
        }
    }

    return candidates.reduce((acc, player) => {
        const team = player.orgIPLTeam26;
        if (!team) return acc;
        if (!acc[team]) acc[team] = [];
        acc[team].push(player);
        return acc;
    }, {});
}
