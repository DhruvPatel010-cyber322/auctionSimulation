import IplSchedule, { deriveIplYearFromScheduleDoc } from '../models/IplSchedule.js';
import GlobalPlayer from '../models/GlobalPlayer.js';
import Player from '../models/Player.js';
import Season from '../models/Season.js';
import TournamentUser from '../models/TournamentUser.js';
import { getSeasonContext, hydrateSeasonPlayer, SEASON_PLAYER_POPULATE, SeasonContextError } from '../utils/seasonContext.js';
import {
    parseIplYearValue,
    parseFlexibleScheduleTimestamp,
    formatDateISTDisplay,
    importIplScheduleSafe
} from './scheduleImportHelper.js';

const TEAM_SHORT_CODE_MAP = {
    'Royal Challengers Bengaluru': 'RCB',
    'Royal Challengers Bangalore': 'RCB',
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

export function resolveSeasonScheduleYear(seasonDoc, fallbackDoc = null) {
    const explicit = parseIplYearValue(seasonDoc?.seasonYear);
    if (explicit !== null) return explicit;

    const tourStart = seasonDoc?.schedules?.tournamentStartAt || seasonDoc?.schedules?.tournamentEndAt;
    if (tourStart) {
        const d = new Date(tourStart);
        if (!Number.isNaN(d.getTime())) {
            const yr = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', year: 'numeric' }).format(d));
            if (parseIplYearValue(yr) !== null) return yr;
        }
    }

    const fbYear = parseIplYearValue(fallbackDoc?.seasonYear);
    if (fbYear !== null) return fbYear;

    if (seasonDoc?.createdAt) {
        const d = new Date(seasonDoc.createdAt);
        if (!Number.isNaN(d.getTime())) {
            const yr = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', year: 'numeric' }).format(d));
            if (parseIplYearValue(yr) !== null) return yr;
        }
    }

    return null;
}

export function buildYearScopedMongoFilter(year) {
    const parsedYear = parseIplYearValue(year);
    if (parsedYear === null) return {};
    const prefixRegex = new RegExp(`^${parsedYear}-`);
    const displayRegex = new RegExp(`\\b${parsedYear}\\b`);
    return {
        $or: [
            { iplYear: parsedYear },
            {
                $and: [
                    { $or: [{ iplYear: null }, { iplYear: { $exists: false } }] },
                    {
                        $or: [
                            { MATCH_COMMENCE_START_DATE: prefixRegex },
                            { MatchDate: displayRegex }
                        ]
                    }
                ]
            }
        ]
    };
}

export function formatScheduleFixtures(schedules = []) {
    return (Array.isArray(schedules) ? schedules : []).map((s) => {
        const ts = parseFlexibleScheduleTimestamp(s);
        const formattedDate = ts ? formatDateISTDisplay(ts) : s.MatchDate;
        const derivedYear = s.iplYear ?? deriveIplYearFromScheduleDoc(s);

        return {
            iplYear: derivedYear,
            MatchID: s.MatchID,
            MatchDate: formattedDate,
            MatchTime: s.MatchTime,
            MATCH_COMMENCE_START_DATE: s.MATCH_COMMENCE_START_DATE || null,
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

async function queryScheduleSorted(IplScheduleModel, query = {}) {
    const q = IplScheduleModel.find(query);
    if (typeof q?.sort === 'function') {
        const sorted = q.sort({ MATCH_COMMENCE_START_DATE: 1, MatchID: 1 });
        return typeof sorted?.lean === 'function' ? await sorted.lean() : await sorted;
    }
    return await q;
}

/**
 * Returns sorted distinct IPL schedule years currently stored in IplSchedule.
 */
export async function getAvailableScheduleYears(deps = {}) {
    const IplScheduleModel = deps.IplSchedule || IplSchedule;
    const rows = await queryScheduleSorted(IplScheduleModel, {});
    const years = new Set();
    for (const row of rows || []) {
        const y = row.iplYear ?? deriveIplYearFromScheduleDoc(row);
        if (y !== null) years.add(y);
    }
    return Array.from(years).sort((a, b) => a - b);
}

/**
 * Loads raw & formatted fixtures strictly for a single IPL calendar year from MongoDB IplSchedule.
 */
export async function getFixturesForIplYear(year, deps = {}) {
    const IplScheduleModel = deps.IplSchedule || IplSchedule;
    const parsedYear = parseIplYearValue(year);
    if (parsedYear === null) {
        return { iplYear: null, rawFixtures: [], fixtures: [] };
    }
    const rawRows = await queryScheduleSorted(IplScheduleModel, buildYearScopedMongoFilter(parsedYear));
    // Double-filter in JS so unit stubs or unindexed records never leak cross-year entries
    const yearRows = (rawRows || []).filter((r) => (r.iplYear ?? deriveIplYearFromScheduleDoc(r)) === parsedYear);
    return {
        iplYear: parsedYear,
        rawFixtures: yearRows,
        fixtures: formatScheduleFixtures(yearRows)
    };
}

/**
 * Resolves a Season document (or seasonId) -> its associated IPL schedule year -> matching IplSchedule fixtures.
 */
export async function getFixturesForSeason(seasonOrId, deps = {}) {
    let seasonDoc = null;
    if (seasonOrId && typeof seasonOrId === 'object' && seasonOrId._id) {
        seasonDoc = seasonOrId;
    } else if (seasonOrId) {
        const ctx = await getSeasonContext(seasonOrId, deps);
        seasonDoc = ctx.seasonDoc || ctx.tournament;
    }

    const targetYear = resolveSeasonScheduleYear(seasonDoc);
    if (targetYear === null) {
        return { iplYear: null, rawFixtures: [], fixtures: [] };
    }
    return getFixturesForIplYear(targetYear, deps);
}

/**
 * Public real-world cricket fixtures, optionally scoped by `year` or `seasonId`.
 * When multiple IPL years exist and no year/season is specified, defaults to the latest available IPL year
 * rather than mixing fixtures from unrelated years.
 */
export async function getPublicRealWorldSchedule(options = {}, legacyDeps = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    const deps = opts.IplSchedule ? opts : { ...opts, ...(legacyDeps || {}) };
    const IplScheduleModel = deps.IplSchedule || IplSchedule;

    if (opts.seasonId) {
        const res = await getFixturesForSeason(opts.seasonId, deps);
        return res.fixtures;
    }

    const explicitYear = parseIplYearValue(opts.year);
    if (explicitYear !== null) {
        const res = await getFixturesForIplYear(explicitYear, deps);
        return res.fixtures;
    }

    const years = await getAvailableScheduleYears({ IplSchedule: IplScheduleModel });
    if (years.length === 1) {
        const res = await getFixturesForIplYear(years[0], deps);
        return res.fixtures;
    }
    if (years.length > 1) {
        const currentYear = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', year: 'numeric' }).format(new Date()));
        const defaultYear = years.includes(currentYear) ? currentYear : years[years.length - 1];
        const res = await getFixturesForIplYear(defaultYear, deps);
        return res.fixtures;
    }

    const rows = await queryScheduleSorted(IplScheduleModel, {});
    return formatScheduleFixtures(rows);
}

/**
 * Authorizes & resolves season-specific schedule context alongside IPL fixtures for that season's `seasonYear`.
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

    const resolvedYear = resolveSeasonScheduleYear(seasonDoc);
    const availableScheduleYears = await getAvailableScheduleYears({ IplSchedule: IplScheduleModel });

    let fixtures = [];
    let fixtureSource = 'NONE_CONFIGURED_FOR_LEAGUE';
    if (isIplLeague) {
        if (resolvedYear !== null) {
            const yearResult = await getFixturesForIplYear(resolvedYear, { IplSchedule: IplScheduleModel });
            fixtures = yearResult.fixtures;
            fixtureSource = fixtures.length > 0 ? 'SHARED_IPL_SCHEDULE' : 'SCHEDULE_UNAVAILABLE_FOR_YEAR';
        } else {
            fixtureSource = 'SEASON_YEAR_MISSING';
        }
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
        seasonYear: resolvedYear,
        iplYear: resolvedYear,
        availableScheduleYears,
        status: seasonStatus,
        seasonPhase,
        isReadOnly,
        isDefaultLegacy: Boolean(seasonDoc?.isDefaultLegacy || ctx.isSeasonOne),
        schedules: seasonDoc?.schedules || {},
        fixtureSource,
        fixtures
    };
}

/**
 * Admin dry-run validation & live execution for uploading official IPL schedule JSON.
 * Validates season year alignment if `seasonId` is provided without crossing years or mutating other years.
 */
export async function adminPreviewOrImportIplSchedule({
    jsonPayload,
    targetYear = null,
    seasonId = null,
    previewOnly = true,
    deps = {}
} = {}) {
    const SeasonModel = deps.Season || Season;
    const IplScheduleModel = deps.IplSchedule || IplSchedule;

    let resolvedTargetYear = parseIplYearValue(targetYear);
    if (targetYear !== undefined && targetYear !== null && targetYear !== '' && resolvedTargetYear === null) {
        throw new SeasonContextError(`Invalid IPL year "${targetYear}". Expected an integer year between 2000 and 2100.`, 400);
    }

    let seasonDoc = null;
    if (seasonId) {
        const ctx = await getSeasonContext(seasonId, { ...deps, Season: SeasonModel });
        seasonDoc = ctx.seasonDoc || ctx.tournament;
        const seasonYear = resolveSeasonScheduleYear(seasonDoc);
        if (resolvedTargetYear === null && seasonYear !== null) {
            resolvedTargetYear = seasonYear;
        }
    }

    const result = await importIplScheduleSafe(jsonPayload, {
        targetYear: resolvedTargetYear,
        previewOnly: Boolean(previewOnly),
        rejectEmpty: true,
        IplSchedule: IplScheduleModel
    });

    const availableScheduleYears = await getAvailableScheduleYears({ IplSchedule: IplScheduleModel });

    return {
        success: true,
        ...result,
        seasonId: seasonDoc ? String(seasonDoc._id) : null,
        seasonYear: seasonDoc ? resolveSeasonScheduleYear(seasonDoc) : result.targetYear,
        availableScheduleYears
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
