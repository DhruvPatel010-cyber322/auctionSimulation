const MONTH_MAP = {
    jan: '01', january: '01',
    feb: '02', february: '02',
    mar: '03', march: '03',
    apr: '04', april: '04',
    may: '05',
    jun: '06', june: '06',
    jul: '07', july: '07',
    aug: '08', august: '08',
    sep: '09', sept: '09', september: '09',
    oct: '10', october: '10',
    nov: '11', november: '11',
    dec: '12', december: '12'
};

const MATCH_WINDOW_MS = 4 * 60 * 60 * 1000;

function pad2(n) {
    return String(n).padStart(2, '0');
}

function normalizeTimeParts(timeStr) {
    if (!timeStr) return { hh: '19', mm: '30' };
    const m = String(timeStr).trim().match(/^(\d{1,2}):(\d{2})/);
    if (!m) return { hh: '19', mm: '30' };
    return { hh: pad2(Number(m[1])), mm: pad2(Number(m[2])) };
}

/**
 * Parses an IPL fixture start timestamp treating naïve local strings as IST (+05:30).
 */
export function parseMatchTimestampMs(match) {
    if (!match || typeof match !== 'object') return null;

    if (match.MATCH_COMMENCE_START_DATE) {
        const s = String(match.MATCH_COMMENCE_START_DATE).trim();
        const naive = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
        if (naive) {
            const iso = `${naive[1]}-${naive[2]}-${naive[3]}T${naive[4]}:${naive[5]}:${naive[6] || '00'}+05:30`;
            const ms = Date.parse(iso);
            if (Number.isFinite(ms)) return ms;
        }
        const direct = Date.parse(s);
        if (Number.isFinite(direct)) return direct;
    }

    if (match.MatchDate) {
        const dateStr = String(match.MatchDate).trim();
        const { hh, mm } = normalizeTimeParts(match.MatchTime);

        const isoOnly = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (isoOnly) {
            const ms = Date.parse(`${isoOnly[1]}-${isoOnly[2]}-${isoOnly[3]}T${hh}:${mm}:00+05:30`);
            if (Number.isFinite(ms)) return ms;
        }

        const dmy = dateStr.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/);
        if (dmy) {
            const mon = MONTH_MAP[dmy[2].toLowerCase()];
            if (mon) {
                const ms = Date.parse(`${dmy[3]}-${mon}-${pad2(Number(dmy[1]))}T${hh}:${mm}:00+05:30`);
                if (Number.isFinite(ms)) return ms;
            }
        }

        const fallback = Date.parse(dateStr);
        if (Number.isFinite(fallback)) return fallback;
    }

    return null;
}

/**
 * Canonical YYYY-MM-DD key in Asia/Kolkata for chronological grouping.
 */
export function getIstDateKey(match) {
    const ms = parseMatchTimestampMs(match);
    if (ms === null) return `9999-99-99:${String(match?.MatchDate || 'TBA')}`;
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date(ms));
    const map = {};
    for (const p of parts) {
        if (p.type !== 'literal') map[p.type] = p.value;
    }
    return `${map.year}-${map.month}-${map.day}`;
}

export function formatIstDateLabel(dateKeyOrMatch) {
    if (!dateKeyOrMatch) return 'Date TBA';
    if (typeof dateKeyOrMatch === 'string') {
        if (dateKeyOrMatch.startsWith('9999-99-99:')) {
            return dateKeyOrMatch.slice('9999-99-99:'.length) || 'Date TBA';
        }
        const m = dateKeyOrMatch.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (m) {
            const ms = Date.parse(`${m[1]}-${m[2]}-${m[3]}T12:00:00+05:30`);
            if (Number.isFinite(ms)) {
                return new Date(ms).toLocaleDateString('en-IN', {
                    timeZone: 'Asia/Kolkata',
                    weekday: 'short',
                    day: 'numeric',
                    month: 'short',
                    year: 'numeric'
                });
            }
        }
        return dateKeyOrMatch;
    }

    const ms = parseMatchTimestampMs(dateKeyOrMatch);
    if (ms === null) return String(dateKeyOrMatch.MatchDate || 'Date TBA');
    return new Date(ms).toLocaleDateString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: 'numeric',
        month: 'short',
        year: 'numeric'
    });
}

export function formatIstTimeLabel(matchOrTimeStr) {
    if (!matchOrTimeStr) return '';
    if (typeof matchOrTimeStr === 'object') {
        const ms = parseMatchTimestampMs(matchOrTimeStr);
        if (ms !== null) {
            return `${new Intl.DateTimeFormat('en-IN', {
                timeZone: 'Asia/Kolkata',
                hour: 'numeric',
                minute: '2-digit',
                hour12: true
            }).format(new Date(ms)).toUpperCase()} IST`;
        }
        return formatIstTimeLabel(matchOrTimeStr.MatchTime);
    }
    const m = String(matchOrTimeStr).trim().match(/^(\d{1,2}):(\d{2})/);
    if (!m) return String(matchOrTimeStr);
    const h = Number(m[1]);
    const min = pad2(Number(m[2]));
    const period = h >= 12 ? 'PM' : 'AM';
    const hour12 = h % 12 || 12;
    return `${hour12}:${min} ${period} IST`;
}

/**
 * Derives an honest display status without fabricating match results solely from elapsed time.
 */
export function deriveMatchDisplayStatus(match, nowMs = Date.now()) {
    const raw = String(match?.MatchStatus || '').trim();
    const lower = raw.toLowerCase();

    if (lower === 'live' || lower === 'in progress' || lower === 'inprogress') {
        return { key: 'Live', label: 'Live', isElapsedWithoutResult: false, filterKey: 'Live' };
    }
    if (
        lower === 'completed' ||
        lower === 'result' ||
        lower === 'finished' ||
        lower === 'abandoned' ||
        lower === 'no result' ||
        lower === 'cancelled' ||
        lower === 'canceled'
    ) {
        return {
            key: 'Completed',
            label: lower === 'abandoned' ? 'Abandoned' : lower === 'cancelled' || lower === 'canceled' ? 'Cancelled' : lower === 'no result' ? 'No Result' : 'Completed',
            isElapsedWithoutResult: false,
            filterKey: 'Completed'
        };
    }

    const startMs = parseMatchTimestampMs(match);
    if (startMs !== null && nowMs >= startMs) {
        const pastWindow = nowMs >= startMs + MATCH_WINDOW_MS;
        return {
            key: 'PendingResult',
            label: pastWindow ? 'Pending Result' : 'Awaiting Update',
            isElapsedWithoutResult: true,
            filterKey: 'PendingResult'
        };
    }

    return {
        key: 'UpComing',
        label: 'Upcoming',
        isElapsedWithoutResult: false,
        filterKey: 'UpComing'
    };
}

/**
 * Sorts fixtures chronologically by authoritative timestamp (never alphabetically by display string)
 * and groups them by canonical IST date key (`YYYY-MM-DD`).
 */
export function sortAndGroupFixturesChronologically(matches = []) {
    const sorted = [...(Array.isArray(matches) ? matches : [])].sort((a, b) => {
        const ta = parseMatchTimestampMs(a);
        const tb = parseMatchTimestampMs(b);
        if (ta !== null && tb !== null && ta !== tb) return ta - tb;
        if (ta !== null && tb === null) return -1;
        if (ta === null && tb !== null) return 1;
        return Number(a?.MatchID || 0) - Number(b?.MatchID || 0);
    });

    const groupsMap = new Map();
    for (const match of sorted) {
        const key = getIstDateKey(match);
        if (!groupsMap.has(key)) {
            groupsMap.set(key, []);
        }
        groupsMap.get(key).push(match);
    }

    return Array.from(groupsMap.entries())
        .sort(([ka], [kb]) => ka.localeCompare(kb))
        .map(([dateKey, groupMatches]) => ({
            dateKey,
            dateLabel: formatIstDateLabel(dateKey),
            matches: groupMatches
        }));
}

export function resolveScheduleIplYear(scheduleMeta = null, fixtures = []) {
    const metaYear = Number(scheduleMeta?.iplYear ?? scheduleMeta?.seasonYear);
    if (Number.isInteger(metaYear) && metaYear >= 2000 && metaYear <= 2100) {
        return metaYear;
    }
    const years = Array.from(
        new Set(
            (Array.isArray(fixtures) ? fixtures : [])
                .map((m) => Number(m?.iplYear))
                .filter((y) => Number.isInteger(y) && y >= 2000 && y <= 2100)
        )
    );
    if (years.length === 1) return years[0];
    return null;
}
