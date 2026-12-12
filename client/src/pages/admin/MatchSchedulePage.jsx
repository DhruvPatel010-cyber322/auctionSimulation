import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
    CalendarDays,
    RefreshCw,
    Play,
    Calculator,
    Save,
    AlertTriangle,
    CheckCircle2,
    ArrowLeft,
    Lock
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
import PageHeader from '../../components/admin/PageHeader';
import StatusBadge from '../../components/admin/StatusBadge';
import DataTable from '../../components/admin/DataTable';
import Tabs from '../../components/admin/Tabs';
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
    const { selectedSeason, selectedSeasonId, refreshContext } = useAdminContext();

    const [schedule, setSchedule] = useState([]);
    const [seasonDetail, setSeasonDetail] = useState(null);
    const [matchStatus, setMatchStatus] = useState(null);
    const [fantasyMatches, setFantasyMatches] = useState([]);
    const [liveSyncStatus, setLiveSyncStatus] = useState(null);

    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [feedback, setFeedback] = useState(null);
    const [activeTab, setActiveTab] = useState('FIXTURES');

    const [statusFilter, setStatusFilter] = useState('ALL');
    const [teamFilter, setTeamFilter] = useState('ALL');
    const [sortOrder, setSortOrder] = useState('ASC');

    const [milestones, setMilestones] = useState({
        retentionStartAt: '',
        retentionEndAt: '',
        auctionStartAt: '',
        auctionEndAt: '',
        tournamentStartAt: '',
        tournamentEndAt: ''
    });
    const [savingSchedule, setSavingSchedule] = useState(false);

    const [selectedManualMatchId, setSelectedManualMatchId] = useState('');
    const [confirmSyncAction, setConfirmSyncAction] = useState(null);
    const [syncBusy, setSyncBusy] = useState(false);

    const activeSeason = seasonDetail || selectedSeason;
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
            } else {
                setSchedule(Array.isArray(schedRes?.fixtures) ? schedRes.fixtures : []);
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
        const t = setTimeout(() => {
            setStatusFilter('ALL');
            setTeamFilter('ALL');
        }, 0);
        loadScheduleWorkspace();
        return () => clearTimeout(t);
    }, [loadScheduleWorkspace]);

    const statusOptions = useMemo(
        () => Array.from(new Set(schedule.map((m) => m.MatchStatus).filter(Boolean))).sort(),
        [schedule]
    );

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
            setFeedback({ success: true, message: 'Season schedule milestone dates saved.' });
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
                    message: res.message || 'Re-aggregated Season 1 player per-match points.'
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
            key: 'MatchDate',
            label: 'Date & Time',
            render: (row) => (
                <div>
                    <p className="font-medium text-[#111827]">{row.MatchDate || 'TBA'}</p>
                    <p className="text-xs text-[#64748B]">{row.MatchTime ? `${row.MatchTime} IST` : ''}</p>
                </div>
            )
        },
        {
            key: 'MatchName',
            label: 'Teams',
            render: (row) => (
                <div>
                    <p className="font-semibold text-[#111827]">
                        {row.Team1Code || '?'} vs {row.Team2Code || '?'}
                    </p>
                    <p className="text-xs text-[#64748B]">#{row.MatchID} · {row.MatchName}</p>
                </div>
            )
        },
        {
            key: 'Ground',
            label: 'Venue',
            render: (row) => (
                <div>
                    <p className="text-sm text-[#111827]">{row.Ground || 'TBA'}</p>
                    <p className="text-xs text-[#64748B]">{row.City || ''}</p>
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
        return <LoadingState label="Loading IPL schedule..." />;
    }

    const tabs = [
        { id: 'FIXTURES', label: 'IPL Schedule', count: schedule.length },
        { id: 'MILESTONES_SYNC', label: 'Season Dates & Live Sync' }
    ];

    const inputClass =
        'w-full px-3 py-2 rounded-lg bg-white border border-[#E2E8F0] text-sm text-[#111827] focus:outline-none focus:border-[#059669] disabled:bg-slate-50 disabled:text-[#64748B]';

    return (
        <div className="space-y-6">
            <PageHeader
                title="Match Schedule"
                description={
                    liveSyncStatus?.isLive
                        ? `Live polling active (${liveSyncStatus.matchName || 'Match'})`
                        : `${schedule.length} IPL fixtures loaded · Poller standby`
                }
                badge={
                    matchStatus?.effectiveStatusKey && (
                        <StatusBadge
                            label={matchStatus.effectiveStatusLabel || matchStatus.effectiveStatusKey}
                            variant={matchStatus.isLiveNow ? 'gold' : 'neutral'}
                            pulse={Boolean(matchStatus.isLiveNow)}
                        />
                    )
                }
                actions={
                    <button
                        type="button"
                        onClick={loadScheduleWorkspace}
                        disabled={loading}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-sm font-medium text-[#111827]"
                    >
                        <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                        <span>Refresh</span>
                    </button>
                }
            />

            {error && (
                <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-[#DC2626] text-xs font-medium flex items-center gap-2">
                    <AlertTriangle size={15} />
                    <span>{error}</span>
                </div>
            )}

            {feedback && (
                <div
                    className={cn(
                        'p-4 rounded-lg border text-xs font-medium flex items-center gap-2',
                        feedback.success
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-red-50 border-red-200 text-[#DC2626]'
                    )}
                >
                    {feedback.success ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
                    <span>{feedback.message}</span>
                </div>
            )}

            <Tabs tabs={tabs} activeTab={activeTab} onChange={setActiveTab} />

            {activeTab === 'FIXTURES' && (
                <DataTable
                    columns={scheduleColumns}
                    data={filteredSchedule}
                    keyField="MatchID"
                    searchable
                    searchPlaceholder="Search match, team, or venue..."
                    searchKeys={['MatchName', 'Team1Code', 'Team2Code', 'Ground', 'City', 'MatchDate']}
                    loading={loading}
                    headerActions={
                        <div className="flex flex-wrap items-center gap-2">
                            <select
                                value={statusFilter}
                                onChange={(e) => setStatusFilter(e.target.value)}
                                className="h-9 px-2.5 rounded-lg bg-white border border-[#E2E8F0] text-xs font-medium text-[#111827]"
                            >
                                <option value="ALL">All Statuses</option>
                                {statusOptions.map((st) => (
                                    <option key={st} value={st}>{st}</option>
                                ))}
                            </select>
                            <select
                                value={teamFilter}
                                onChange={(e) => setTeamFilter(e.target.value)}
                                className="h-9 px-2.5 rounded-lg bg-white border border-[#E2E8F0] text-xs font-medium text-[#111827]"
                            >
                                <option value="ALL">All IPL Teams</option>
                                {teamOptions.map((t) => (
                                    <option key={t} value={t}>{t}</option>
                                ))}
                            </select>
                            <select
                                value={sortOrder}
                                onChange={(e) => setSortOrder(e.target.value)}
                                className="h-9 px-2.5 rounded-lg bg-white border border-[#E2E8F0] text-xs font-medium text-[#111827]"
                            >
                                <option value="ASC">Earliest First</option>
                                <option value="DESC">Latest First</option>
                            </select>
                        </div>
                    }
                    emptyTitle={schedule.length === 0 ? 'IPL schedule coming soon.' : 'No Matches Found'}
                    emptyDescription={
                        schedule.length === 0
                            ? 'Official IPL match schedule JSON has not been imported yet.'
                            : 'No IPL fixtures match your filters.'
                    }
                />
            )}

            {activeTab === 'MILESTONES_SYNC' && (
                <div className="space-y-6">
                    {!selectedSeasonId ? (
                        <EmptyState
                            icon={CalendarDays}
                            title="Select a Season for Schedule Dates"
                            description="Select a tournament and season in the top header to edit milestone dates."
                            action={
                                <Link
                                    to="/admin/tournaments"
                                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#059669] text-white text-sm font-medium"
                                >
                                    <ArrowLeft size={14} /> Open Tournaments
                                </Link>
                            }
                        />
                    ) : (
                        <form
                            onSubmit={handleSaveMilestones}
                            className="bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-4"
                        >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                    <h3 className="text-base font-semibold text-[#111827]">Season Schedule Windows</h3>
                                    <p className="text-xs text-[#64748B] mt-0.5">
                                        Stored strictly on this child season without affecting other seasons.
                                    </p>
                                </div>
                                {isEndedOrClosed && (
                                    <span className="inline-flex items-center gap-1 text-xs font-medium text-[#D97706]">
                                        <Lock size={13} /> Read-Only Season
                                    </span>
                                )}
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                                {[
                                    { key: 'retentionStartAt', label: 'Retention Start' },
                                    { key: 'retentionEndAt', label: 'Retention End' },
                                    { key: 'auctionStartAt', label: 'Auction Start' },
                                    { key: 'auctionEndAt', label: 'Auction End' },
                                    { key: 'tournamentStartAt', label: 'Tournament Kickoff' },
                                    { key: 'tournamentEndAt', label: 'Tournament Finale' }
                                ].map((field) => (
                                    <label key={field.key} className="block space-y-1">
                                        <span className="text-xs font-medium text-[#64748B]">{field.label}</span>
                                        <input
                                            type="datetime-local"
                                            value={milestones[field.key]}
                                            disabled={isEndedOrClosed || savingSchedule}
                                            onChange={(e) => setMilestones((prev) => ({ ...prev, [field.key]: e.target.value }))}
                                            className={inputClass}
                                        />
                                    </label>
                                ))}
                            </div>

                            <div className="flex justify-end">
                                <button
                                    type="submit"
                                    disabled={isEndedOrClosed || savingSchedule}
                                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-40 text-white text-sm font-medium"
                                >
                                    <Save size={14} />
                                    <span>{savingSchedule ? 'Saving...' : 'Save Schedule Windows'}</span>
                                </button>
                            </div>
                        </form>
                    )}

                    <div className="bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-4">
                        <div>
                            <h3 className="text-base font-semibold text-[#111827]">Points Synchronization Controls</h3>
                            <p className="text-xs text-[#64748B] mt-0.5">
                                Trigger live match polling or run protected Legacy Season 1 scripts. Season 2+ uses Finalize Week in Points &amp; Leaderboard.
                            </p>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                            <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] flex flex-col justify-between gap-3">
                                <div>
                                    <p className="text-sm font-semibold text-[#111827]">Live Points Polling</p>
                                    <p className="text-xs text-[#64748B] mt-1">Re-scan today&apos;s IPL fixtures and trigger live score sync.</p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setConfirmSyncAction('MANUAL_POLL')}
                                    disabled={syncBusy}
                                    className="inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-40 text-white text-xs font-medium"
                                >
                                    <Play size={13} /> Trigger Live Sync
                                </button>
                            </div>

                            <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] flex flex-col justify-between gap-3">
                                <div className="space-y-2">
                                    <div className="flex items-center justify-between gap-2">
                                        <p className="text-sm font-semibold text-[#111827]">Sync Match (Legacy S1)</p>
                                        {!canRunLegacyScripts && selectedSeasonId && (
                                            <StatusBadge label="S1 Only" variant="neutral" />
                                        )}
                                    </div>
                                    <select
                                        value={selectedManualMatchId}
                                        disabled={!canRunLegacyScripts}
                                        onChange={(e) => setSelectedManualMatchId(e.target.value)}
                                        className="w-full px-2.5 py-2 rounded-lg bg-white border border-[#E2E8F0] text-xs text-[#111827] disabled:opacity-50"
                                    >
                                        {fantasyMatches.length === 0 ? (
                                            <option value="">No match feed loaded</option>
                                        ) : (
                                            fantasyMatches.map((m) => (
                                                <option key={m.matchId} value={m.matchId}>
                                                    {m.matchId} — {m.team1} vs {m.team2} ({m.status})
                                                </option>
                                            ))
                                        )}
                                    </select>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setConfirmSyncAction('SYNC_MATCH')}
                                    disabled={syncBusy || !selectedManualMatchId || !canRunLegacyScripts}
                                    className="inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-white hover:bg-slate-50 border border-[#E2E8F0] disabled:opacity-40 text-[#111827] text-xs font-medium"
                                >
                                    <RefreshCw size={13} /> Sync Match {selectedManualMatchId || ''}
                                </button>
                            </div>

                            <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] flex flex-col justify-between gap-3">
                                <div>
                                    <div className="flex items-center justify-between gap-2">
                                        <p className="text-sm font-semibold text-[#111827]">Sum Totals (Legacy S1)</p>
                                        {!canRunLegacyScripts && selectedSeasonId && (
                                            <StatusBadge label="S1 Only" variant="neutral" />
                                        )}
                                    </div>
                                    <p className="text-xs text-[#64748B] mt-1">Re-aggregate perMatchPoints on legacy Season 1 Player records.</p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setConfirmSyncAction('SUM_LEGACY_POINTS')}
                                    disabled={syncBusy || !canRunLegacyScripts}
                                    className="inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-white hover:bg-slate-50 border border-[#E2E8F0] disabled:opacity-40 text-[#111827] text-xs font-medium"
                                >
                                    <Calculator size={13} /> Aggregate Totals
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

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
                        ? 'Re-scans today’s IPL schedule and activates live external polling jobs if any fixture is active.'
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
