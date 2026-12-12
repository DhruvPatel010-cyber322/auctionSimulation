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

const MONTH_NUM_MAP = {
    Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06',
    Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12'
};

export function parseIplYearValue(raw) {
    if (raw === undefined || raw === null || raw === '') return null;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 2000 || n > 2100) return null;
    return n;
}

export function formatDateISTDisplay(dateObj) {
    if (!(dateObj instanceof Date) || Number.isNaN(dateObj.getTime())) return null;
    return dateObj.toLocaleDateString('en-GB', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric'
    });
}

export function formatCommenceIST(dateObj) {
    if (!(dateObj instanceof Date) || Number.isNaN(dateObj.getTime())) return null;
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
    }).formatToParts(dateObj);
    const map = {};
    for (const p of parts) {
        if (p.type !== 'literal') map[p.type] = p.value;
    }
    const hh = map.hour === '24' ? '00' : map.hour;
    return `${map.year}-${map.month}-${map.day} ${hh}:${map.minute}:${map.second}`;
}

export function formatTimeIST(dateObj) {
    if (!(dateObj instanceof Date) || Number.isNaN(dateObj.getTime())) return '19:30';
    return new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    }).format(dateObj);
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
        const dmy = dateStr.match(/^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})$/);
        if (dmy && MONTH_NUM_MAP[dmy[2]]) {
            const iso = `${dmy[3]}-${MONTH_NUM_MAP[dmy[2]]}-${dmy[1].padStart(2, '0')}T${hh}:${mm}:00+05:30`;
            const d = new Date(iso);
            return Number.isNaN(d.getTime()) ? null : d;
        }
    }

    return null;
}

export function parseFlexibleScheduleTimestamp(match) {
    if (!match || typeof match !== 'object') return null;
    return parseScheduleTimestampIST(
        match.MATCH_COMMENCE_START_DATE || null,
        match.MatchDate || match.MatchDateNew || null,
        match.MatchTime || null
    );
}

/**
 * Validates and normalizes known existing IPL schedule JSON formats:
 *   1. `ipl_schedule_export.json` array (IplSchedule collection documents)
 *   2. `{ Matchsummary: [...] }` raw IPL schedule JSON (as in `ipl_schedule.json`)
 * Does NOT invent support for unseen future formats.
 */
export function validateAndNormalizeExistingIplScheduleJson(rawJson, options = {}) {
    const requestedTargetYear =
        options.targetYear !== undefined && options.targetYear !== null && options.targetYear !== ''
            ? parseIplYearValue(options.targetYear)
            : null;
    if (options.targetYear !== undefined && options.targetYear !== null && options.targetYear !== '' && requestedTargetYear === null) {
        throw new ScheduleImportError(`Invalid target IPL year "${options.targetYear}". Expected an integer year between 2000 and 2100.`, 400);
    }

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
        if (options.rejectEmpty) {
            throw new ScheduleImportError('Uploaded schedule JSON contains zero fixtures.', 400);
        }
        return {
            valid: true,
            records: [],
            duplicates: [],
            yearsDetected: [],
            targetYear: requestedTargetYear,
            empty: true
        };
    }

    const seenIds = new Set();
    const duplicates = [];
    const yearsDetected = new Set();
    const records = [];

    const yearFormatter = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric'
    });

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
        const matchDateStr = item.MatchDate || item.MatchDateNew || null;
        const matchTimeStr = item.MatchTime || null;
        const parsedTimestamp = parseScheduleTimestampIST(commenceStr, matchDateStr, matchTimeStr);
        if (!parsedTimestamp) {
            throw new ScheduleImportError(
                `Invalid or missing match date/time for MatchID ${matchId}.`,
                400
            );
        }

        const fixtureYear = Number(yearFormatter.format(parsedTimestamp));
        yearsDetected.add(fixtureYear);

        const displayDate = formatDateISTDisplay(parsedTimestamp);
        const normalizedCommence = formatCommenceIST(parsedTimestamp);
        const normalizedTime = matchTimeStr || formatTimeIST(parsedTimestamp);

        records.push({
            iplYear: fixtureYear,
            MatchID: matchId,
            MatchName: item.MatchName || `${homeInfo.name} vs ${awayInfo.name}`,
            MatchStatus: item.MatchStatus || 'UpComing',
            MATCH_COMMENCE_START_DATE: normalizedCommence,
            MatchDate: displayDate,
            MatchTime: normalizedTime,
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

    const sortedYears = Array.from(yearsDetected).sort((a, b) => a - b);
    if (sortedYears.length > 1) {
        throw new ScheduleImportError(
            `Uploaded schedule JSON contains mixed IPL years (${sortedYears.join(', ')}). Upload fixtures for a single IPL year at a time.`,
            400,
            { yearsDetected: sortedYears }
        );
    }

    const detectedYear = sortedYears[0] ?? requestedTargetYear;
    if (requestedTargetYear !== null && detectedYear !== requestedTargetYear) {
        throw new ScheduleImportError(
            `IPL year mismatch: uploaded file contains ${detectedYear} fixtures, which cannot be imported into IPL ${requestedTargetYear}.`,
            400,
            { targetYear: requestedTargetYear, yearsDetected: sortedYears }
        );
    }

    return {
        valid: true,
        records,
        duplicates: [],
        yearsDetected: sortedYears,
        targetYear: requestedTargetYear ?? detectedYear,
        empty: false
    };
}

function isCompletedFixtureStatus(status) {
    const s = String(status || '').trim().toLowerCase();
    return s === 'completed' || s === 'complete' || s === 'finished';
}

/**
 * Safely previews or imports validated IplSchedule records idempotently by `(iplYear, MatchID)`
 * without overwriting completed fixtures or deleting historical fixtures from other years.
 */
export async function importIplScheduleSafe(rawJson, optionsOrDeps = {}, maybeDeps = {}) {
    const isLegacyDepsOnly =
        optionsOrDeps &&
        typeof optionsOrDeps === 'object' &&
        'IplSchedule' in optionsOrDeps &&
        !('targetYear' in optionsOrDeps) &&
        !('previewOnly' in optionsOrDeps);

    const options = isLegacyDepsOnly ? {} : (optionsOrDeps || {});
    const deps = isLegacyDepsOnly ? optionsOrDeps : { ...options, ...(maybeDeps || {}) };
    const IplScheduleModel = deps.IplSchedule || IplSchedule;

    const previewOnly = Boolean(options.previewOnly);
    const validation = validateAndNormalizeExistingIplScheduleJson(rawJson, {
        targetYear: options.targetYear,
        rejectEmpty: Boolean(options.rejectEmpty)
    });

    if (validation.empty) {
        return {
            dryRun: previewOnly,
            importedCount: 0,
            updatedCount: 0,
            wouldImportCount: 0,
            wouldUpdateCount: 0,
            preservedCompletedCount: 0,
            yearsDetected: [],
            targetYear: validation.targetYear,
            totalFixtures: 0,
            sampleFixtures: [],
            empty: true
        };
    }

    let importedCount = 0;
    let updatedCount = 0;
    let preservedCompletedCount = 0;

    for (const rec of validation.records) {
        // Match first within same iplYear, then legacy un-yeared MatchID, then completed MatchID protection
        let existing = await IplScheduleModel.findOne({ iplYear: rec.iplYear, MatchID: rec.MatchID });
        if (!existing) {
            const sameMatchAny = await IplScheduleModel.findOne({ MatchID: rec.MatchID });
            if (sameMatchAny) {
                const sameYearOrUnset =
                    sameMatchAny.iplYear === undefined ||
                    sameMatchAny.iplYear === null ||
                    Number(sameMatchAny.iplYear) === Number(rec.iplYear);
                if (sameYearOrUnset || isCompletedFixtureStatus(sameMatchAny.MatchStatus)) {
                    existing = sameMatchAny;
                }
            }
        }

        if (!existing) {
            if (!previewOnly) {
                await IplScheduleModel.create(rec);
            }
            importedCount += 1;
            continue;
        }

        if (isCompletedFixtureStatus(existing.MatchStatus)) {
            preservedCompletedCount += 1;
            continue;
        }

        if (!previewOnly) {
            Object.assign(existing, rec);
            await existing.save();
        }
        updatedCount += 1;
    }

    return {
        dryRun: previewOnly,
        importedCount: previewOnly ? 0 : importedCount,
        updatedCount: previewOnly ? 0 : updatedCount,
        wouldImportCount: importedCount,
        wouldUpdateCount: updatedCount,
        preservedCompletedCount,
        yearsDetected: validation.yearsDetected,
        targetYear: validation.targetYear,
        totalFixtures: validation.records.length,
        sampleFixtures: validation.records.slice(0, 5).map((r) => ({
            MatchID: r.MatchID,
            MatchDate: r.MatchDate,
            MatchTime: r.MatchTime,
            MatchName: r.MatchName,
            iplYear: r.iplYear
        })),
        empty: false
    };
}
