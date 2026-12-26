import React, { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import {
    ArrowLeft,
    ArrowRight,
    Edit2,
    Shield,
    AlertTriangle,
    CheckCircle2,
    Lock,
    RefreshCw,
    Check
} from 'lucide-react';
import {
    getAdminSeasonDetail,
    updateAdminSeasonPhase,
    updateAdminSeasonMetadata,
    postAdminSeasonAnnouncement,
    getAdminMatchStatus,
    endAdminSeason
} from '../services/api';
import { useSocket } from '../context/SocketContext';
import { useAdminContext } from '../components/admin/AdminContext';
import StatusBadge from '../components/admin/StatusBadge';
import Tabs from '../components/admin/Tabs';
import ConfirmDialog from '../components/admin/ConfirmDialog';
import EmptyState from '../components/admin/EmptyState';
import LoadingState from '../components/admin/LoadingState';
import AdminRetentionPanel from '../components/AdminRetentionPanel';
import SeasonPlayerPoolPanel from '../components/admin/SeasonPlayerPoolPanel';
import SeasonResetDangerZone from '../components/admin/SeasonResetDangerZone';
import EditTournamentModal from '../components/EditTournamentModal';
import {
    SEASON_PHASE_META,
    formatDateTimeInput,
    formatDisplayDate
} from '../utils/seasonStatus';
import { cn } from '../lib/utils';

const ORDERED_PHASES = [
    'NOT_STARTED',
    'RETENTION_STARTED',
    'RETENTION_ENDED',
    'AUCTION_STARTED',
    'AUCTION_ENDED',
    'TOURNAMENT_UPCOMING',
    'TOURNAMENT_IN_PROGRESS',
    'TOURNAMENT_COMPLETED',
    'SEASON_ENDED'
];

const ManageSeasonPage = () => {
    const { id: seasonId } = useParams();
    const navigate = useNavigate();
    const { socket } = useSocket();
    const { refreshContext } = useAdminContext();

    const [detail, setDetail] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [actionSuccess, setActionSuccess] = useState('');
    const [activeTab, setActiveTab] = useState('OVERVIEW');

    const [selectedNextPhase, setSelectedNextPhase] = useState('');
    const [phaseReason, setPhaseReason] = useState('');
    const [phaseSubmitting, setPhaseSubmitting] = useState(false);

    const [schedules, setSchedules] = useState({
        retentionStartAt: '',
        retentionEndAt: '',
        auctionStartAt: '',
        auctionEndAt: '',
        tournamentStartAt: '',
        tournamentEndAt: ''
    });
    const [savingSchedules, setSavingSchedules] = useState(false);

    const [announcementText, setAnnouncementText] = useState('');
    const [postingAnnouncement, setPostingAnnouncement] = useState(false);

    const [showEndConfirm, setShowEndConfirm] = useState(false);
    const [endReason, setEndReason] = useState('');
    const [endingSeason, setEndingSeason] = useState(false);

    const [showEditModal, setShowEditModal] = useState(false);
    const [refreshingMatchStatus, setRefreshingMatchStatus] = useState(false);

    const loadWorkspace = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const res = await getAdminSeasonDetail(seasonId);
            const rawSeason = res.season || res.tournament;
            const s = rawSeason
                ? {
                      ...rawSeason,
                      name: res.parentTournament?.name || rawSeason.seasonName || `Season ${rawSeason.seasonNumber || 1}`,
                      season: rawSeason.seasonNumber ?? rawSeason.season ?? 1
                  }
                : null;
            setDetail({
                ...res,
                tournament: s,
                previousTournament: res.previousSeason || null,
                nextTournament: res.nextSeason || null,
                siblingSeasons: res.siblingSeasons || []
            });

            setSchedules({
                retentionStartAt: formatDateTimeInput(s?.schedules?.retentionStartAt),
                retentionEndAt: formatDateTimeInput(s?.schedules?.retentionEndAt),
                auctionStartAt: formatDateTimeInput(s?.schedules?.auctionStartAt),
                auctionEndAt: formatDateTimeInput(s?.schedules?.auctionEndAt),
                tournamentStartAt: formatDateTimeInput(s?.schedules?.tournamentStartAt),
                tournamentEndAt: formatDateTimeInput(s?.schedules?.tournamentEndAt)
            });

            const firstAllowed = res.allowedNextPhases?.find((p) => p.phase !== 'SEASON_ENDED') || res.allowedNextPhases?.[0];
            setSelectedNextPhase(firstAllowed ? firstAllowed.phase : '');
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to load season workspace.');
        } finally {
            setLoading(false);
        }
    }, [seasonId]);

    useEffect(() => {
        loadWorkspace();
    }, [loadWorkspace]);

    useEffect(() => {
        if (!socket || !seasonId) return;
        socket.emit('season:join_admin_room', seasonId);

        const handleScopedRefresh = (payload) => {
            const incomingSeasonId = payload?.seasonId || payload?.tournamentId;
            if (!incomingSeasonId || String(incomingSeasonId) === String(seasonId)) {
                loadWorkspace();
            }
        };

        socket.on('season:phase_changed', handleScopedRefresh);
        socket.on('season:ended', handleScopedRefresh);
        socket.on('season:updated', handleScopedRefresh);
        socket.on('season:announcement', handleScopedRefresh);
        socket.on('season:reset', handleScopedRefresh);

        return () => {
            socket.off('season:phase_changed', handleScopedRefresh);
            socket.off('season:ended', handleScopedRefresh);
            socket.off('season:updated', handleScopedRefresh);
            socket.off('season:announcement', handleScopedRefresh);
            socket.off('season:reset', handleScopedRefresh);
        };
    }, [socket, seasonId, loadWorkspace]);

    const handlePhaseTransition = async (e) => {
        e.preventDefault();
        if (!selectedNextPhase) return;
        setError('');
        setActionSuccess('');
        setPhaseSubmitting(true);
        try {
            const res = await updateAdminSeasonPhase(seasonId, selectedNextPhase, phaseReason);
            setActionSuccess(res.message || 'Season phase updated.');
            setPhaseReason('');
            await loadWorkspace();
            await refreshContext(true);
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to update season phase.');
        } finally {
            setPhaseSubmitting(false);
        }
    };

    const handleSaveSchedules = async (e) => {
        e.preventDefault();
        setError('');
        setActionSuccess('');
        setSavingSchedules(true);
        try {
            await updateAdminSeasonMetadata(seasonId, {
                schedules: Object.fromEntries(
                    Object.entries(schedules).map(([k, v]) => [k, v ? new Date(v).toISOString() : null])
                ),
                reason: 'Updated season schedule dates'
            });
            setActionSuccess('Season schedule dates saved.');
            await loadWorkspace();
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to update schedule dates.');
        } finally {
            setSavingSchedules(false);
        }
    };

    const handlePostAnnouncement = async (e) => {
        e.preventDefault();
        if (!announcementText.trim()) return;
        setError('');
        setActionSuccess('');
        setPostingAnnouncement(true);
        try {
            await postAdminSeasonAnnouncement(seasonId, announcementText.trim());
            setAnnouncementText('');
            setActionSuccess('Season announcement published.');
            await loadWorkspace();
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to publish announcement.');
        } finally {
            setPostingAnnouncement(false);
        }
    };

    const handleRefreshMatchStatus = async () => {
        setRefreshingMatchStatus(true);
        try {
            const res = await getAdminMatchStatus(seasonId);
            setDetail((prev) => (prev ? { ...prev, autoMatchStatus: res.matchStatus } : prev));
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to check match status.');
        } finally {
            setRefreshingMatchStatus(false);
        }
    };

    const handleConfirmEndSeason = async () => {
        setError('');
        setActionSuccess('');
        setEndingSeason(true);
        try {
            const res = await endAdminSeason(seasonId, endReason);
            setShowEndConfirm(false);
            setEndReason('');
            setActionSuccess(res.message || 'Season ended and closed cleanly.');
            await loadWorkspace();
            await refreshContext(true);
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to end season.');
        } finally {
            setEndingSeason(false);
        }
    };

    if (loading) {
        return <LoadingState fullScreen label="Loading Season Workspace..." />;
    }

    if (!detail?.tournament) {
        return (
            <EmptyState
                icon={Shield}
                title="Season workspace unavailable"
                description={error || 'The requested season could not be found.'}
                action={
                    <div className="flex flex-wrap items-center justify-center gap-2">
                        <button
                            type="button"
                            onClick={loadWorkspace}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[#111827] text-sm font-medium"
                        >
                            <RefreshCw size={14} /> Retry
                        </button>
                        <Link
                            to="/admin/tournaments"
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#059669] text-white text-sm font-medium"
                        >
                            <ArrowLeft size={14} /> Back to Tournaments
                        </Link>
                    </div>
                }
            />
        );
    }

    const {
        parentTournament,
        tournament,
        previousTournament,
        nextTournament,
        siblingSeasons,
        allowedNextPhases,
        autoMatchStatus,
        closureReadiness
    } = detail;

    const effective = tournament.effectiveStatus || {};
    const storedPhase = tournament.seasonPhase || 'NOT_STARTED';
    const currentPhaseIdx = ORDERED_PHASES.indexOf(storedPhase);
    const isEndedOrClosed =
        tournament.status === 'CLOSED' ||
        tournament.status === 'ARCHIVED' ||
        storedPhase === 'SEASON_ENDED';
    const isSeasonTwoPlus = Number(tournament.season || 1) >= 2;

    const tabs = [
        { id: 'OVERVIEW', label: 'Lifecycle & Phase' },
        { id: 'PLAYERS', label: 'Season Player Pool' },
        { id: 'SCHEDULE', label: 'Schedules & Notices' },
        ...(isSeasonTwoPlus ? [{ id: 'RETENTION', label: 'Retention & RTM' }] : []),
        {
            id: 'HISTORY',
            label: 'Audit History',
            count: (tournament.phaseHistory?.length || 0) + (tournament.auditLog?.length || 0)
        }
    ];

    const inputClass =
        'w-full bg-white border border-[#E2E8F0] rounded-lg px-3 py-2 text-sm text-[#111827] focus:outline-none focus:border-[#059669] disabled:bg-slate-50 disabled:text-[#64748B]';
    const labelClass = 'block text-xs font-medium text-[#64748B] mb-1';

    return (
        <div className="space-y-6">
            {/* Compact Workspace Header */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-5 border-b border-[#E2E8F0]">
                <div className="flex items-start gap-3 min-w-0">
                    <Link
                        to={parentTournament?._id ? `/admin/tournaments/${parentTournament._id}/seasons` : '/admin/tournaments'}
                        className="p-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#64748B] hover:text-[#111827] shrink-0"
                        title="Back to Tournament Seasons"
                    >
                        <ArrowLeft size={16} />
                    </Link>
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                            <h2 className="text-xl font-semibold text-[#111827] truncate">
                                {tournament.seasonName || `Season ${tournament.seasonNumber || tournament.season || 1}`}
                            </h2>
                            <StatusBadge phase={effective.displayKey || storedPhase} pulse={Boolean(effective.isLive)} />
                            <StatusBadge lifecycle={tournament.status || 'OPEN'} />
                        </div>
                        <p className="text-xs text-[#64748B] mt-1 tabular-nums">
                            {parentTournament?.name} · Access Code: <span className="font-mono font-medium text-[#111827]">{tournament.accessCode}</span>
                            {tournament.endedAt && ` · Ended ${formatDisplayDate(tournament.endedAt)}`}
                        </p>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {previousTournament && (
                        <button
                            type="button"
                            onClick={() => navigate(`/admin/seasons/${previousTournament._id}`)}
                            className="px-3 py-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-xs font-medium text-[#111827] inline-flex items-center gap-1"
                        >
                            <ArrowLeft size={13} /> S{previousTournament.seasonNumber || previousTournament.season || 1}
                        </button>
                    )}
                    {nextTournament && (
                        <button
                            type="button"
                            onClick={() => navigate(`/admin/seasons/${nextTournament._id}`)}
                            className="px-3 py-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-xs font-medium text-[#111827] inline-flex items-center gap-1"
                        >
                            S{nextTournament.seasonNumber || nextTournament.season || 1} <ArrowRight size={13} />
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => setShowEditModal(true)}
                        className="px-3.5 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] text-white text-sm font-medium inline-flex items-center gap-1.5"
                    >
                        <Edit2 size={14} /> Edit Season
                    </button>
                </div>
            </div>

            {error && (
                <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-[#DC2626] text-xs font-medium flex items-start gap-2">
                    <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                    <span>{error}</span>
                </div>
            )}
            {actionSuccess && (
                <div className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium flex items-center gap-2">
                    <CheckCircle2 size={15} className="shrink-0" />
                    <span>{actionSuccess}</span>
                </div>
            )}

            <Tabs tabs={tabs} activeTab={activeTab} onChange={setActiveTab} />

            {activeTab === 'OVERVIEW' && (
                <div className="space-y-6">
                    {/* 3 Clean Status Summary Columns */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div className="bg-white p-5 rounded-lg border border-[#E2E8F0]">
                            <p className="text-xs font-medium text-[#64748B]">Admin Competition Phase</p>
                            <div className="mt-2">
                                <StatusBadge phase={effective.displayKey || storedPhase} pulse={Boolean(effective.isLive)} />
                            </div>
                            <p className="text-xs text-[#64748B] mt-2">
                                Mode: <span className="font-medium text-[#111827]">{tournament.selectionMode || 'USER_CHOICE'}</span>
                            </p>
                        </div>

                        <div className="bg-white p-5 rounded-lg border border-[#E2E8F0]">
                            <p className="text-xs font-medium text-[#64748B]">Lifecycle Enforcement</p>
                            <div className="mt-2">
                                <StatusBadge lifecycle={tournament.status || 'OPEN'} />
                            </div>
                            <p className="text-xs text-[#64748B] mt-2">
                                {isEndedOrClosed ? 'Historical records locked read-only.' : 'Active policy rules enforced.'}
                            </p>
                        </div>

                        <div className="bg-white p-5 rounded-lg border border-[#E2E8F0]">
                            <div className="flex items-center justify-between">
                                <p className="text-xs font-medium text-[#64748B]">Match Feed Telemetry</p>
                                <button
                                    type="button"
                                    onClick={handleRefreshMatchStatus}
                                    disabled={refreshingMatchStatus}
                                    className="text-xs font-medium text-[#059669] hover:text-[#047857] inline-flex items-center gap-1"
                                >
                                    <RefreshCw size={11} className={refreshingMatchStatus ? 'animate-spin' : ''} /> Sync
                                </button>
                            </div>
                            <div className="mt-2">
                                {autoMatchStatus?.available ? (
                                    <StatusBadge
                                        label={autoMatchStatus.derivedMatchStatus}
                                        variant={autoMatchStatus.derivedMatchStatus === 'TOURNAMENT LIVE' ? 'danger' : 'green'}
                                        pulse={autoMatchStatus.derivedMatchStatus === 'TOURNAMENT LIVE'}
                                    />
                                ) : (
                                    <StatusBadge label="Feed Unavailable" variant="neutral" />
                                )}
                            </div>
                            <p className="text-xs text-[#64748B] mt-2 tabular-nums">
                                {autoMatchStatus?.available
                                    ? `Live ${autoMatchStatus.counts?.live || 0} · Completed ${autoMatchStatus.counts?.completed || 0}`
                                    : 'No automatic status mutation applied'}
                            </p>
                        </div>
                    </div>

                    {/* Visual Phase Stepper */}
                    <div className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-3">
                        <h3 className="text-sm font-semibold text-[#111827]">Season Progression</h3>
                        <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 gap-2">
                            {ORDERED_PHASES.map((phaseKey, idx) => {
                                const isDone = currentPhaseIdx > idx;
                                const isCurrent = currentPhaseIdx === idx;
                                const meta = SEASON_PHASE_META[phaseKey];
                                return (
                                    <div
                                        key={phaseKey}
                                        className={cn(
                                            'p-2.5 rounded-lg border text-[11px]',
                                            isCurrent
                                                ? 'bg-emerald-50 border-[#059669] text-[#111827] font-semibold'
                                                : isDone
                                                ? 'bg-[#F8FAFC] border-emerald-200 text-emerald-700'
                                                : 'bg-white border-[#E2E8F0] text-[#64748B]'
                                        )}
                                    >
                                        <div className="flex items-center justify-between mb-1">
                                            <span className="text-[10px] font-medium tabular-nums">{idx + 1}</span>
                                            {isDone && <Check size={11} className="text-[#059669]" />}
                                        </div>
                                        <p className="leading-tight line-clamp-2">{meta?.label || phaseKey}</p>
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    {/* Phase Control & Closure Cards */}
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                        <div className="bg-white p-6 rounded-lg border border-[#E2E8F0] space-y-4">
                            <div>
                                <h3 className="text-base font-semibold text-[#111827]">Advance Season Phase</h3>
                                <p className="text-xs text-[#64748B] mt-0.5">
                                    Validated transitions protect auction, retention, RTM, and week state.
                                </p>
                            </div>

                            {isEndedOrClosed ? (
                                <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs text-[#64748B] flex items-center gap-2">
                                    <Lock size={14} className="shrink-0" />
                                    <span>This season is permanently ENDED / CLOSED in read-only mode.</span>
                                </div>
                            ) : (
                                <form onSubmit={handlePhaseTransition} className="space-y-3">
                                    <div>
                                        <label className={labelClass}>Next Phase</label>
                                        <select
                                            value={selectedNextPhase}
                                            onChange={(e) => setSelectedNextPhase(e.target.value)}
                                            className={inputClass}
                                        >
                                            <option value="">Select Valid Next Phase...</option>
                                            {(allowedNextPhases || []).map((p) => (
                                                <option key={p.phase} value={p.phase}>
                                                    {p.label} (Lifecycle → {p.lifecycleStatus})
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                    <div>
                                        <label className={labelClass}>Audit Reason (Optional)</label>
                                        <input
                                            type="text"
                                            value={phaseReason}
                                            onChange={(e) => setPhaseReason(e.target.value)}
                                            placeholder="Reason for phase transition..."
                                            className={inputClass}
                                        />
                                    </div>
                                    <button
                                        type="submit"
                                        disabled={phaseSubmitting || !selectedNextPhase}
                                        className="w-full py-2.5 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-50 text-white text-sm font-medium transition-colors"
                                    >
                                        {phaseSubmitting ? 'Applying Transition...' : 'Apply Phase Transition'}
                                    </button>
                                </form>
                            )}
                        </div>

                        <div className="bg-white p-6 rounded-lg border border-[#E2E8F0] space-y-4">
                            <div>
                                <h3 className="text-base font-semibold text-[#111827]">End Season &amp; Archive</h3>
                                <p className="text-xs text-[#64748B] mt-0.5">
                                    Closes the season permanently after checking active operations and finalizations.
                                </p>
                            </div>

                            {isEndedOrClosed ? (
                                <div className="p-3.5 rounded-lg bg-slate-50 border border-[#E2E8F0] text-[#475569] text-xs font-medium">
                                    This season is permanently closed and archived (read-only).
                                </div>
                            ) : closureReadiness?.ready ? (
                                <div className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium">
                                    All authoritative closure preconditions satisfied. Ready to end season.
                                </div>
                            ) : (
                                <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs space-y-1">
                                    <p className="font-semibold">Closure Blockers:</p>
                                    <ul className="list-disc pl-4 space-y-0.5">
                                        {(closureReadiness?.blockers || ['Closure readiness could not be verified yet.']).map((b, i) => (
                                            <li key={i}>{b}</li>
                                        ))}
                                    </ul>
                                </div>
                            )}

                            {!isEndedOrClosed && (
                                <button
                                    type="button"
                                    disabled={!closureReadiness?.ready}
                                    onClick={() => setShowEndConfirm(true)}
                                    className="w-full py-2.5 rounded-lg bg-[#DC2626] hover:bg-red-700 disabled:bg-slate-100 disabled:text-[#94A3B8] disabled:cursor-not-allowed text-white text-sm font-medium transition-colors"
                                >
                                    End Season
                                </button>
                            )}
                        </div>
                    </div>

                    <SeasonResetDangerZone
                        seasonId={seasonId}
                        season={tournament}
                        onSeasonUpdated={async () => {
                            await loadWorkspace();
                            await refreshContext(true);
                        }}
                        onResetComplete={async (res) => {
                            setActionSuccess(res?.message || 'Season reset complete.');
                            await loadWorkspace();
                            await refreshContext(true);
                        }}
                    />
                </div>
            )}

            {activeTab === 'PLAYERS' && (
                <SeasonPlayerPoolPanel seasonId={seasonId} onPoolChanged={loadWorkspace} />
            )}

            {activeTab === 'SCHEDULE' && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    <div className="bg-white p-6 rounded-lg border border-[#E2E8F0] space-y-4">
                        <div>
                            <h3 className="text-base font-semibold text-[#111827]">Milestone Dates</h3>
                            <p className="text-xs text-[#64748B] mt-0.5">
                                Retention, auction, and tournament dates for this edition.
                            </p>
                        </div>

                        <form onSubmit={handleSaveSchedules} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {isSeasonTwoPlus && (
                                <>
                                    <div>
                                        <label className={labelClass}>Retention Start</label>
                                        <input
                                            type="datetime-local"
                                            disabled={isEndedOrClosed}
                                            value={schedules.retentionStartAt}
                                            onChange={(e) => setSchedules((s) => ({ ...s, retentionStartAt: e.target.value }))}
                                            className={inputClass}
                                        />
                                    </div>
                                    <div>
                                        <label className={labelClass}>Retention End</label>
                                        <input
                                            type="datetime-local"
                                            disabled={isEndedOrClosed}
                                            value={schedules.retentionEndAt}
                                            onChange={(e) => setSchedules((s) => ({ ...s, retentionEndAt: e.target.value }))}
                                            className={inputClass}
                                        />
                                    </div>
                                </>
                            )}
                            <div>
                                <label className={labelClass}>Auction Start</label>
                                <input
                                    type="datetime-local"
                                    disabled={isEndedOrClosed}
                                    value={schedules.auctionStartAt}
                                    onChange={(e) => setSchedules((s) => ({ ...s, auctionStartAt: e.target.value }))}
                                    className={inputClass}
                                />
                            </div>
                            <div>
                                <label className={labelClass}>Auction End</label>
                                <input
                                    type="datetime-local"
                                    disabled={isEndedOrClosed}
                                    value={schedules.auctionEndAt}
                                    onChange={(e) => setSchedules((s) => ({ ...s, auctionEndAt: e.target.value }))}
                                    className={inputClass}
                                />
                            </div>
                            <div>
                                <label className={labelClass}>Tournament Start</label>
                                <input
                                    type="datetime-local"
                                    disabled={isEndedOrClosed}
                                    value={schedules.tournamentStartAt}
                                    onChange={(e) => setSchedules((s) => ({ ...s, tournamentStartAt: e.target.value }))}
                                    className={inputClass}
                                />
                            </div>
                            <div>
                                <label className={labelClass}>Tournament End</label>
                                <input
                                    type="datetime-local"
                                    disabled={isEndedOrClosed}
                                    value={schedules.tournamentEndAt}
                                    onChange={(e) => setSchedules((s) => ({ ...s, tournamentEndAt: e.target.value }))}
                                    className={inputClass}
                                />
                            </div>
                            {!isEndedOrClosed && (
                                <button
                                    type="submit"
                                    disabled={savingSchedules}
                                    className="sm:col-span-2 py-2.5 rounded-lg bg-[#059669] hover:bg-[#047857] text-white text-sm font-medium"
                                >
                                    {savingSchedules ? 'Saving Schedules...' : 'Save Schedules'}
                                </button>
                            )}
                        </form>
                    </div>

                    <div className="bg-white p-6 rounded-lg border border-[#E2E8F0] space-y-4">
                        <div>
                            <h3 className="text-base font-semibold text-[#111827]">Season Announcements</h3>
                            <p className="text-xs text-[#64748B] mt-0.5">
                                Broadcast notices scoped strictly to this season.
                            </p>
                        </div>

                        <form onSubmit={handlePostAnnouncement} className="flex gap-2">
                            <input
                                type="text"
                                value={announcementText}
                                onChange={(e) => setAnnouncementText(e.target.value)}
                                placeholder="Post an update for this season..."
                                className={inputClass}
                            />
                            <button
                                type="submit"
                                disabled={postingAnnouncement || !announcementText.trim()}
                                className="px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-50 text-sm font-medium text-white shrink-0"
                            >
                                Post
                            </button>
                        </form>

                        <div className="divide-y divide-[#E2E8F0] max-h-60 overflow-y-auto">
                            {(tournament.announcements || []).length === 0 ? (
                                <p className="text-xs text-[#64748B] py-4">No announcements posted yet.</p>
                            ) : (
                                [...tournament.announcements].reverse().map((a, idx) => (
                                    <div key={a._id || idx} className="py-3 text-xs">
                                        <p className="text-[#111827] font-medium">{a.message}</p>
                                        <p className="text-[#64748B] mt-0.5">{formatDisplayDate(a.createdAt)}</p>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>

                    <SeasonResetDangerZone
                        seasonId={seasonId}
                        season={tournament}
                        onSeasonUpdated={async () => {
                            await loadWorkspace();
                            await refreshContext(true);
                        }}
                        onResetComplete={async (res) => {
                            setActionSuccess(res?.message || 'Season reset complete.');
                            await loadWorkspace();
                            await refreshContext(true);
                        }}
                    />
                </div>
            )}

            {activeTab === 'RETENTION' && isSeasonTwoPlus && (
                <AdminRetentionPanel tournament={tournament} onRetentionUpdated={loadWorkspace} />
            )}

            {activeTab === 'HISTORY' && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    <div className="bg-white p-6 rounded-lg border border-[#E2E8F0]">
                        <h3 className="font-semibold text-[#111827] mb-3 text-sm">Phase History</h3>
                        <div className="divide-y divide-[#E2E8F0] max-h-80 overflow-y-auto">
                            {(tournament.phaseHistory || []).length === 0 ? (
                                <p className="text-xs text-[#64748B] py-4">No phase transitions recorded yet.</p>
                            ) : (
                                [...tournament.phaseHistory].reverse().map((h, i) => (
                                    <div key={i} className="py-3 text-xs space-y-1">
                                        <div className="font-medium text-[#111827]">
                                            {h.fromPhase} → <span className="text-[#059669]">{h.toPhase}</span>{' '}
                                            <span className="text-[#64748B]">({h.fromStatus} → {h.toStatus})</span>
                                        </div>
                                        {h.reason && <p className="text-[#64748B]">{h.reason}</p>}
                                        <p className="text-[11px] text-[#64748B]">{new Date(h.timestamp).toLocaleString()}</p>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>

                    <div className="bg-white p-6 rounded-lg border border-[#E2E8F0]">
                        <h3 className="font-semibold text-[#111827] mb-3 text-sm">Audit Log</h3>
                        <div className="divide-y divide-[#E2E8F0] max-h-80 overflow-y-auto">
                            {(tournament.auditLog || []).length === 0 ? (
                                <p className="text-xs text-[#64748B] py-4">No audit entries recorded yet.</p>
                            ) : (
                                [...tournament.auditLog].reverse().map((entry, i) => (
                                    <div key={i} className="py-3 text-xs space-y-1">
                                        <div className="font-medium text-[#111827]">{entry.operation}</div>
                                        <p className="text-[#64748B]">{entry.reason}</p>
                                        <p className="text-[11px] text-[#64748B]">{new Date(entry.timestamp).toLocaleString()}</p>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>

                    <SeasonResetDangerZone
                        seasonId={seasonId}
                        season={tournament}
                        onSeasonUpdated={async () => {
                            await loadWorkspace();
                            await refreshContext(true);
                        }}
                        onResetComplete={async (res) => {
                            setActionSuccess(res?.message || 'Season reset complete.');
                            await loadWorkspace();
                            await refreshContext(true);
                        }}
                    />
                </div>
            )}

            <ConfirmDialog
                open={showEndConfirm}
                title="Confirm End Season"
                description={`You are about to end "${tournament.seasonName || tournament.name}" (Season ${tournament.season || 1}). This sets seasonPhase = SEASON_ENDED and lifecycle to CLOSED while preserving all historical data in read-only mode.`}
                confirmLabel="Confirm & End Season"
                variant="danger"
                loading={endingSeason}
                onConfirm={handleConfirmEndSeason}
                onCancel={() => setShowEndConfirm(false)}
            >
                <input
                    type="text"
                    value={endReason}
                    onChange={(e) => setEndReason(e.target.value)}
                    placeholder="Closure summary / reason..."
                    className={inputClass}
                />
            </ConfirmDialog>

            {showEditModal && (
                <EditTournamentModal
                    tournament={tournament}
                    parentTournament={parentTournament}
                    siblingSeasons={siblingSeasons || []}
                    onClose={() => setShowEditModal(false)}
                    onSaved={async () => {
                        await loadWorkspace();
                        await refreshContext(true);
                    }}
                />
            )}
        </div>
    );
};

export default ManageSeasonPage;
