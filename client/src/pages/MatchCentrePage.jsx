import React, { useState, useEffect, useMemo } from 'react';
import { Calendar, Clock, MapPin, Trophy, X, Construction, Filter, ChevronDown, Loader2, Users, TableProperties, LineChart } from 'lucide-react';
import { getSchedule, getSeasonSchedule, getSquads, getTeams } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { getFantasyTeamBrand } from '../utils/fantasyBranding';
import {
    deriveMatchDisplayStatus,
    formatIstDateLabel,
    formatIstTimeLabel,
    resolveScheduleIplYear,
    sortAndGroupFixturesChronologically
} from '../utils/matchSchedule';
import { PageErrorState } from '../components/FormFeedback';
import EmptyState from '../components/admin/EmptyState';
import { extractApiError, retryReadOperation } from '../utils/errorHandling';

// --- COMPONENTS ---
const StatusBadge = ({ statusInfo }) => {
    const styles = {
        Live: 'bg-red-100 text-red-700 border-red-200 animate-pulse',
        UpComing: 'bg-cyan-50 text-cyan-700 border-cyan-200',
        PendingResult: 'bg-amber-50 text-amber-800 border-amber-200',
        Completed: 'bg-green-50 text-green-700 border-green-200'
    };
    const key = statusInfo?.key || 'UpComing';
    const label = key === 'Live' ? '● Live' : (statusInfo?.label || 'Upcoming');
    return (
        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border whitespace-nowrap ${styles[key] || styles.UpComing}`}>
            {label}
        </span>
    );
};

const MatchTeamLogo = ({ src, code, hasError, onError }) => (
    <div className="w-10 h-10 sm:w-14 sm:h-14 md:w-16 md:h-16 rounded-full bg-gray-50 border-2 border-gray-100 flex items-center justify-center overflow-hidden shadow-sm flex-shrink-0">
        {src && !hasError ? (
            <img src={src} alt={code} className="w-full h-full object-contain p-1" onError={onError} />
        ) : (
            <span className="text-xs sm:text-sm font-black text-gray-500">{code}</span>
        )}
    </div>
);

const MatchDetailPanel = ({ match, onClose, isModal = false, teamLogoMap = {}, iplYear = null }) => {
    const [t1Err, setT1Err] = useState(false);
    const [t2Err, setT2Err] = useState(false);

    if (!match) {
        if (!isModal) {
            return (
                <div className="bg-white rounded-3xl h-full min-h-[420px] shadow-sm border border-gray-100 flex flex-col items-center justify-center text-center p-8">
                    <div className="w-16 h-16 bg-gray-50 rounded-full flex items-center justify-center mb-4 border border-gray-100">
                        <Trophy size={28} className="text-gray-300" />
                    </div>
                    <h3 className="text-lg font-bold text-gray-800 mb-1">Select a Match</h3>
                    <p className="text-gray-400 max-w-xs leading-relaxed text-sm">
                        Tap any fixture from the schedule to view IST timing, venue, and status details.
                    </p>
                </div>
            );
        }
        return null;
    }

    const brand1 = getFantasyTeamBrand(match.Team1Code);
    const brand2 = getFantasyTeamBrand(match.Team2Code);
    const statusInfo = match._statusInfo || deriveMatchDisplayStatus(match);
    const leagueLabel = iplYear ? `IPL ${iplYear}` : 'IPL';

    const content = (
        <div className="bg-white rounded-3xl w-full lg:max-w-none max-w-md shadow-2xl lg:shadow-sm overflow-hidden animate-in fade-in zoom-in-95 duration-200 mx-auto border border-gray-100">
            <div className="relative overflow-hidden" style={{ minHeight: '64px' }}>
                <div className="absolute inset-y-0 left-0 w-1/2" style={{ background: `linear-gradient(135deg, ${brand1.primary}f0, ${brand1.primary}cc)` }} />
                <div className="absolute inset-y-0 right-0 w-1/2" style={{ background: `linear-gradient(225deg, ${brand2.primary}f0, ${brand2.primary}cc)` }} />
                <div className="absolute inset-0 bg-gradient-to-b from-black/5 to-black/20" />
                <div className="relative z-10 p-4 sm:p-5 flex items-center justify-between">
                    <div>
                        <p className="text-[10px] font-black text-white/85 uppercase tracking-widest mb-1">{leagueLabel}</p>
                        <StatusBadge statusInfo={statusInfo} />
                    </div>
                    {onClose && (
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label="Close match details"
                            className="p-2 hover:bg-white/20 rounded-full transition-colors text-white"
                        >
                            <X size={20} />
                        </button>
                    )}
                </div>
            </div>

            <div className="px-5 py-5 flex items-center justify-between gap-4">
                <div className="flex flex-col items-center gap-1.5 flex-1">
                    <MatchTeamLogo src={match.Team1Logo || teamLogoMap[match.Team1Code]} code={match.Team1Code} hasError={t1Err} onError={() => setT1Err(true)} />
                    <span className="font-black text-gray-900 text-center text-sm leading-snug">{match.Team1Code}</span>
                </div>
                <span className="text-xl font-black text-gray-300">VS</span>
                <div className="flex flex-col items-center gap-1.5 flex-1">
                    <MatchTeamLogo src={match.Team2Logo || teamLogoMap[match.Team2Code]} code={match.Team2Code} hasError={t2Err} onError={() => setT2Err(true)} />
                    <span className="font-black text-gray-900 text-center text-sm leading-snug">{match.Team2Code}</span>
                </div>
            </div>

            <div className="px-5 pb-4 grid grid-cols-2 gap-2.5">
                <div className="bg-gray-50 rounded-xl p-3 border border-gray-100">
                    <p className="text-[10px] uppercase font-bold text-gray-400 mb-0.5">Date (IST)</p>
                    <p className="text-sm font-bold text-gray-800">{formatIstDateLabel(match)}</p>
                </div>
                <div className="bg-gray-50 rounded-xl p-3 border border-gray-100">
                    <p className="text-[10px] uppercase font-bold text-gray-400 mb-0.5">Time</p>
                    <p className="text-sm font-bold text-gray-800">{formatIstTimeLabel(match) || 'TBA'}</p>
                </div>
                <div className="bg-gray-50 rounded-xl p-3 border border-gray-100 col-span-2">
                    <p className="text-[10px] uppercase font-bold text-gray-400 mb-0.5">Venue</p>
                    <p className="text-sm font-bold text-gray-800 break-words">
                        {[match.Ground, match.City].filter(Boolean).join(', ') || 'Venue TBA'}
                    </p>
                </div>
            </div>

            <div className="mx-5 mb-5 bg-gradient-to-r from-amber-50 to-orange-50 border border-amber-200 rounded-2xl p-3.5 flex items-center gap-3">
                <div className="w-8 h-8 rounded-xl bg-amber-100 flex items-center justify-center shrink-0">
                    <Construction size={16} className="text-amber-600" />
                </div>
                <div>
                    <p className="text-xs sm:text-sm font-black text-amber-900">
                        {statusInfo.isElapsedWithoutResult ? 'Result Pending' : 'Scorecard Pending'}
                    </p>
                    <p className="text-[11px] sm:text-xs text-amber-700 font-medium">
                        {statusInfo.isElapsedWithoutResult
                            ? 'Scheduled time has passed; no official result has been updated yet.'
                            : 'Live scores & stats coming soon!'}
                    </p>
                </div>
            </div>
        </div>
    );

    if (isModal) {
        return (
            <div className="fixed inset-0 z-50 bg-gray-900/60 backdrop-blur-sm flex items-center justify-center p-4 lg:hidden" onClick={onClose}>
                <div onClick={e => e.stopPropagation()} className="w-full max-w-md">
                    {content}
                </div>
            </div>
        );
    }

    return <div className="hidden lg:block sticky top-8 w-full h-full">{content}</div>;
};

const MatchCard = ({ match, isSelected, onClick, teamLogoMap = {}, iplYear = null }) => {
    const [t1Err, setT1Err] = useState(false);
    const [t2Err, setT2Err] = useState(false);

    const brand1 = getFantasyTeamBrand(match.Team1Code);
    const brand2 = getFantasyTeamBrand(match.Team2Code);
    const logo1 = match.Team1Logo || teamLogoMap[match.Team1Code];
    const logo2 = match.Team2Logo || teamLogoMap[match.Team2Code];
    const statusInfo = match._statusInfo || deriveMatchDisplayStatus(match);
    const leagueLabel = iplYear ? `IPL ${iplYear}` : 'IPL';

    return (
        <div
            onClick={onClick}
            className={`bg-white rounded-2xl border transition-all duration-200 overflow-hidden cursor-pointer active:scale-[0.99] flex-shrink-0 ${
                isSelected
                    ? 'border-emerald-500 shadow-lg shadow-emerald-500/10 lg:translate-x-1'
                    : 'border-gray-100 shadow-sm hover:shadow-md'
            }`}
        >
            <div className="relative overflow-hidden">
                <div
                    className="absolute inset-y-0 left-0 w-1/2"
                    style={{ background: `linear-gradient(135deg, ${brand1.primary}f0, ${brand1.primary}cc)` }}
                />
                <div
                    className="absolute inset-y-0 right-0 w-1/2"
                    style={{ background: `linear-gradient(225deg, ${brand2.primary}f0, ${brand2.primary}cc)` }}
                />
                <div className="absolute inset-0 bg-gradient-to-b from-black/5 to-black/25" />

                <div className="relative z-10 flex flex-col px-3 py-2 sm:py-2.5">
                    <div className="flex items-center justify-between mb-1.5">
                        <span className="text-[9px] font-black text-white/85 uppercase tracking-widest">{leagueLabel}</span>
                        <StatusBadge statusInfo={statusInfo} />
                    </div>

                    <div className="flex items-center justify-between gap-2">
                        <div className="flex flex-1 items-center gap-2 min-w-0">
                            <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-full bg-white/20 border border-white/35 flex items-center justify-center overflow-hidden shadow shrink-0 backdrop-blur-sm">
                                {logo1 && !t1Err ? (
                                    <img src={logo1} alt={match.Team1Code} className="w-full h-full object-contain p-0.5" onError={() => setT1Err(true)} />
                                ) : (
                                    <span className="text-[10px] font-black text-white">{match.Team1Code}</span>
                                )}
                            </div>
                            <span className="text-xs sm:text-sm font-black text-white drop-shadow-sm truncate">{match.Team1Code}</span>
                        </div>

                        <div className="flex-shrink-0 rounded-full bg-white/20 border border-white/30 px-2 py-0.5 text-[9px] font-black uppercase tracking-widest text-white backdrop-blur-sm">
                            vs
                        </div>

                        <div className="flex flex-1 items-center justify-end gap-2 min-w-0">
                            <span className="text-xs sm:text-sm font-black text-white drop-shadow-sm truncate">{match.Team2Code}</span>
                            <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-full bg-white/20 border border-white/35 flex items-center justify-center overflow-hidden shadow shrink-0 backdrop-blur-sm">
                                {logo2 && !t2Err ? (
                                    <img src={logo2} alt={match.Team2Code} className="w-full h-full object-contain p-0.5" onError={() => setT2Err(true)} />
                                ) : (
                                    <span className="text-[10px] font-black text-white">{match.Team2Code}</span>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <div className="border-t border-gray-100 px-3 py-2 flex items-center justify-between gap-2 bg-gray-50/70">
                <div className="flex items-center gap-1 text-gray-600 shrink-0">
                    <Clock size={11} className="text-emerald-600 shrink-0" />
                    <span className="text-[11px] font-bold whitespace-nowrap">{formatIstTimeLabel(match) || 'TBA'}</span>
                </div>
                <div className="flex items-center gap-1 text-gray-500 min-w-0">
                    <MapPin size={11} className="shrink-0" />
                    <span
                        className="text-[11px] font-semibold truncate"
                        title={[match.Ground, match.City].filter(Boolean).join(', ')}
                    >
                        {match.Ground || match.City || 'Venue TBA'}
                    </span>
                </div>
            </div>
        </div>
    );
};

// --- VIEWS ---
const ScheduleView = ({ schedule, allTeams, teamLogoMap = {}, iplYear = null, fixtureSource = null }) => {
    const [selectedMatch, setSelectedMatch] = useState(null);
    const [teamFilter, setTeamFilter] = useState('All');
    const [statusFilter, setStatusFilter] = useState('All');
    const [renderedAtMs] = useState(() => Date.now());

    const enrichedSchedule = useMemo(() => {
        return (Array.isArray(schedule) ? schedule : []).map((m) => ({
            ...m,
            _statusInfo: deriveMatchDisplayStatus(m, renderedAtMs)
        }));
    }, [schedule, renderedAtMs]);

    const hasPendingResult = useMemo(
        () => enrichedSchedule.some((m) => m._statusInfo.filterKey === 'PendingResult'),
        [enrichedSchedule]
    );

    const groupedList = useMemo(() => {
        const filtered = enrichedSchedule.filter((match) => {
            const teamMatch = teamFilter === 'All' || match.Team1Code === teamFilter || match.Team2Code === teamFilter;
            const statusMatch = statusFilter === 'All' || match._statusInfo.filterKey === statusFilter;
            return teamMatch && statusMatch;
        });
        return sortAndGroupFixturesChronologically(filtered);
    }, [enrichedSchedule, teamFilter, statusFilter]);

    if (!schedule || schedule.length === 0) {
        const yearMissing = fixtureSource === 'SEASON_YEAR_MISSING';
        return (
            <div className="bg-white rounded-3xl border border-dashed border-gray-200 p-10 text-center shadow-sm max-w-2xl mx-auto">
                <Calendar size={44} className="mx-auto text-emerald-500/70 mb-3" />
                <h3 className="text-lg sm:text-xl font-black text-gray-900">
                    {iplYear ? `IPL ${iplYear} schedule is not available yet.` : 'IPL schedule is not available yet.'}
                </h3>
                <p className="text-sm text-gray-500 mt-2">
                    {yearMissing
                        ? 'No IPL year is configured for this season yet. An admin can set the season year and upload the official schedule JSON once published.'
                        : 'The official schedule JSON can be uploaded by an admin once it is published. Retention, auction, trading, and season setup remain available.'}
                </p>
            </div>
        );
    }

    const hasActiveFilter = teamFilter !== 'All' || statusFilter !== 'All';

    return (
        <div className="flex flex-col lg:flex-row gap-6 items-start w-full relative">
            <div className="w-full lg:w-1/2 xl:w-[46%] flex-shrink-0 flex flex-col gap-4">
                {/* Compact 1-row mobile filters */}
                <div className="bg-white p-2.5 sm:p-3.5 rounded-2xl shadow-sm border border-gray-100 flex items-center gap-2">
                    <Filter className="w-4 h-4 text-gray-400 shrink-0 hidden sm:block" />

                    <div className="flex-1 min-w-0 relative">
                        <select
                            aria-label="Filter by team"
                            value={teamFilter}
                            onChange={(e) => setTeamFilter(e.target.value)}
                            className="w-full appearance-none bg-gray-50 border border-gray-200 pl-2.5 pr-7 py-2 rounded-xl font-bold text-gray-700 focus:outline-none focus:ring-2 focus:ring-emerald-500 text-xs cursor-pointer"
                        >
                            <option value="All">All Teams</option>
                            {allTeams.map(team => <option key={team} value={team}>{team}</option>)}
                        </select>
                        <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" size={14} />
                    </div>

                    <div className="flex-1 min-w-0 relative">
                        <select
                            aria-label="Filter by status"
                            value={statusFilter}
                            onChange={(e) => setStatusFilter(e.target.value)}
                            className="w-full appearance-none bg-gray-50 border border-gray-200 pl-2.5 pr-7 py-2 rounded-xl font-bold text-gray-700 focus:outline-none focus:ring-2 focus:ring-emerald-500 text-xs cursor-pointer"
                        >
                            <option value="All">All Statuses</option>
                            <option value="UpComing">Upcoming</option>
                            <option value="Live">Live</option>
                            {hasPendingResult && <option value="PendingResult">Pending Result</option>}
                            <option value="Completed">Completed</option>
                        </select>
                        <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" size={14} />
                    </div>

                    {hasActiveFilter && (
                        <button
                            type="button"
                            onClick={() => { setTeamFilter('All'); setStatusFilter('All'); }}
                            className="shrink-0 text-[10px] font-bold text-red-600 hover:bg-red-50 px-2 py-2 rounded-xl uppercase tracking-wider border border-red-100"
                        >
                            Clear
                        </button>
                    )}
                </div>

                {/* Chronological Fixture Groups */}
                <div className="space-y-4 pb-16">
                    {groupedList.length === 0 ? (
                        <div className="text-center py-10 bg-white rounded-3xl border border-dashed border-gray-200">
                            <Calendar size={40} className="mx-auto text-gray-300 mb-3" />
                            <h3 className="text-base font-bold text-gray-900">No Matches Found</h3>
                        </div>
                    ) : (
                        groupedList.map(({ dateKey, dateLabel, matches }) => (
                            <div key={dateKey}>
                                <div className="flex items-center gap-2.5 mb-2.5">
                                    <div className="flex items-center gap-1.5 bg-white border border-gray-100 rounded-xl px-2.5 py-1 shadow-sm shrink-0">
                                        <Calendar size={12} className="text-emerald-600" />
                                        <span className="text-xs font-black text-gray-700">{dateLabel}</span>
                                    </div>
                                    <div className="flex-1 h-px bg-gray-200" />
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2.5">
                                    {matches.map((match) => (
                                        <MatchCard
                                            key={match.MatchID}
                                            match={match}
                                            isSelected={selectedMatch?.MatchID === match.MatchID}
                                            onClick={() => setSelectedMatch(match)}
                                            teamLogoMap={teamLogoMap}
                                            iplYear={iplYear}
                                        />
                                    ))}
                                </div>
                            </div>
                        ))
                    )}
                </div>
            </div>

            <div className="hidden lg:block lg:w-1/2 xl:w-[54%] flex-shrink-0 sticky top-8 self-start pt-1">
                <MatchDetailPanel key={selectedMatch?.MatchID || 'empty'} match={selectedMatch} teamLogoMap={teamLogoMap} iplYear={iplYear} />
            </div>

            {selectedMatch && (
                <MatchDetailPanel
                    key={`modal-${selectedMatch.MatchID}`}
                    match={selectedMatch}
                    onClose={() => setSelectedMatch(null)}
                    isModal={true}
                    teamLogoMap={teamLogoMap}
                    iplYear={iplYear}
                />
            )}
        </div>
    );
};

const SquadsView = ({ teamLogoMap = {}, seasonId = null }) => {
    const [squads, setSquads] = useState({});
    const [loading, setLoading] = useState(true);
    const [selectedTeam, setSelectedTeam] = useState('All');
    const [squadError, setSquadError] = useState('');

    const fetchSquads = React.useCallback(async () => {
        setLoading(true);
        setSquadError('');
        try {
            const hasToken = typeof window !== 'undefined' && Boolean(window.localStorage?.getItem('token'));
            const data = await retryReadOperation(() => getSquads(seasonId && hasToken ? seasonId : null));
            setSquads(data || {});
        } catch (err) {
            console.error('Failed to load squads:', err);
            setSquadError(extractApiError(err, 'Failed to load IPL squads.').message);
        } finally {
            setLoading(false);
        }
    }, [seasonId]);

    useEffect(() => {
        fetchSquads();
    }, [fetchSquads]);

    if (loading) {
        return (
            <div className="flex flex-col items-center justify-center min-h-[40vh]">
                <Loader2 className="w-10 h-10 text-emerald-600 animate-spin mb-4" />
                <p className="text-gray-500 font-bold">Loading Franchise Squads...</p>
            </div>
        );
    }

    const teamKeys = Object.keys(squads).sort();

    return (
        <div className="w-full">
            <div className="flex overflow-x-auto gap-2 pb-2.5 mb-4 scrollbar-hide snap-x">
                <button
                    type="button"
                    onClick={() => setSelectedTeam('All')}
                    className={`px-3.5 py-2 rounded-full text-xs font-bold whitespace-nowrap transition-all border snap-start ${
                        selectedTeam === 'All'
                            ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                            : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                    }`}
                >
                    All Teams
                </button>
                {teamKeys.map(t => (
                    <button
                        key={t}
                        type="button"
                        onClick={() => setSelectedTeam(t)}
                        className={`px-3.5 py-2 rounded-full text-xs font-bold whitespace-nowrap transition-all border snap-start ${
                            selectedTeam === t
                                ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                                : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                        }`}
                    >
                        {t}
                    </button>
                ))}
            </div>

            {squadError ? (
                <PageErrorState
                    className="mb-6"
                    title="Could not load franchise squads"
                    message={squadError}
                    onRetry={fetchSquads}
                    retrying={loading}
                />
            ) : teamKeys.length === 0 ? (
                <EmptyState
                    icon={Users}
                    title="No franchise squads available yet"
                    description="Squad lists will appear once players are assigned or uploaded for this IPL year."
                />
            ) : null}

            <div className="space-y-6 pb-16">
                {teamKeys.filter(t => selectedTeam === 'All' || selectedTeam === t).map(teamCode => (
                    <div key={teamCode} className="bg-white rounded-2xl sm:rounded-3xl p-4 sm:p-6 shadow-sm border border-gray-100">
                        <div className="flex items-center gap-3 mb-4">
                            <div className="w-11 h-11 bg-gray-50 rounded-xl border border-gray-200 flex items-center justify-center font-black text-gray-400 text-sm overflow-hidden flex-shrink-0">
                                {teamLogoMap[teamCode] ? (
                                    <img src={teamLogoMap[teamCode]} alt={teamCode} className="w-full h-full object-contain p-1.5" />
                                ) : (
                                    teamCode
                                )}
                            </div>
                            <div>
                                <h3 className="text-lg font-black text-gray-900 leading-tight">{teamCode} Squad</h3>
                                <p className="text-xs text-gray-400 font-medium">{squads[teamCode].length} Players</p>
                            </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5">
                            {squads[teamCode].map(player => (
                                <div key={player._id} className="flex items-center gap-3 p-2.5 sm:p-3 rounded-xl bg-gray-50/80 border border-gray-100">
                                    <div className="w-10 h-10 rounded-full bg-white shadow-sm border border-gray-200 overflow-hidden flex-shrink-0">
                                        {player.image ? (
                                            <img src={player.image} alt={player.name} className="w-full h-full object-cover" />
                                        ) : (
                                            <Users className="w-full h-full p-2 text-gray-300" />
                                        )}
                                    </div>
                                    <div className="flex-1 min-w-0">
                                        <p className="font-bold text-gray-900 truncate text-sm">{player.name}</p>
                                        <span className="text-[9px] uppercase font-bold text-emerald-700 bg-emerald-100/60 border border-emerald-100 px-1.5 py-0.5 rounded tracking-wider">
                                            {player.role}
                                        </span>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
};

const PointsTableView = ({ teamLogoMap = {}, iplYear = null }) => {
    const teams = ['CSK', 'DC', 'GT', 'KKR', 'LSG', 'MI', 'PBKS', 'RCB', 'RR', 'SRH'];
    const heading = iplYear ? `IPL ${iplYear} Points Table` : 'IPL Points Table';

    return (
        <div className="w-full max-w-4xl pb-16">
            <div className="bg-white rounded-2xl sm:rounded-3xl shadow-sm border border-gray-100 overflow-hidden text-left">
                <div className="bg-gradient-to-r from-emerald-600 to-teal-700 p-4 sm:p-6 flex items-center justify-between gap-4 text-white">
                    <div>
                        <h2 className="text-lg sm:text-2xl font-black tracking-tight flex items-center gap-2">
                            <TableProperties size={20} className="text-emerald-200 shrink-0" />
                            {heading}
                        </h2>
                        <p className="text-emerald-100 text-xs sm:text-sm mt-0.5 font-medium">Official Tournament Standings</p>
                    </div>
                </div>

                <div className="p-0 overflow-x-auto scrollbar-hide">
                    <table className="w-full border-collapse min-w-[460px] text-left">
                        <thead>
                            <tr className="bg-gray-50 border-b border-gray-100 text-[10px] sm:text-[11px] uppercase tracking-wider text-gray-500 font-black">
                                <th className="p-2.5 sm:p-4 text-center w-12">Pos</th>
                                <th className="p-2.5 sm:p-4">Team</th>
                                <th className="p-2.5 sm:p-4 text-center w-12">P</th>
                                <th className="p-2.5 sm:p-4 text-center w-12">W</th>
                                <th className="p-2.5 sm:p-4 text-center w-12">L</th>
                                <th className="p-2.5 sm:p-4 text-center w-20">NRR</th>
                                <th className="p-2.5 sm:p-4 text-center w-16 text-emerald-600">Pts</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100 text-xs sm:text-sm">
                            {teams.map((team, index) => (
                                <tr key={team} className="hover:bg-gray-50/80 transition-colors">
                                    <td className="p-2.5 sm:p-3.5 text-center font-bold text-gray-400">{index + 1}</td>
                                    <td className="p-2.5 sm:p-3.5 font-black text-gray-800 flex items-center gap-2.5">
                                        <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-white border border-gray-200 flex items-center justify-center text-[10px] text-gray-500 shadow-sm overflow-hidden flex-shrink-0">
                                            {teamLogoMap[team] ? (
                                                <img src={teamLogoMap[team]} alt={team} className="w-full h-full object-contain p-0.5" />
                                            ) : (
                                                team
                                            )}
                                        </div>
                                        {team}
                                    </td>
                                    <td className="p-2.5 sm:p-3.5 text-center font-bold text-gray-600">0</td>
                                    <td className="p-2.5 sm:p-3.5 text-center font-bold text-gray-600">0</td>
                                    <td className="p-2.5 sm:p-3.5 text-center font-bold text-gray-600">0</td>
                                    <td className="p-2.5 sm:p-3.5 text-center font-bold text-gray-400">0.000</td>
                                    <td className="p-2.5 sm:p-3.5 text-center font-black text-emerald-600 text-sm sm:text-base">0</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>

                <div className="p-3 sm:p-4 bg-gray-50 border-t border-gray-100 flex flex-wrap gap-x-4 gap-y-1 text-[10px] sm:text-[11px] uppercase tracking-wider font-bold text-gray-400">
                    <p><span className="text-gray-600">P</span> = Played</p>
                    <p><span className="text-gray-600">W</span> = Won</p>
                    <p><span className="text-gray-600">L</span> = Lost</p>
                    <p><span className="text-gray-600">NRR</span> = Net Run Rate</p>
                    <p><span className="text-gray-600">Pts</span> = Points</p>
                </div>
            </div>
        </div>
    );
};

// --- MAIN PAGE ---
const MatchCentrePage = () => {
    const { user } = useAuth();
    const activeSeasonId = user?.seasonId || user?.tournamentId || null;
    const [schedule, setSchedule] = useState([]);
    const [scheduleMeta, setScheduleMeta] = useState(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [activeTab, setActiveTab] = useState('schedule');
    const [teamLogoMap, setTeamLogoMap] = useState({});

    const fetchInitialData = React.useCallback(async () => {
        setLoading(true);
        setLoadError('');
        try {
            const hasToken = typeof window !== 'undefined' && Boolean(window.localStorage?.getItem('token'));
            const [scheduleResult, teamsData] = await Promise.all([
                retryReadOperation(() =>
                    activeSeasonId && hasToken
                        ? getSeasonSchedule(activeSeasonId)
                        : getSchedule(activeSeasonId ? { seasonId: activeSeasonId } : {})
                ),
                getTeams(activeSeasonId).catch(() => [])
            ]);

            if (Array.isArray(scheduleResult)) {
                setSchedule(scheduleResult);
                setScheduleMeta(null);
            } else {
                setSchedule(Array.isArray(scheduleResult?.fixtures) ? scheduleResult.fixtures : []);
                setScheduleMeta({
                    iplYear: scheduleResult?.iplYear ?? scheduleResult?.seasonYear ?? null,
                    seasonYear: scheduleResult?.seasonYear ?? null,
                    fixtureSource: scheduleResult?.fixtureSource ?? null,
                    seasonName: scheduleResult?.seasonName ?? null
                });
            }

            const logoMap = {};
            if (Array.isArray(teamsData)) {
                teamsData.forEach(team => {
                    if (team.logo) logoMap[team.code || team.id] = team.logo;
                });
            }
            setTeamLogoMap(logoMap);
        } catch (error) {
            console.error('Failed to fetch match centre data', error);
            setLoadError(extractApiError(error, 'Failed to load match schedule.').message);
        } finally {
            setLoading(false);
        }
    }, [activeSeasonId]);

    useEffect(() => {
        fetchInitialData();
    }, [fetchInitialData]);

    const iplYear = useMemo(
        () => resolveScheduleIplYear(scheduleMeta, schedule),
        [scheduleMeta, schedule]
    );

    const allTeams = useMemo(
        () => [...new Set(schedule.flatMap(m => [m.Team1Code, m.Team2Code]).filter(Boolean))].sort(),
        [schedule]
    );

    if (loading) {
        return (
            <div className="flex flex-col items-center justify-center min-h-[60vh]">
                <Loader2 className="w-10 h-10 text-emerald-600 animate-spin mb-3" />
                <p className="text-gray-500 font-bold text-sm">Loading Match Centre...</p>
            </div>
        );
    }

    if (loadError && schedule.length === 0) {
        return (
            <div className="max-w-3xl mx-auto p-6">
                <PageErrorState
                    title="Failed to load Match Centre"
                    message={loadError}
                    onRetry={fetchInitialData}
                    retrying={loading}
                />
            </div>
        );
    }

    return (
        <div className="max-w-7xl mx-auto px-1 sm:px-4 lg:px-6 py-2 sm:py-6 animate-in fade-in duration-300 w-full">
            {/* Header Area */}
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-3 sm:gap-5 mb-4 sm:mb-7">
                <div className="flex items-center gap-3">
                    <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-xl sm:rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-700 flex items-center justify-center shadow-md shadow-emerald-500/20 shrink-0">
                        <Trophy className="w-5 h-5 sm:w-6 sm:h-6 text-white" strokeWidth={2.5} />
                    </div>
                    <div className="min-w-0">
                        <h1 className="text-xl sm:text-3xl font-black text-gray-900 tracking-tight leading-tight">Match Centre</h1>
                        <p className="text-[10px] sm:text-xs text-emerald-600 font-bold tracking-wider uppercase">
                            {iplYear ? `Tata IPL ${iplYear} Portal` : 'IPL Match Portal'}
                        </p>
                    </div>
                </div>

                <div className="flex p-1 bg-white border border-gray-200/80 rounded-2xl w-full md:w-auto shadow-sm">
                    {[
                        { id: 'schedule', label: 'Schedule', icon: Calendar },
                        { id: 'squads', label: 'Squads', icon: Users },
                        { id: 'table', label: 'Points Table', icon: LineChart }
                    ].map(tab => {
                        const Icon = tab.icon;
                        const isActive = activeTab === tab.id;
                        return (
                            <button
                                key={tab.id}
                                type="button"
                                onClick={() => setActiveTab(tab.id)}
                                className={`flex-1 md:w-32 flex items-center justify-center gap-1.5 py-2 rounded-xl font-bold text-xs sm:text-sm transition-all duration-200 ${
                                    isActive
                                        ? 'bg-emerald-50 text-emerald-700 shadow-sm border border-emerald-100/80'
                                        : 'text-gray-500 hover:bg-gray-50 hover:text-gray-900'
                                }`}
                            >
                                <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-emerald-600' : 'text-gray-400'}`} />
                                <span className="whitespace-nowrap">{tab.label}</span>
                            </button>
                        );
                    })}
                </div>
            </div>

            <div className="w-full">
                {activeTab === 'schedule' && (
                    <ScheduleView
                        schedule={schedule}
                        allTeams={allTeams}
                        teamLogoMap={teamLogoMap}
                        iplYear={iplYear}
                        fixtureSource={scheduleMeta?.fixtureSource || null}
                    />
                )}
                {activeTab === 'squads' && <SquadsView teamLogoMap={teamLogoMap} seasonId={activeSeasonId} />}
                {activeTab === 'table' && <PointsTableView teamLogoMap={teamLogoMap} iplYear={iplYear} />}
            </div>
        </div>
    );
};

export default MatchCentrePage;
