import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
    CalendarDays,
    Radio,
    RefreshCw,
    Play,
    Calculator,
    Save,
    AlertTriangle,
    CheckCircle2,
    ArrowLeft,
    Lock,
    Clock
} from 'lucide-react';
import { useAdminContext } from '../../components/admin/AdminContext';
import {
    getSchedule,
    getSeasonSchedule,
    getAdminSeasonDetail,
    getAdminMatchStatus,
    updateAdminSeasonMetadata,
    getFantasyMatches,
    getFantasyLiveStatus,
    triggerFantasyManualSync,
    triggerFantasyMatchSync,
    triggerFantasySumPoints
} from '../../services/api';
import StatCard from '../../components/admin/StatCard';
import StatusBadge from '../../components/admin/StatusBadge';
import DataTable from '../../components/admin/DataTable';
import ConfirmDialog from '../../components/admin/ConfirmDialog';
import EmptyState from '../../components/admin/EmptyState';
import LoadingState from '../../components/admin/LoadingState';
import { cn } from '../../lib/utils';

const toDateInput = (val) => {
    if (!val) return '';
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const MatchSchedulePage = () => {
    const { selectedParent, selectedSeason, selectedSeasonId, refreshContext } = useAdminContext();

    const [schedule, setSchedule] = useState([]);
    const [seasonDetail, setSeasonDetail] = useState(null);
    const [matchStatus, setMatchStatus] = useState(null);
    const [fantasyMatches, setFantasyMatches] = useState([]);
    const [liveSyncStatus, setLiveSyncStatus] = useState(null);

    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [feedback, setFeedback] = useState(null);
    const [fixtureSource, setFixtureSource] = useState('SHARED_IPL_SCHEDULE');
    const [leagueType, setLeagueType] = useState('IPL');

    // Directory Filters
    const [statusFilter, setStatusFilter] = useState('ALL');
    const [teamFilter, setTeamFilter] = useState('ALL');
    const [sortOrder, setSortOrder] = useState('ASC');

    // Season Milestone Schedule Form
    const [milestones, setMilestones] = useState({
        retentionStartAt: '',
        retentionEndAt: '',
        auctionStartAt: '',
        auctionEndAt: '',
        tournamentStartAt: '',
        tournamentEndAt: ''
    });
    const [savingSchedule, setSavingSchedule] = useState(false);

    // Migrated Sync Tools State
    const [selectedManualMatchId, setSelectedManualMatchId] = useState('');
    const [confirmSyncAction, setConfirmSyncAction] = useState(null); // 'MANUAL_POLL' | 'SYNC_MATCH' | 'SUM_LEGACY_POINTS'
    const [syncBusy, setSyncBusy] = useState(false);

    const activeSeason = seasonDetail || selectedSeason;
    const seasonNumber = Number(activeSeason?.seasonNumber ?? activeSeason?.season ?? 1);
    const isLegacySeasonOne = Boolean(activeSeason?.usesLegacyCollections || activeSeason?.isDefaultLegacy);
    const canRunLegacyScripts = Boolean(selectedSeasonId && isLegacySeasonOne);
    const isEndedOrClosed =
        activeSeason?.status === 'CLOSED' ||
        activeSeason?.status === 'ARCHIVED' ||
        activeSeason?.seasonPhase === 'SEASON_ENDED';

    const loadScheduleWorkspace = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const [schedRes, fMatchesRes, liveStatusRes, detailRes, statusRes] = await Promise.all([
                selectedSeasonId ? getSeasonSchedule(selectedSeasonId) : getSchedule(),
                getFantasyMatches().catch(() => []),
                getFantasyLiveStatus().catch(() => null),
                selectedSeasonId ? getAdminSeasonDetail(selectedSeasonId) : Promise.resolve(null),
                selectedSeasonId ? getAdminMatchStatus(selectedSeasonId).catch(() => null) : Promise.resolve(null)
            ]);

            if (Array.isArray(schedRes)) {
                setSchedule(schedRes);
                setFixtureSource('SHARED_IPL_SCHEDULE');
                setLeagueType('IPL');
            } else {
                setSchedule(Array.isArray(schedRes?.fixtures) ? schedRes.fixtures : []);
                setFixtureSource(schedRes?.fixtureSource || 'SHARED_IPL_SCHEDULE');
                setLeagueType(schedRes?.leagueType || 'IPL');
            }
            const fmList = Array.isArray(fMatchesRes) ? fMatchesRes : [];
            setFantasyMatches(fmList);
            if (!selectedManualMatchId && fmList.length > 0) {
                const target = fmList.find((m) => m.status !== 'Completed') || fmList[fmList.length - 1];
                if (target) setSelectedManualMatchId(String(target.matchId));
            }
            setLiveSyncStatus(liveStatusRes);
            const sDoc = detailRes?.season || detailRes?.tournament || null;
            setSeasonDetail(sDoc);
            setMatchStatus(statusRes?.matchStatus || null);

            if (sDoc?.schedules) {
                setMilestones({
                    retentionStartAt: toDateInput(sDoc.schedules.retentionStartAt),
                    retentionEndAt: toDateInput(sDoc.schedules.retentionEndAt),
                    auctionStartAt: toDateInput(sDoc.schedules.auctionStartAt),
                    auctionEndAt: toDateInput(sDoc.schedules.auctionEndAt),
                    tournamentStartAt: toDateInput(sDoc.schedules.tournamentStartAt),
                    tournamentEndAt: toDateInput(sDoc.schedules.tournamentEndAt)
                });
            }
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Failed to load matches & schedule data.');
        } finally {
            setLoading(false);
        }
    }, [selectedSeasonId, selectedManualMatchId]);

    useEffect(() => {
        setStatusFilter('ALL');
        setTeamFilter('ALL');
        loadScheduleWorkspace();
    }, [loadScheduleWorkspace]);

    const statusOptions = useMemo(() => {
        const vals = Array.from(new Set(schedule.map((m) => m.MatchStatus).filter(Boolean))).sort();
        return vals;
    }, [schedule]);

    const teamOptions = useMemo(() => {
        const codes = new Set();
        for (const m of schedule) {
            if (m.Team1Code) codes.add(m.Team1Code);
            if (m.Team2Code) codes.add(m.Team2Code);
        }
        return Array.from(codes).sort();
    }, [schedule]);

    const filteredSchedule = useMemo(() => {
        const filtered = schedule.filter((m) => {
            if (statusFilter !== 'ALL' && String(m.MatchStatus || '').toUpperCase() !== statusFilter.toUpperCase()) {
                return false;
            }
            if (teamFilter !== 'ALL' && m.Team1Code !== teamFilter && m.Team2Code !== teamFilter) {
                return false;
            }
            return true;
        });
        return filtered.sort((a, b) => {
            const cmp = Number(a.MatchID || 0) - Number(b.MatchID || 0);
            return sortOrder === 'ASC' ? cmp : -cmp;
        });
    }, [schedule, statusFilter, teamFilter, sortOrder]);

    const handleSaveMilestones = async (e) => {
        e.preventDefault();
        if (!selectedSeasonId || savingSchedule) return;
        setSavingSchedule(true);
        setFeedback(null);
        try {
            await updateAdminSeasonMetadata(selectedSeasonId, {
                schedules: {
                    retentionStartAt: milestones.retentionStartAt || null,
                    retentionEndAt: milestones.retentionEndAt || null,
                    auctionStartAt: milestones.auctionStartAt || null,
                    auctionEndAt: milestones.auctionEndAt || null,
                    tournamentStartAt: milestones.tournamentStartAt || null,
                    tournamentEndAt: milestones.tournamentEndAt || null
                },
                reason: 'Updated child season milestones from Matches & Schedule'
            });
            setFeedback({ success: true, message: 'Child season schedule dates saved.' });
            await Promise.all([loadScheduleWorkspace(), refreshContext(true)]);
        } catch (err) {
            setFeedback({
                success: false,
                message: err?.response?.data?.message || err?.message || 'Failed to update schedule dates.'
            });
        } finally {
            setSavingSchedule(false);
        }
    };

    const handleConfirmSync = async () => {
        if (syncBusy) return;
        setSyncBusy(true);
        setFeedback(null);
        try {
            if (confirmSyncAction === 'MANUAL_POLL') {
                const res = await triggerFantasyManualSync();
                setFeedback({
                    success: true,
                    message: res.isLive
                        ? `Live polling triggered for active match: ${res.matchName || 'Active IPL Fixture'}`
                        : `Schedule re-scanned (${res.activeMatches?.length || 0} tracked match job(s) today).`
                });
            } else if (confirmSyncAction === 'SYNC_MATCH') {
                if (!selectedManualMatchId) {
                    setFeedback({ success: false, message: 'Select a match ID before syncing.' });
                    setConfirmSyncAction(null);
                    setSyncBusy(false);
                    return;
                }
                const res = await triggerFantasyMatchSync(selectedManualMatchId, selectedSeasonId || null);
                setFeedback({
                    success: true,
                    message: res.message || `Synced manual points for match ${selectedManualMatchId}.`
                });
            } else if (confirmSyncAction === 'SUM_LEGACY_POINTS') {
                const res = await triggerFantasySumPoints(selectedSeasonId || null);
                setFeedback({
                    success: true,
                    message: res.message || 'Successfully re-aggregated Season 1 player per-match points.'
                });
            }
            setConfirmSyncAction(null);
            await loadScheduleWorkspace();
        } catch (err) {
            setFeedback({
                success: false,
                message: err?.response?.data?.message || err?.message || 'Match synchronization command failed.'
            });
            setConfirmSyncAction(null);
        } finally {
            setSyncBusy(false);
        }
    };

    const scheduleColumns = [
        {
            key: 'MatchID',
            label: '#',
            render: (row) => <span className="font-bold text-slate-300 tabular-nums">#{row.MatchID}</span>
        },
        {
            key: 'MatchDate',
            label: 'Date & Time',
            render: (row) => (
                <div>
                    <p className="text-xs font-semibold text-white">{row.MatchDate || 'TBA'}</p>
                    <p className="text-[11px] text-slate-400">{row.MatchTime ? `${row.MatchTime} IST` : ''}</p>
                </div>
            )
        },
        {
            key: 'MatchName',
            label: 'Fixture',
            render: (row) => (
                <div>
                    <p className="text-xs font-bold text-white">
                        {row.Team1Code || '?'} vs {row.Team2Code || '?'}
                    </p>
                    <p className="text-[11px] text-slate-400">{row.MatchName}</p>
                </div>
            )
        },
        {
            key: 'Ground',
            label: 'Venue',
            render: (row) => (
                <div>
                    <p className="text-xs text-slate-200">{row.Ground || 'TBA'}</p>
                    <p className="text-[11px] text-slate-400">{row.City || ''}</p>
                </div>
            )
        },
        {
            key: 'MatchStatus',
            label: 'Status',
            render: (row) => {
                const upper = String(row.MatchStatus || 'UPCOMING').toUpperCase();
                const variant = upper.includes('LIVE')
                    ? 'gold'
                    : upper.includes('COMPLET') || upper.includes('FINISHED')
                    ? 'green'
                    : 'blue';
                return <StatusBadge label={row.MatchStatus || 'Upcoming'} variant={variant} pulse={variant === 'gold'} />;
            }
        }
    ];

    if (loading && schedule.length === 0 && !seasonDetail) {
        return <LoadingState label="Loading IPL schedule & telemetry..." />;
    }

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                        {selectedParent?.name && <StatusBadge label={selectedParent.name} variant="blue" />}
                        {selectedSeason && (
                            <StatusBadge label={activeSeason?.seasonName || `Season ${seasonNumber}`} variant="green" />
                        )}
                        {matchStatus?.effectiveStatusKey && (
                            <StatusBadge
                                label={`Live Signal: ${matchStatus.effectiveStatusLabel || matchStatus.effectiveStatusKey}`}
                                variant={matchStatus.isLiveNow ? 'gold' : 'neutral'}
                                pulse={Boolean(matchStatus.isLiveNow)}
                            />
                        )}
                    </div>
                    <h2 className="text-xl font-bold text-white tracking-tight">Matches, Schedule &amp; Live Points Sync</h2>
                    <p className="text-xs text-slate-400">
                        Inspect IPL fixtures, configure child season schedule milestones, review automatic match telemetry, and run points synchronization.
                    </p>
                </div>

                <button
                    type="button"
                    onClick={loadScheduleWorkspace}
                    disabled={loading}
                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-200"
                >
                    <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                    <span>Refresh</span>
                </button>
            </div>

            {error && (
                <div className="p-4 rounded-xl bg-red-500/15 border border-red-500/30 text-red-200 text-xs font-semibold flex items-center gap-2">
                    <AlertTriangle size={16} />
                    <span>{error}</span>
                </div>
            )}

            {feedback && (
                <div
                    className={cn(
                        'p-4 rounded-xl border text-xs font-semibold flex items-center gap-2',
                        feedback.success
                            ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-200'
                            : 'bg-red-500/15 border-red-500/30 text-red-200'
                    )}
                >
                    {feedback.success ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
                    <span>{feedback.message}</span>
                </div>
            )}

            {/* KPI Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <StatCard
                    label="IPL Fixtures Loaded"
                    value={schedule.length}
                    subtext={
                        schedule.length === 0
                            ? 'IPL schedule coming soon (awaiting official JSON upload)'
                            : fixtureSource === 'SHARED_IPL_SCHEDULE'
                            ? 'Shared real-world IPL fixtures catalog'
                            : 'Season IPL schedule fixtures'
                    }
                    icon={CalendarDays}
                    accent="blue"
                />
                <StatCard
                    label="Auto Match Telemetry"
                    value={matchStatus?.effectiveStatusLabel || (matchStatus?.isLiveNow ? 'Live Match' : 'Idle')}
                    subtext={matchStatus?.currentMatch?.matchName || matchStatus?.source || 'External API & season dates'}
                    icon={Radio}
                    accent={matchStatus?.isLiveNow ? 'gold' : 'green'}
                />
                <StatCard
                    label="Live Poller State"
                    value={liveSyncStatus?.isLive ? 'Polling LIVE' : 'Standby'}
                    subtext={
                        liveSyncStatus?.matchName
                            ? `Active: ${liveSyncStatus.matchName}`
                            : `${liveSyncStatus?.activeMatches?.length || 0} scheduled job(s) today`
                    }
                    icon={Clock}
                    accent={liveSyncStatus?.isLive ? 'gold' : 'neutral'}
                />
                <StatCard
                    label="Synced Match Feed"
                    value={fantasyMatches.length}
                    subtext="Available manual sync match IDs"
                    icon={Calculator}
                    accent="green"
                />
            </div>

            {/* Season Milestones Editor */}
            {!selectedSeasonId ? (
                <EmptyState
                    icon={CalendarDays}
                    title="Select a Child Season for Schedule Milestones"
                    description="Pick a Parent Tournament and Child Season above to edit that season's milestone window dates."
                    action={
                        <Link
                            to="/admin/tournaments"
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-admin-green text-slate-950 text-xs font-bold"
                        >
                            <ArrowLeft size={14} /> Browse Tournaments
                        </Link>
                    }
                />
            ) : (
                <form
                    onSubmit={handleSaveMilestones}
                    className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 space-y-4"
                >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <h3 className="text-base font-bold text-white">
                                Season Schedule Windows ({activeSeason?.seasonName || `Season ${seasonNumber}`})
                            </h3>
                            <p className="text-xs text-slate-400">
                                Stored strictly on this child season document without affecting sibling seasons or parent tournaments.
                            </p>
                        </div>
                        {isEndedOrClosed && (
                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                                <Lock size={14} /> Closed / Read-Only
                            </span>
                        )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                        {[
                            { key: 'retentionStartAt', label: 'Retention Window Start' },
                            { key: 'retentionEndAt', label: 'Retention Window End' },
                            { key: 'auctionStartAt', label: 'Auction Start Time' },
                            { key: 'auctionEndAt', label: 'Auction End Time' },
                            { key: 'tournamentStartAt', label: 'Tournament Kickoff' },
                            { key: 'tournamentEndAt', label: 'Tournament Finale' }
                        ].map((field) => (
                            <label key={field.key} className="block space-y-1.5">
                                <span className="text-[11px] font-semibold text-slate-400">{field.label}</span>
                                <input
                                    type="datetime-local"
                                    value={milestones[field.key]}
                                    disabled={isEndedOrClosed || savingSchedule}
                                    onChange={(e) => setMilestones((prev) => ({ ...prev, [field.key]: e.target.value }))}
                                    className="w-full px-3 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white focus:outline-none focus:border-admin-green/60 disabled:opacity-50"
                                />
                            </label>
                        ))}
                    </div>

                    <div className="flex justify-end">
                        <button
                            type="submit"
                            disabled={isEndedOrClosed || savingSchedule}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-admin-green hover:bg-emerald-400 disabled:opacity-40 text-slate-950 text-xs font-bold transition-colors"
                        >
                            <Save size={14} />
                            <span>{savingSchedule ? 'Saving...' : 'Save Season Milestones'}</span>
                        </button>
                    </div>
                </form>
            )}

            {/* Migrated Fantasy Points & Match Sync Operations */}
            <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 space-y-4">
                <div>
                    <div className="flex flex-wrap items-center gap-2 mb-1">
                        <h3 className="text-base font-bold text-white">External Points Polling &amp; Match Sync Tools</h3>
                        <StatusBadge label="Protected Admin Sync" variant="blue" />
                    </div>
                    <p className="text-xs text-slate-400">
                        Live Polling updates Season 1, active Season 2+ editions, and Dream11 isolated fantasy records. The two manual scripts below apply specifically to legacy Season 1 Player documents; for Season 2+ use Finalize Week in Points &amp; Leaderboard.
                    </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="bg-admin-navy/80 border border-white/10 rounded-xl p-4 flex flex-col justify-between gap-3">
                        <div>
                            <p className="text-xs font-bold text-white">1. Trigger Live Points Polling</p>
                            <p className="text-[11px] text-slate-400 mt-1">
                                Re-scans today&apos;s IPL match window and starts/resumes external live score sync.
                            </p>
                        </div>
                        <button
                            type="button"
                            onClick={() => setConfirmSyncAction('MANUAL_POLL')}
                            disabled={syncBusy}
                            className="inline-flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-bold transition-colors"
                        >
                            <Play size={14} />
                            <span>Scan &amp; Trigger Live Sync</span>
                        </button>
                    </div>

                    <div className="bg-admin-navy/80 border border-white/10 rounded-xl p-4 flex flex-col justify-between gap-3">
                        <div className="space-y-2">
                            <div className="flex items-center justify-between gap-2">
                                <p className="text-xs font-bold text-white">2. Force Sync Match (Legacy S1)</p>
                                {!canRunLegacyScripts && selectedSeasonId && (
                                    <StatusBadge label="Legacy S1 Only" variant="gold" />
                                )}
                            </div>
                            <select
                                value={selectedManualMatchId}
                                disabled={!canRunLegacyScripts}
                                onChange={(e) => setSelectedManualMatchId(e.target.value)}
                                className="w-full px-3 py-2 rounded-xl bg-admin-card border border-white/10 text-xs text-white focus:outline-none focus:border-admin-green/60 disabled:opacity-50"
                            >
                                {fantasyMatches.length === 0 ? (
                                    <option value="">No fantasy match feed loaded</option>
                                ) : (
                                    fantasyMatches.map((m) => (
                                        <option key={m.matchId} value={m.matchId}>
                                            {m.matchId} — {m.team1} vs {m.team2} ({m.status})
                                        </option>
                                    ))
                                )}
                            </select>
                            {!canRunLegacyScripts && selectedSeasonId && (
                                <p className="text-[11px] text-amber-300/90">
                                    Disabled for isolated Season {seasonNumber}. Use Finalize Week in Points &amp; Leaderboard.
                                </p>
                            )}
                        </div>
                        <button
                            type="button"
                            onClick={() => setConfirmSyncAction('SYNC_MATCH')}
                            disabled={syncBusy || !selectedManualMatchId || !canRunLegacyScripts}
                            className="inline-flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-white text-xs font-bold transition-colors"
                        >
                            <RefreshCw size={14} />
                            <span>Sync Match {selectedManualMatchId || ''}</span>
                        </button>
                    </div>

                    <div className="bg-admin-navy/80 border border-white/10 rounded-xl p-4 flex flex-col justify-between gap-3">
                        <div>
                            <div className="flex items-center justify-between gap-2">
                                <p className="text-xs font-bold text-white">3. Sum Per-Match Totals (Legacy S1)</p>
                                {!canRunLegacyScripts && selectedSeasonId && (
                                    <StatusBadge label="Legacy S1 Only" variant="gold" />
                                )}
                            </div>
                            <p className="text-[11px] text-slate-400 mt-1">
                                Re-aggregates <code className="text-slate-200">perMatchPoints</code> into raw <code className="text-slate-200">Player.points</code>.
                            </p>
                            {!canRunLegacyScripts && selectedSeasonId && (
                                <p className="text-[11px] text-amber-300/90 mt-1">
                                    Disabled for isolated Season {seasonNumber} to protect Season 1 Player records.
                                </p>
                            )}
                        </div>
                        <button
                            type="button"
                            onClick={() => setConfirmSyncAction('SUM_LEGACY_POINTS')}
                            disabled={syncBusy || !canRunLegacyScripts}
                            className="inline-flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-admin-green hover:bg-emerald-400 disabled:opacity-40 text-slate-950 text-xs font-bold transition-colors"
                        >
                            <Calculator size={14} />
                            <span>Aggregate Legacy Totals</span>
                        </button>
                    </div>
                </div>
            </div>

            {/* IPL Match Directory */}
            <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <h3 className="text-base font-bold text-white">IPL Match Schedule Directory</h3>
                        <p className="text-xs text-slate-400">
                            Showing {filteredSchedule.length} of {schedule.length} scheduled fixtures.
                        </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        <select
                            value={statusFilter}
                            onChange={(e) => setStatusFilter(e.target.value)}
                            className="bg-admin-navy border border-white/10 rounded-xl px-3 py-1.5 text-xs text-white"
                        >
                            <option value="ALL">All Statuses</option>
                            {statusOptions.map((st) => (
                                <option key={st} value={st}>
                                    {st}
                                </option>
                            ))}
                        </select>
                        <select
                            value={teamFilter}
                            onChange={(e) => setTeamFilter(e.target.value)}
                            className="bg-admin-navy border border-white/10 rounded-xl px-3 py-1.5 text-xs text-white"
                        >
                            <option value="ALL">All IPL Franchises</option>
                            {teamOptions.map((t) => (
                                <option key={t} value={t}>
                                    {t}
                                </option>
                            ))}
                        </select>
                        <select
                            value={sortOrder}
                            onChange={(e) => setSortOrder(e.target.value)}
                            className="bg-admin-navy border border-white/10 rounded-xl px-3 py-1.5 text-xs text-white"
                        >
                            <option value="ASC">Earliest Match First</option>
                            <option value="DESC">Latest Match First</option>
                        </select>
                    </div>
                </div>

                <DataTable
                    columns={scheduleColumns}
                    data={filteredSchedule}
                    keyField="MatchID"
                    searchable
                    searchPlaceholder="Search match name, team, venue, or city..."
                    searchKeys={['MatchName', 'Team1Code', 'Team2Code', 'Ground', 'City', 'MatchDate']}
                    loading={loading}
                    emptyTitle={schedule.length === 0 ? 'IPL schedule coming soon.' : 'No Matches Found'}
                    emptyDescription={
                        schedule.length === 0
                            ? 'Official IPL match schedule JSON has not been imported yet.'
                            : 'No IPL schedule fixtures match your current filters.'
                    }
                />
            </div>

            <ConfirmDialog
                open={Boolean(confirmSyncAction)}
                variant={confirmSyncAction === 'MANUAL_POLL' ? 'green' : 'gold'}
                title={
                    confirmSyncAction === 'MANUAL_POLL'
                        ? 'Trigger Live Match Polling?'
                        : confirmSyncAction === 'SYNC_MATCH'
                        ? `Sync Match #${selectedManualMatchId}?`
                        : 'Re-Aggregate Legacy Per-Match Points?'
                }
                description={
                    confirmSyncAction === 'MANUAL_POLL'
                        ? 'Re-scans today’s IPL schedule and activates live external polling jobs if any fixture is currently active.'
                        : confirmSyncAction === 'SYNC_MATCH'
                        ? `Fetches external points for Match #${selectedManualMatchId} and updates legacy Season 1 Player records.`
                        : 'Sums saved perMatchPoints across legacy Season 1 Player documents.'
                }
                confirmLabel="Confirm & Execute"
                loading={syncBusy}
                onConfirm={handleConfirmSync}
                onCancel={() => setConfirmSyncAction(null)}
            />
        </div>
    );
};

export default MatchSchedulePage;
