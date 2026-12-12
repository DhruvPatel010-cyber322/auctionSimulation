import React, { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import {
    ArrowLeft,
    ArrowRight,
    Edit2,
    Shield,
    Activity,
    Calendar,
    Megaphone,
    AlertTriangle,
    CheckCircle2,
    Lock,
    History,
    RefreshCw,
    Radio,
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
import ConfirmDialog from '../components/admin/ConfirmDialog';
import EmptyState from '../components/admin/EmptyState';
import LoadingState from '../components/admin/LoadingState';
import AdminRetentionPanel from '../components/AdminRetentionPanel';
import SeasonPlayerPoolPanel from '../components/admin/SeasonPlayerPoolPanel';
import EditTournamentModal from '../components/EditTournamentModal';
import {
    SEASON_PHASE_META,
    getSeasonPhaseMeta,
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

    // Phase change controls
    const [selectedNextPhase, setSelectedNextPhase] = useState('');
    const [phaseReason, setPhaseReason] = useState('');
    const [phaseSubmitting, setPhaseSubmitting] = useState(false);

    // Schedules editor
    const [schedules, setSchedules] = useState({
        retentionStartAt: '',
        retentionEndAt: '',
        auctionStartAt: '',
        auctionEndAt: '',
        tournamentStartAt: '',
        tournamentEndAt: ''
    });
    const [savingSchedules, setSavingSchedules] = useState(false);

    // Announcement
    const [announcementText, setAnnouncementText] = useState('');
    const [postingAnnouncement, setPostingAnnouncement] = useState(false);

    // End Season modal
    const [showEndConfirm, setShowEndConfirm] = useState(false);
    const [endReason, setEndReason] = useState('');
    const [endingSeason, setEndingSeason] = useState(false);

    // Edit Tournament modal
    const [showEditModal, setShowEditModal] = useState(false);

    // Match Status refresh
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

        return () => {
            socket.off('season:phase_changed', handleScopedRefresh);
            socket.off('season:ended', handleScopedRefresh);
            socket.off('season:updated', handleScopedRefresh);
            socket.off('season:announcement', handleScopedRefresh);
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
                    <Link
                        to="/admin/tournaments"
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-admin-green/15 border border-admin-green/30 text-admin-green text-xs font-semibold"
                    >
                        <ArrowLeft size={14} /> Back to Tournaments
                    </Link>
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
    const phaseMeta = getSeasonPhaseMeta(effective.displayKey || storedPhase);
    const isEndedOrClosed =
        tournament.status === 'CLOSED' ||
        tournament.status === 'ARCHIVED' ||
        storedPhase === 'SEASON_ENDED';

    return (
        <div className="space-y-6">
            {/* A. Workspace Header */}
            <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-start gap-3 min-w-0">
                    <Link
                        to={parentTournament?._id ? `/admin/tournaments/${parentTournament._id}/seasons` : '/admin/tournaments'}
                        className="p-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 hover:text-white transition-colors shrink-0"
                        title="Back to Parent Tournament Seasons"
                    >
                        <ArrowLeft size={18} />
                    </Link>
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                            <StatusBadge label={parentTournament?.name || 'Parent Tournament'} variant="blue" />
                            <StatusBadge label={`Season ${tournament.seasonNumber || tournament.season || 1}`} variant="green" />
                            {(tournament.isDefaultLegacy || tournament.usesLegacyCollections) && (
                                <StatusBadge label="Legacy S1" variant="gold" />
                            )}
                        </div>
                        <h2 className="text-xl sm:text-2xl font-bold text-white mt-1.5 truncate">
                            {tournament.seasonName || `Season ${tournament.seasonNumber || tournament.season || 1}`}
                        </h2>
                        <p className="text-xs text-slate-400 mt-1 tabular-nums">
                            Season ID: <code className="text-slate-300">{tournament._id}</code> · Created{' '}
                            {formatDisplayDate(tournament.createdAt)}
                            {tournament.endedAt && ` · Ended ${formatDisplayDate(tournament.endedAt)}`}
                        </p>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    {previousTournament && (
                        <button
                            type="button"
                            onClick={() => navigate(`/admin/seasons/${previousTournament._id}`)}
                            className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-300 inline-flex items-center gap-1.5"
                        >
                            <ArrowLeft size={14} /> Prev: S{previousTournament.seasonNumber || previousTournament.season || 1}
                        </button>
                    )}
                    {nextTournament && (
                        <button
                            type="button"
                            onClick={() => navigate(`/admin/seasons/${nextTournament._id}`)}
                            className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-blue-300 inline-flex items-center gap-1.5"
                        >
                            Next: S{nextTournament.seasonNumber || nextTournament.season || 1} <ArrowRight size={14} />
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => setShowEditModal(true)}
                        className="px-3.5 py-2 rounded-xl bg-admin-green hover:bg-emerald-600 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5"
                    >
                        <Edit2 size={14} /> Edit Season
                    </button>
                </div>
            </div>

            {error && (
                <div className="p-4 rounded-2xl bg-red-500/15 border border-red-500/30 text-red-200 text-xs font-semibold flex items-start gap-2.5">
                    <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                    <span>{error}</span>
                </div>
            )}
            {actionSuccess && (
                <div className="p-4 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-xs font-semibold flex items-center gap-2.5">
                    <CheckCircle2 size={16} className="shrink-0" />
                    <span>{actionSuccess}</span>
                </div>
            )}

            {/* B. Three Independent Status Layers Overview */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="bg-admin-card p-5 rounded-2xl border border-white/[0.08]">
                    <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2">
                        1. Admin Season Phase
                    </p>
                    <div className={cn('inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-bold border', phaseMeta.badgeClass)}>
                        {effective.isLive && <Radio size={13} className="animate-pulse text-red-400" />}
                        {phaseMeta.label}
                    </div>
                    <p className="text-xs text-slate-400 mt-2">
                        Stored Phase: <span className="text-slate-200 font-semibold">{storedPhase}</span>
                    </p>
                </div>

                <div className="bg-admin-card p-5 rounded-2xl border border-white/[0.08]">
                    <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2">
                        2. Technical Lifecycle Status
                    </p>
                    <StatusBadge lifecycle={tournament.status} className="text-xs px-3 py-1" />
                    <p className="text-xs text-slate-400 mt-2">
                        {isEndedOrClosed
                            ? 'Read-only enforced across all user writes.'
                            : 'Backend permissions enforced by policy layer.'}
                    </p>
                </div>

                <div className="bg-admin-card p-5 rounded-2xl border border-white/[0.08]">
                    <div className="flex items-center justify-between mb-2">
                        <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                            3. Auto IPL Match Status
                        </p>
                        <button
                            type="button"
                            onClick={handleRefreshMatchStatus}
                            disabled={refreshingMatchStatus}
                            className="text-xs font-semibold text-admin-green hover:text-emerald-300 inline-flex items-center gap-1"
                        >
                            <RefreshCw size={12} className={refreshingMatchStatus ? 'animate-spin' : ''} /> Refresh
                        </button>
                    </div>
                    {autoMatchStatus?.available ? (
                        <>
                            <StatusBadge
                                label={autoMatchStatus.derivedMatchStatus}
                                variant={autoMatchStatus.derivedMatchStatus === 'TOURNAMENT LIVE' ? 'danger' : 'green'}
                                pulse={autoMatchStatus.derivedMatchStatus === 'TOURNAMENT LIVE'}
                                className="text-xs px-3 py-1"
                            />
                            <p className="text-xs text-slate-400 mt-2 tabular-nums">
                                Live: {autoMatchStatus.counts?.live || 0} · Upcoming: {autoMatchStatus.counts?.upcoming || 0} · Completed: {autoMatchStatus.counts?.completed || 0}
                                {(autoMatchStatus.counts?.postponed > 0 || autoMatchStatus.counts?.abandoned > 0) &&
                                    ` · Postponed/Abandoned: ${(autoMatchStatus.counts?.postponed || 0) + (autoMatchStatus.counts?.abandoned || 0)}`}
                            </p>
                        </>
                    ) : (
                        <>
                            <StatusBadge label="Match API Unavailable" variant="gold" />
                            <p className="text-xs text-slate-400 mt-2">
                                {autoMatchStatus?.unavailableReason ||
                                    'Unable to reach external IPL match feed. No automatic status change applied.'}
                            </p>
                        </>
                    )}
                </div>
            </div>

            {/* C. Visual 9-Step Phase Stepper & Season Overview */}
            <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <h3 className="text-sm font-bold text-white">Season Lifecycle Progression</h3>
                        <p className="text-xs text-slate-400">
                            Transitions are admin-controlled and validated; automatic match feeds never mutate stored phases.
                        </p>
                    </div>
                    <div className="text-xs text-slate-400 tabular-nums">
                        Selection: <span className="text-slate-200 font-semibold">{tournament.selectionMode || 'USER_CHOICE'}</span> · Code:{' '}
                        <span className="font-mono font-bold text-admin-green">{tournament.accessCode}</span>
                    </div>
                </div>

                <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 gap-2">
                    {ORDERED_PHASES.map((phaseKey, idx) => {
                        const isDone = currentPhaseIdx > idx;
                        const isCurrent = currentPhaseIdx === idx;
                        const meta = SEASON_PHASE_META[phaseKey];
                        return (
                            <div
                                key={phaseKey}
                                className={cn(
                                    'p-2.5 rounded-xl border text-[11px] transition-colors',
                                    isCurrent
                                        ? 'bg-admin-green/15 border-admin-green/40 text-white font-semibold'
                                        : isDone
                                        ? 'bg-admin-navy-light border-emerald-500/20 text-emerald-300'
                                        : 'bg-admin-navy border-white/[0.06] text-slate-500'
                                )}
                            >
                                <div className="flex items-center justify-between mb-1">
                                    <span className="text-[10px] font-bold tabular-nums opacity-80">{idx + 1}</span>
                                    {isDone && <Check size={11} className="text-emerald-400" />}
                                </div>
                                <p className="leading-tight line-clamp-2">{meta?.label || phaseKey}</p>
                            </div>
                        );
                    })}
                </div>
            </div>

            {/* Main Controls Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* D. Phase Control Card */}
                <div className="bg-admin-card p-6 rounded-2xl border border-white/[0.08] space-y-4">
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400">
                            <Shield size={18} />
                        </div>
                        <div>
                            <h3 className="text-base font-bold text-white">Season Phase Controls</h3>
                            <p className="text-xs text-slate-400">
                                Validated transitions preserve auction, RTM, retention, and week integrity.
                            </p>
                        </div>
                    </div>

                    {isEndedOrClosed ? (
                        <div className="p-4 rounded-xl bg-admin-navy-light border border-white/10 text-xs text-slate-300">
                            This season is permanently <strong className="text-white">ENDED / CLOSED</strong>. Historical data is preserved in read-only mode.
                        </div>
                    ) : (
                        <form onSubmit={handlePhaseTransition} className="space-y-3">
                            <select
                                value={selectedNextPhase}
                                onChange={(e) => setSelectedNextPhase(e.target.value)}
                                className="w-full bg-admin-navy border border-white/10 rounded-xl px-4 py-3 text-sm font-semibold text-white"
                            >
                                <option value="">Select Valid Next Phase...</option>
                                {(allowedNextPhases || []).map((p) => (
                                    <option key={p.phase} value={p.phase}>
                                        {p.label} (Lifecycle → {p.lifecycleStatus})
                                    </option>
                                ))}
                            </select>
                            <input
                                type="text"
                                value={phaseReason}
                                onChange={(e) => setPhaseReason(e.target.value)}
                                placeholder="Audit reason for phase transition (recommended)..."
                                className="w-full bg-admin-navy border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white"
                            />
                            <button
                                type="submit"
                                disabled={phaseSubmitting || !selectedNextPhase}
                                className="w-full py-2.5 rounded-xl bg-admin-green hover:bg-emerald-600 disabled:opacity-50 text-slate-950 text-xs font-bold transition-colors"
                            >
                                {phaseSubmitting ? 'Applying Transition...' : 'Apply Season Phase Transition'}
                            </button>
                        </form>
                    )}
                </div>

                {/* G. End Season Workflow Card */}
                <div className="bg-admin-card p-6 rounded-2xl border border-rose-500/20 space-y-4">
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400">
                            <Lock size={18} />
                        </div>
                        <div>
                            <h3 className="text-base font-bold text-white">End Season & Archive</h3>
                            <p className="text-xs text-slate-400">
                                Closes season permanently after safety verification. Preserves 100% of records.
                            </p>
                        </div>
                    </div>

                    {closureReadiness?.ready ? (
                        <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-semibold">
                            All closure preconditions satisfied (no active auction, no pending RTM, retention complete, started weeks finalized).
                        </div>
                    ) : (
                        <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs space-y-1">
                            <p className="font-bold">Closure Blockers:</p>
                            <ul className="list-disc pl-4 space-y-0.5">
                                {(closureReadiness?.blockers || []).map((b, i) => (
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
                            className="w-full py-2.5 rounded-xl bg-admin-danger hover:bg-red-600 disabled:bg-admin-navy disabled:text-slate-500 disabled:border disabled:border-white/5 disabled:cursor-not-allowed text-white text-xs font-bold transition-colors"
                        >
                            End Season
                        </button>
                    )}
                </div>

                {/* E. Schedules Configuration */}
                <div className="bg-admin-card p-6 rounded-2xl border border-white/[0.08] space-y-4">
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
                            <Calendar size={18} />
                        </div>
                        <div>
                            <h3 className="text-base font-bold text-white">Schedules & Dates</h3>
                            <p className="text-xs text-slate-400">
                                Configure retention, auction, and tournament dates for this season.
                            </p>
                        </div>
                    </div>

                    <form onSubmit={handleSaveSchedules} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {Number(tournament.season || 1) >= 2 && (
                            <>
                                <div>
                                    <label className="block text-[10px] text-slate-400 uppercase mb-1">Retention Start</label>
                                    <input
                                        type="datetime-local"
                                        disabled={isEndedOrClosed}
                                        value={schedules.retentionStartAt}
                                        onChange={(e) => setSchedules((s) => ({ ...s, retentionStartAt: e.target.value }))}
                                        className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-xs text-white disabled:opacity-50"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[10px] text-slate-400 uppercase mb-1">Retention End</label>
                                    <input
                                        type="datetime-local"
                                        disabled={isEndedOrClosed}
                                        value={schedules.retentionEndAt}
                                        onChange={(e) => setSchedules((s) => ({ ...s, retentionEndAt: e.target.value }))}
                                        className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-xs text-white disabled:opacity-50"
                                    />
                                </div>
                            </>
                        )}
                        <div>
                            <label className="block text-[10px] text-slate-400 uppercase mb-1">Auction Start</label>
                            <input
                                type="datetime-local"
                                disabled={isEndedOrClosed}
                                value={schedules.auctionStartAt}
                                onChange={(e) => setSchedules((s) => ({ ...s, auctionStartAt: e.target.value }))}
                                className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-xs text-white disabled:opacity-50"
                            />
                        </div>
                        <div>
                            <label className="block text-[10px] text-slate-400 uppercase mb-1">Auction End</label>
                            <input
                                type="datetime-local"
                                disabled={isEndedOrClosed}
                                value={schedules.auctionEndAt}
                                onChange={(e) => setSchedules((s) => ({ ...s, auctionEndAt: e.target.value }))}
                                className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-xs text-white disabled:opacity-50"
                            />
                        </div>
                        <div>
                            <label className="block text-[10px] text-slate-400 uppercase mb-1">Tournament Start</label>
                            <input
                                type="datetime-local"
                                disabled={isEndedOrClosed}
                                value={schedules.tournamentStartAt}
                                onChange={(e) => setSchedules((s) => ({ ...s, tournamentStartAt: e.target.value }))}
                                className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-xs text-white disabled:opacity-50"
                            />
                        </div>
                        <div>
                            <label className="block text-[10px] text-slate-400 uppercase mb-1">Tournament End</label>
                            <input
                                type="datetime-local"
                                disabled={isEndedOrClosed}
                                value={schedules.tournamentEndAt}
                                onChange={(e) => setSchedules((s) => ({ ...s, tournamentEndAt: e.target.value }))}
                                className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-xs text-white disabled:opacity-50"
                            />
                        </div>
                        {!isEndedOrClosed && (
                            <button
                                type="submit"
                                disabled={savingSchedules}
                                className="sm:col-span-2 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/10 text-xs font-semibold text-white"
                            >
                                {savingSchedules ? 'Saving Schedules...' : 'Save Season Schedules'}
                            </button>
                        )}
                    </form>
                </div>

                {/* F. Season Announcements */}
                <div className="bg-admin-card p-6 rounded-2xl border border-white/[0.08] space-y-4">
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-purple-500/15 border border-purple-500/30 flex items-center justify-center text-purple-400">
                            <Megaphone size={18} />
                        </div>
                        <div>
                            <h3 className="text-base font-bold text-white">Season Announcements</h3>
                            <p className="text-xs text-slate-400">
                                Broadcast notices scoped strictly to participants of this season.
                            </p>
                        </div>
                    </div>

                    <form onSubmit={handlePostAnnouncement} className="flex gap-2">
                        <input
                            type="text"
                            value={announcementText}
                            onChange={(e) => setAnnouncementText(e.target.value)}
                            placeholder="Post an update for this season..."
                            className="flex-1 bg-admin-navy border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white"
                        />
                        <button
                            type="submit"
                            disabled={postingAnnouncement || !announcementText.trim()}
                            className="px-4 py-2.5 rounded-xl bg-admin-green hover:bg-emerald-600 disabled:opacity-50 text-xs font-bold text-slate-950"
                        >
                            Post
                        </button>
                    </form>

                    <div className="space-y-2 max-h-48 overflow-y-auto">
                        {(tournament.announcements || []).length === 0 ? (
                            <p className="text-xs text-slate-500 italic">No announcements posted yet.</p>
                        ) : (
                            [...tournament.announcements].reverse().map((a, idx) => (
                                <div key={a._id || idx} className="p-3 rounded-xl bg-admin-navy-light border border-white/[0.06] text-xs">
                                    <p className="text-slate-200 font-medium">{a.message}</p>
                                    <p className="text-[10px] text-slate-500 mt-1">{formatDisplayDate(a.createdAt)}</p>
                                </div>
                            ))
                        )}
                    </div>
                </div>
            </div>

            {/* Scoped Season Player Pool (Global Player Master integration) */}
            <SeasonPlayerPoolPanel seasonId={seasonId} onPoolChanged={loadWorkspace} />

            {/* Scoped Retention & RTM Configuration (Season 2+) */}
            {Number(tournament.season || 1) >= 2 && <AdminRetentionPanel tournament={tournament} />}

            {/* H. Phase History & Audit Log */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="bg-admin-card p-6 rounded-2xl border border-white/[0.08]">
                    <h3 className="font-bold text-white flex items-center gap-2 mb-4 text-sm">
                        <History size={16} className="text-blue-400" /> Phase History
                    </h3>
                    <div className="space-y-2 max-h-72 overflow-y-auto">
                        {(tournament.phaseHistory || []).length === 0 ? (
                            <p className="text-xs text-slate-500 italic">No phase transitions recorded yet.</p>
                        ) : (
                            [...tournament.phaseHistory].reverse().map((h, i) => (
                                <div key={i} className="p-3 rounded-xl bg-admin-navy-light border border-white/[0.06] text-xs space-y-1">
                                    <div className="font-semibold text-white">
                                        {h.fromPhase} → <span className="text-admin-green">{h.toPhase}</span>{' '}
                                        <span className="text-slate-400 font-normal">({h.fromStatus} → {h.toStatus})</span>
                                    </div>
                                    {h.reason && <p className="text-slate-400">{h.reason}</p>}
                                    <p className="text-[10px] text-slate-500">{new Date(h.timestamp).toLocaleString()}</p>
                                </div>
                            ))
                        )}
                    </div>
                </div>

                <div className="bg-admin-card p-6 rounded-2xl border border-white/[0.08]">
                    <h3 className="font-bold text-white flex items-center gap-2 mb-4 text-sm">
                        <History size={16} className="text-amber-400" /> Audit Log
                    </h3>
                    <div className="space-y-2 max-h-72 overflow-y-auto">
                        {(tournament.auditLog || []).length === 0 ? (
                            <p className="text-xs text-slate-500 italic">No audit entries recorded yet.</p>
                        ) : (
                            [...tournament.auditLog].reverse().map((entry, i) => (
                                <div key={i} className="p-3 rounded-xl bg-admin-navy-light border border-white/[0.06] text-xs space-y-1">
                                    <div className="font-semibold text-amber-300">{entry.operation}</div>
                                    <p className="text-slate-300">{entry.reason}</p>
                                    <p className="text-[10px] text-slate-500">{new Date(entry.timestamp).toLocaleString()}</p>
                                </div>
                            ))
                        )}
                    </div>
                </div>
            </div>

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
                    className="w-full bg-admin-navy border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white"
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
