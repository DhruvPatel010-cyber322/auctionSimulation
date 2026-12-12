import mongoose from 'mongoose';

const MONTH_MAP = {
    Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06',
    Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12'
};

/**
 * Derives integer IPL calendar year (Asia/Kolkata) from a schedule record's date fields.
 * Returns null if no valid date/year is present.
 */
export function deriveIplYearFromScheduleDoc(doc) {
    if (!doc || typeof doc !== 'object') return null;
    if (Number.isInteger(Number(doc.iplYear)) && Number(doc.iplYear) >= 2000 && Number(doc.iplYear) <= 2100) {
        return Number(doc.iplYear);
    }

    const candidates = [doc.MATCH_COMMENCE_START_DATE, doc.MatchDate, doc.MatchDateNew];
    for (const raw of candidates) {
        if (!raw) continue;
        const s = String(raw).trim();
        const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
        if (isoMatch) {
            const hh = isoMatch[4] || '12';
            const mm = isoMatch[5] || '00';
            const ss = isoMatch[6] || '00';
            const d = new Date(`${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}T${hh}:${mm}:${ss}+05:30`);
            if (!Number.isNaN(d.getTime())) {
                return Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', year: 'numeric' }).format(d));
            }
        }
        const dmyMatch = s.match(/^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})$/);
        if (dmyMatch && MONTH_MAP[dmyMatch[2]]) {
            const d = new Date(`${dmyMatch[3]}-${MONTH_MAP[dmyMatch[2]]}-${dmyMatch[1].padStart(2, '0')}T12:00:00+05:30`);
            if (!Number.isNaN(d.getTime())) {
                return Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', year: 'numeric' }).format(d));
            }
        }
    }
    return null;
}

const iplScheduleSchema = new mongoose.Schema({
    iplYear: { type: Number, default: null, index: true },
    MatchID: Number,
    MatchName: String,
    MatchStatus: String,
    MATCH_COMMENCE_START_DATE: String,
    MatchDate: String,
    MatchTime: String,
    GroundName: String,
    city: String,
    HomeTeamID: String,
    HomeTeamName: String,
    HomeTeamLogo: String,
    AwayTeamID: String,
    AwayTeamName: String,
    AwayTeamLogo: String
}, { collection: 'iplschedule', timestamps: false });

iplScheduleSchema.pre('validate', function syncDerivedIplYear() {
    if (this.iplYear === undefined || this.iplYear === null) {
        const derived = deriveIplYearFromScheduleDoc(this);
        if (derived !== null) {
            this.iplYear = derived;
        }
    }
});

iplScheduleSchema.index(
    { iplYear: 1, MatchID: 1 },
    {
        unique: true,
        partialFilterExpression: {
            iplYear: { $type: 'number' },
            MatchID: { $type: 'number' }
        }
    }
);
iplScheduleSchema.index({ iplYear: 1, MATCH_COMMENCE_START_DATE: 1 });

const IplSchedule = mongoose.models.IplSchedule || mongoose.model('IplSchedule', iplScheduleSchema);

export default IplSchedule;
