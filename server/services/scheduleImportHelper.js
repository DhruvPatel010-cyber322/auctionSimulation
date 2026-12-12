import IplSchedule from '../models/IplSchedule.js';

export class ScheduleImportError extends Error {
    constructor(message, statusCode = 400, details = null) {
        super(message);
        this.name = 'ScheduleImportError';
        this.statusCode = statusCode;
        this.details = details;
    }
}

const KNOWN_IPL_TEAM_CODES = new Set([
    'RCB', 'CSK', 'MI', 'KKR', 'SRH', 'DC', 'RR', 'PBKS', 'LSG', 'GT'
]);

const KNOWN_TEAM_NAME_TO_CODE = {
    'royal challengers bengaluru': 'RCB',
    'royal challengers bangalore': 'RCB',
    'chennai super kings': 'CSK',
    'mumbai indians': 'MI',
    'kolkata knight riders': 'KKR',
    'sunrisers hyderabad': 'SRH',
    'delhi capitals': 'DC',
    'rajasthan royals': 'RR',
    'punjab kings': 'PBKS',
    'lucknow super giants': 'LSG',
    'gujarat titans': 'GT'
};

const KNOWN_CODE_TO_TEAM_NAME = {
    RCB: 'Royal Challengers Bengaluru',
    CSK: 'Chennai Super Kings',
    MI: 'Mumbai Indians',
    KKR: 'Kolkata Knight Riders',
    SRH: 'Sunrisers Hyderabad',
    DC: 'Delhi Capitals',
    RR: 'Rajasthan Royals',
    PBKS: 'Punjab Kings',
    LSG: 'Lucknow Super Giants',
    GT: 'Gujarat Titans'
};

export function resolveIplTeamInfo(nameOrCode) {
    const raw = String(nameOrCode || '').trim();
    if (!raw) return null;
    const upper = raw.toUpperCase();
    if (KNOWN_IPL_TEAM_CODES.has(upper)) {
        return { code: upper, name: KNOWN_CODE_TO_TEAM_NAME[upper] };
    }
    const lower = raw.toLowerCase();
    const mappedCode = KNOWN_TEAM_NAME_TO_CODE[lower];
    if (mappedCode) {
        return { code: mappedCode, name: KNOWN_CODE_TO_TEAM_NAME[mappedCode] };
    }
    return null;
}

/**
 * Parses a known IPL schedule timestamp string into a UTC Date treating naïve local times as IST (+05:30).
 */
export function parseScheduleTimestampIST(commenceStartDate, matchDate, matchTime) {
    if (commenceStartDate) {
        const s = String(commenceStartDate).trim();
        // YYYY-MM-DD HH:mm:ss
        const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
        if (m) {
            const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] || '00'}+05:30`;
            const d = new Date(iso);
            return Number.isNaN(d.getTime()) ? null : d;
        }
        const direct = new Date(s);
        if (!Number.isNaN(direct.getTime())) return direct;
    }

    if (matchDate) {
        const dateStr = String(matchDate).trim();
        const timeStr = String(matchTime || '19:30').trim();
        const tm = timeStr.match(/^(\d{1,2}):(\d{2})$/);
        const hh = tm ? tm[1].padStart(2, '0') : '19';
        const mm = tm ? tm[2] : '30';

        // ISO YYYY-MM-DD
        const isoMatch = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (isoMatch) {
            const d = new Date(`${dateStr}T${hh}:${mm}:00+05:30`);
            return Number.isNaN(d.getTime()) ? null : d;
        }

        // DD Mon YYYY (e.g. "28 Mar 2026")
        const months = {
            Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06',
            Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12'
        };
        const dmy = dateStr.match(/^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})$/);
        if (dmy && months[dmy[2]]) {
            const iso = `${dmy[3]}-${months[dmy[2]]}-${dmy[1].padStart(2, '0')}T${hh}:${mm}:00+05:30`;
            const d = new Date(iso);
            return Number.isNaN(d.getTime()) ? null : d;
        }
    }

    return null;
}

/**
 * Validates and normalizes known existing IPL schedule JSON formats:
 *   1. `ipl_schedule_export.json` array (IplSchedule collection documents)
 *   2. `{ Matchsummary: [...] }` raw IPL schedule JSON (as in `ipl_schedule.json`)
 * Does NOT invent support for unseen future formats.
 */
export function validateAndNormalizeExistingIplScheduleJson(rawJson) {
    let parsed = rawJson;
    if (typeof rawJson === 'string') {
        try {
            parsed = JSON.parse(rawJson);
        } catch (err) {
            throw new ScheduleImportError(`Invalid JSON syntax: ${err.message}`, 400);
        }
    }

    let entries = null;
    if (Array.isArray(parsed)) {
        entries = parsed;
    } else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.Matchsummary)) {
        entries = parsed.Matchsummary;
    } else {
        throw new ScheduleImportError(
            'Unsupported IPL schedule JSON format. Expected an IplSchedule array or { Matchsummary: [...] }.',
            400
        );
    }

    if (entries.length === 0) {
        return {
            valid: true,
            records: [],
            duplicates: [],
            yearsDetected: [],
            empty: true
        };
    }

    const seenIds = new Set();
    const duplicates = [];
    const yearsDetected = new Set();
    const records = [];

    for (let idx = 0; idx < entries.length; idx++) {
        const item = entries[idx];
        if (!item || typeof item !== 'object') {
            throw new ScheduleImportError(`Schedule entry at index ${idx} must be an object.`, 400);
        }

        const matchId = Number(item.MatchID);
        if (!Number.isInteger(matchId) || matchId <= 0) {
            throw new ScheduleImportError(`Invalid MatchID at index ${idx}: expected a positive integer.`, 400);
        }

        if (seenIds.has(matchId)) {
            duplicates.push(matchId);
            continue;
        }
        seenIds.add(matchId);

        const homeRaw = item.HomeTeamName || item.Team1Code || item.FirstBattingTeamName || item.FirstBattingTeamCode;
        const awayRaw = item.AwayTeamName || item.Team2Code || item.SecondBattingTeamName || item.SecondBattingTeamCode;
        const homeInfo = resolveIplTeamInfo(homeRaw);
        const awayInfo = resolveIplTeamInfo(awayRaw);

        if (!homeInfo || !awayInfo) {
            throw new ScheduleImportError(
                `Unrecognized IPL franchise identifier(s) for MatchID ${matchId}.`,
                400
            );
        }
        if (homeInfo.code === awayInfo.code) {
            throw new ScheduleImportError(
                `MatchID ${matchId} cannot schedule ${homeInfo.code} against itself.`,
                400
            );
        }

        const commenceStr = item.MATCH_COMMENCE_START_DATE || null;
        const matchDateStr = item.MatchDate || null;
        const matchTimeStr = item.MatchTime || null;
        const parsedTimestamp = parseScheduleTimestampIST(commenceStr, matchDateStr, matchTimeStr);
        if (!parsedTimestamp) {
            throw new ScheduleImportError(
                `Invalid or missing match date/time for MatchID ${matchId}.`,
                400
            );
        }

        const yearFormatter = new Intl.DateTimeFormat('en-US', {
            timeZone: 'Asia/Kolkata',
            year: 'numeric'
        });
        yearsDetected.add(Number(yearFormatter.format(parsedTimestamp)));

        records.push({
            MatchID: matchId,
            MatchName: item.MatchName || `${homeInfo.name} vs ${awayInfo.name}`,
            MatchStatus: item.MatchStatus || 'UpComing',
            MATCH_COMMENCE_START_DATE:
                commenceStr ||
                `${matchDateStr} ${matchTimeStr || '19:30'}:00`,
            MatchDate: matchDateStr || commenceStr.substring(0, 10),
            MatchTime: matchTimeStr || '19:30',
            GroundName: item.GroundName || item.Ground || '',
            city: item.city || item.City || '',
            HomeTeamID: item.HomeTeamID ? String(item.HomeTeamID) : '',
            HomeTeamName: item.HomeTeamName || homeInfo.name,
            HomeTeamLogo: item.HomeTeamLogo || item.Team1Logo || null,
            AwayTeamID: item.AwayTeamID ? String(item.AwayTeamID) : '',
            AwayTeamName: item.AwayTeamName || awayInfo.name,
            AwayTeamLogo: item.AwayTeamLogo || item.Team2Logo || null
        });
    }

    if (duplicates.length > 0) {
        throw new ScheduleImportError(
            `Duplicate MatchID(s) found in schedule JSON: ${duplicates.join(', ')}.`,
            409,
            { duplicates }
        );
    }

    return {
        valid: true,
        records,
        duplicates: [],
        yearsDetected: Array.from(yearsDetected).sort((a, b) => a - b),
        empty: false
    };
}

/**
 * Safely imports validated IplSchedule records idempotently without overwriting completed fixtures
 * or deleting historical fixtures from other years.
 */
export async function importIplScheduleSafe(rawJson, deps = {}) {
    const IplScheduleModel = deps.IplSchedule || IplSchedule;
    const validation = validateAndNormalizeExistingIplScheduleJson(rawJson);

    if (validation.empty) {
        return {
            importedCount: 0,
            updatedCount: 0,
            preservedCompletedCount: 0,
            yearsDetected: [],
            empty: true
        };
    }

    let importedCount = 0;
    let updatedCount = 0;
    let preservedCompletedCount = 0;

    for (const rec of validation.records) {
        const existing = await IplScheduleModel.findOne({ MatchID: rec.MatchID });
        if (!existing) {
            await IplScheduleModel.create(rec);
            importedCount += 1;
            continue;
        }

        const existingStatus = String(existing.MatchStatus || '').trim().toLowerCase();
        if (existingStatus === 'completed' || existingStatus === 'complete' || existingStatus === 'finished') {
            preservedCompletedCount += 1;
            continue;
        }

        Object.assign(existing, rec);
        await existing.save();
        updatedCount += 1;
    }

    return {
        importedCount,
        updatedCount,
        preservedCompletedCount,
        yearsDetected: validation.yearsDetected,
        empty: false
    };
}
