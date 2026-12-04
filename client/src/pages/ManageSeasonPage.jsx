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
    Radio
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
import AdminRetentionPanel from '../components/AdminRetentionPanel';
import EditTournamentModal from '../components/EditTournamentModal';
import {
    LIFECYCLE_BADGE_CLASSES,
    getSeasonPhaseMeta,
    formatDateTimeInput,
    formatDisplayDate
} from '../utils/seasonStatus';
import { cn } from '../lib/utils';

const ManageSeasonPage = () => {
    const { id: seasonId } = useParams();
    const navigate = useNavigate();
    const { socket } = useSocket();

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

            const firstAllowed = res.allowedNextPhases?.find(p => p.phase !== 'SEASON_ENDED') || res.allowedNextPhases?.[0];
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
            setDetail(prev => prev ? { ...prev, autoMatchStatus: res.matchStatus } : prev);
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
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to end season.');
        } finally {
            setEndingSeason(false);
        }
    };

    if (loading) {
        return (
            <div className="min-h-screen bg-auction-bg text-white flex items-center justify-center">
                <div className="text-center">
                    <div className="w-10 h-10 border-4 border-blue-500 border-t-transparent rounded-full animate-spin mx-auto mb-3"></div>
                    <p className="text-sm text-gray-400 font-semibold">Loading Manage Season Workspace...</p>
                </div>
            </div>
        );
    }

    if (!detail?.tournament) {
        return (
            <div className="min-h-screen bg-auction-bg text-white p-8 flex flex-col items-center justify-center">
                <p className="text-red-400 font-bold mb-4">{error || 'Tournament not found.'}</p>
                <Link to="/admin" className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-sm font-bold">
                    Back to Admin Dashboard
                </Link>
            </div>
        );
    }

    const { parentTournament, tournament, previousTournament, nextTournament, siblingSeasons, allowedNextPhases, autoMatchStatus, closureReadiness } = detail;
    const effective = tournament.effectiveStatus || {};
    const phaseMeta = getSeasonPhaseMeta(effective.displayKey || tournament.seasonPhase);
    const isEndedOrClosed =
        tournament.status === 'CLOSED' ||
        tournament.status === 'ARCHIVED' ||
        tournament.seasonPhase === 'SEASON_ENDED';

    return (
        <div className="min-h-screen bg-auction-bg text-white p-4 md:p-8">
            <div className="max-w-7xl mx-auto space-y-6">
                {/* Top Navigation Bar */}
                <div className="flex flex-wrap items-center justify-between gap-4 bg-auction-surface p-5 rounded-3xl border border-white/10">
                    <div className="flex items-center gap-3">
                        <Link
                            to={parentTournament?._id ? `/admin/tournaments/${parentTournament._id}/seasons` : '/admin'}
                            className="p-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-gray-300 hover:text-white transition-colors"
                            title="Back to Tournament Seasons"
                        >
                            <ArrowLeft size={18} />
                        </Link>
                        <div>
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[10px] font-black uppercase tracking-widest px-2 py-0.5 rounded-full bg-white/10 text-gray-300 border border-white/10">
                                    {parentTournament?.name || 'Parent Tournament'}
                                </span>
                                <h1 className="text-2xl font-black text-white">
                                    {tournament.seasonName || `Season ${tournament.seasonNumber || tournament.season || 1}`}
                                </h1>
                                <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                                    Season {tournament.seasonNumber || tournament.season || 1}
                                </span>
                            </div>
                            <p className="text-xs text-gray-400 mt-1">
                                Scoped Season ID: <code className="text-gray-300">{tournament._id}</code> · Created {formatDisplayDate(tournament.createdAt)}
                                {tournament.endedAt && ` · Ended ${formatDisplayDate(tournament.endedAt)}`}
                            </p>
                        </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        {previousTournament && (
                            <button
                                onClick={() => navigate(`/admin/seasons/${previousTournament._id}`)}
                                className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-gray-300 flex items-center gap-1.5"
                            >
                                <ArrowLeft size={14} /> Prev: S{previousTournament.seasonNumber || previousTournament.season || 1}
                            </button>
                        )}
                        {nextTournament && (
                            <button
                                onClick={() => navigate(`/admin/seasons/${nextTournament._id}`)}
                                className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-blue-300 flex items-center gap-1.5"
                            >
                                Next: S{nextTournament.seasonNumber || nextTournament.season || 1} <ArrowRight size={14} />
                            </button>
                        )}
                        <button
                            onClick={() => setShowEditModal(true)}
                            className="px-3.5 py-2 rounded-xl bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/30 text-blue-300 text-xs font-bold flex items-center gap-1.5"
                        >
                            <Edit2 size={14} /> Edit Season
                        </button>
                    </div>
                </div>

                {/* Alerts */}
                {error && (
                    <div className="p-4 rounded-2xl bg-red-500/15 border border-red-500/30 text-red-200 text-sm font-bold flex items-start gap-2.5">
                        <AlertTriangle size={18} className="shrink-0 mt-0.5" />
                        <span>{error}</span>
                    </div>
                )}
                {actionSuccess && (
                    <div className="p-4 rounded-2xl bg-green-500/15 border border-green-500/30 text-green-200 text-sm font-bold flex items-center gap-2.5">
                        <CheckCircle2 size={18} className="shrink-0" />
                        <span>{actionSuccess}</span>
                    </div>
                )}

                {/* Three Independent Status Layers Overview */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="bg-auction-surface p-5 rounded-3xl border border-white/10">
                        <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-2">1. Admin Season Phase</p>
                        <div className={cn('inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-sm font-black border', phaseMeta.badgeClass)}>
                            {effective.isLive && <Radio size={14} className="animate-pulse text-red-400" />}
                            {phaseMeta.label}
                        </div>
                        <p className="text-xs text-gray-500 mt-2">Stored Phase: <span className="text-gray-300 font-semibold">{tournament.seasonPhase}</span></p>
                    </div>

                    <div className="bg-auction-surface p-5 rounded-3xl border border-white/10">
                        <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-2">2. Technical Lifecycle Status</p>
                        <div className={cn('inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-sm font-black border', LIFECYCLE_BADGE_CLASSES[tournament.status] || '')}>
                            <Lock size={14} />
                            {tournament.status}
                        </div>
                        <p className="text-xs text-gray-500 mt-2">
                            {isEndedOrClosed ? 'Read-only enforced across all user writes.' : 'Backend permissions enforced by policy layer.'}
                        </p>
                    </div>

                    <div className="bg-auction-surface p-5 rounded-3xl border border-white/10">
                        <div className="flex items-center justify-between mb-2">
                            <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider">3. Auto IPL Match Status</p>
                            <button
                                onClick={handleRefreshMatchStatus}
                                disabled={refreshingMatchStatus}
                                className="text-xs font-bold text-blue-400 hover:text-blue-300 flex items-center gap-1"
                            >
                                <RefreshCw size={12} className={refreshingMatchStatus ? 'animate-spin' : ''} /> Refresh
                            </button>
                        </div>
                        {autoMatchStatus?.available ? (
                            <>
                                <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-sm font-black bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                    <Activity size={14} />
                                    {autoMatchStatus.derivedMatchStatus}
                                </div>
                                <p className="text-xs text-gray-400 mt-2">
                                    Live: {autoMatchStatus.counts?.live || 0} · Upcoming: {autoMatchStatus.counts?.upcoming || 0} · Completed: {autoMatchStatus.counts?.completed || 0}
                                    {(autoMatchStatus.counts?.postponed > 0 || autoMatchStatus.counts?.abandoned > 0) &&
                                        ` · Postponed/Abandoned: ${(autoMatchStatus.counts?.postponed || 0) + (autoMatchStatus.counts?.abandoned || 0)}`}
                                </p>
                            </>
                        ) : (
                            <>
                                <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                    Match API Unavailable
                                </div>
                                <p className="text-xs text-gray-400 mt-2">
                                    {autoMatchStatus?.unavailableReason || 'Unable to reach external IPL match feed. No automatic status change applied.'}
                                </p>
                            </>
                        )}
                    </div>
                </div>

                {/* Main Controls Grid */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    {/* Phase Control Card */}
                    <div className="bg-auction-surface p-6 rounded-3xl border border-white/10 space-y-4">
                        <div className="flex items-center gap-3">
                            <div className="p-2.5 rounded-xl bg-blue-500/15 text-blue-400"><Shield size={18} /></div>
                            <div>
                                <h2 className="text-lg font-bold text-white">Season Phase Controls</h2>
                                <p className="text-xs text-gray-400">Validated transitions preserve auction, RTM, retention, and week integrity.</p>
                            </div>
                        </div>

                        {isEndedOrClosed ? (
                            <div className="p-4 rounded-2xl bg-black/30 border border-white/10 text-xs text-gray-300">
                                This season is permanently <strong className="text-white">ENDED / CLOSED</strong>. Historical data is preserved in read-only mode.
                            </div>
                        ) : (
                            <form onSubmit={handlePhaseTransition} className="space-y-3">
                                <select
                                    value={selectedNextPhase}
                                    onChange={(e) => setSelectedNextPhase(e.target.value)}
                                    className="w-full bg-black/35 border border-white/10 rounded-xl px-4 py-3 text-sm font-bold text-white"
                                >
                                    <option value="" className="text-black">Select Valid Next Phase...</option>
                                    {(allowedNextPhases || []).map(p => (
                                        <option key={p.phase} value={p.phase} className="text-black">
                                            {p.label} (Lifecycle → {p.lifecycleStatus})
                                        </option>
                                    ))}
                                </select>
                                <input
                                    type="text"
                                    value={phaseReason}
                                    onChange={(e) => setPhaseReason(e.target.value)}
                                    placeholder="Audit reason for phase transition (recommended)..."
                                    className="w-full bg-black/35 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white"
                                />
                                <button
                                    type="submit"
                                    disabled={phaseSubmitting || !selectedNextPhase}
                                    className="w-full py-3 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-sm font-bold"
                                >
                                    {phaseSubmitting ? 'Applying Transition...' : 'Apply Season Phase Transition'}
                                </button>
                            </form>
                        )}
                    </div>

                    {/* End Season Workflow Card */}
                    <div className="bg-auction-surface p-6 rounded-3xl border border-rose-500/20 space-y-4">
                        <div className="flex items-center gap-3">
                            <div className="p-2.5 rounded-xl bg-rose-500/15 text-rose-400"><Lock size={18} /></div>
                            <div>
                                <h2 className="text-lg font-bold text-white">End Season & Archive</h2>
                                <p className="text-xs text-gray-400">Closes tournament permanently after safety verification. Preserves 100% of records.</p>
                            </div>
                        </div>

                        {closureReadiness?.ready ? (
                            <div className="p-3.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-semibold">
                                All closure preconditions satisfied (no active auction, no pending RTM, retention complete, started weeks finalized).
                            </div>
                        ) : (
                            <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs space-y-1">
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
                                className="w-full py-3 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:bg-gray-800 disabled:text-gray-500 disabled:cursor-not-allowed text-white text-sm font-bold transition-colors"
                            >
                                End Season
                            </button>
                        )}
                    </div>

                    {/* Schedules Configuration */}
                    <div className="bg-auction-surface p-6 rounded-3xl border border-white/10 space-y-4">
                        <div className="flex items-center gap-3">
                            <div className="p-2.5 rounded-xl bg-amber-500/15 text-amber-400"><Calendar size={18} /></div>
                            <div>
                                <h2 className="text-lg font-bold text-white">Schedules & Dates</h2>
                                <p className="text-xs text-gray-400">Configure retention, auction, and tournament dates for this tournament.</p>
                            </div>
                        </div>

                        <form onSubmit={handleSaveSchedules} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {Number(tournament.season || 1) >= 2 && (
                                <>
                                    <div>
                                        <label className="block text-[10px] text-gray-400 uppercase mb-1">Retention Start</label>
                                        <input
                                            type="datetime-local"
                                            disabled={isEndedOrClosed}
                                            value={schedules.retentionStartAt}
                                            onChange={(e) => setSchedules(s => ({ ...s, retentionStartAt: e.target.value }))}
                                            className="w-full bg-black/35 border border-white/10 rounded-xl px-3 py-2 text-xs text-white disabled:opacity-50"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-[10px] text-gray-400 uppercase mb-1">Retention End</label>
                                        <input
                                            type="datetime-local"
                                            disabled={isEndedOrClosed}
                                            value={schedules.retentionEndAt}
                                            onChange={(e) => setSchedules(s => ({ ...s, retentionEndAt: e.target.value }))}
                                            className="w-full bg-black/35 border border-white/10 rounded-xl px-3 py-2 text-xs text-white disabled:opacity-50"
                                        />
                                    </div>
                                </>
                            )}
                            <div>
                                <label className="block text-[10px] text-gray-400 uppercase mb-1">Auction Start</label>
                                <input
                                    type="datetime-local"
                                    disabled={isEndedOrClosed}
                                    value={schedules.auctionStartAt}
                                    onChange={(e) => setSchedules(s => ({ ...s, auctionStartAt: e.target.value }))}
                                    className="w-full bg-black/35 border border-white/10 rounded-xl px-3 py-2 text-xs text-white disabled:opacity-50"
                                />
                            </div>
                            <div>
                                <label className="block text-[10px] text-gray-400 uppercase mb-1">Auction End</label>
                                <input
                                    type="datetime-local"
                                    disabled={isEndedOrClosed}
                                    value={schedules.auctionEndAt}
                                    onChange={(e) => setSchedules(s => ({ ...s, auctionEndAt: e.target.value }))}
                                    className="w-full bg-black/35 border border-white/10 rounded-xl px-3 py-2 text-xs text-white disabled:opacity-50"
                                />
                            </div>
                            <div>
                                <label className="block text-[10px] text-gray-400 uppercase mb-1">Tournament Start</label>
                                <input
                                    type="datetime-local"
                                    disabled={isEndedOrClosed}
                                    value={schedules.tournamentStartAt}
                                    onChange={(e) => setSchedules(s => ({ ...s, tournamentStartAt: e.target.value }))}
                                    className="w-full bg-black/35 border border-white/10 rounded-xl px-3 py-2 text-xs text-white disabled:opacity-50"
                                />
                            </div>
                            <div>
                                <label className="block text-[10px] text-gray-400 uppercase mb-1">Tournament End</label>
                                <input
                                    type="datetime-local"
                                    disabled={isEndedOrClosed}
                                    value={schedules.tournamentEndAt}
                                    onChange={(e) => setSchedules(s => ({ ...s, tournamentEndAt: e.target.value }))}
                                    className="w-full bg-black/35 border border-white/10 rounded-xl px-3 py-2 text-xs text-white disabled:opacity-50"
                                />
                            </div>
                            {!isEndedOrClosed && (
                                <button
                                    type="submit"
                                    disabled={savingSchedules}
                                    className="sm:col-span-2 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/10 text-xs font-bold text-white"
                                >
                                    {savingSchedules ? 'Saving Schedules...' : 'Save Season Schedules'}
                                </button>
                            )}
                        </form>
                    </div>

                    {/* Season Announcements */}
                    <div className="bg-auction-surface p-6 rounded-3xl border border-white/10 space-y-4">
                        <div className="flex items-center gap-3">
                            <div className="p-2.5 rounded-xl bg-purple-500/15 text-purple-400"><Megaphone size={18} /></div>
                            <div>
                                <h2 className="text-lg font-bold text-white">Season Announcements</h2>
                                <p className="text-xs text-gray-400">Broadcast notices scoped strictly to participants of this tournament.</p>
                            </div>
                        </div>

                        <form onSubmit={handlePostAnnouncement} className="flex gap-2">
                            <input
                                type="text"
                                value={announcementText}
                                onChange={(e) => setAnnouncementText(e.target.value)}
                                placeholder="Post an update for this season..."
                                className="flex-1 bg-black/35 border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white"
                            />
                            <button
                                type="submit"
                                disabled={postingAnnouncement || !announcementText.trim()}
                                className="px-4 py-2.5 rounded-xl bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-xs font-bold text-white"
                            >
                                Post
                            </button>
                        </form>

                        <div className="space-y-2 max-h-40 overflow-y-auto">
                            {(tournament.announcements || []).length === 0 ? (
                                <p className="text-xs text-gray-500 italic">No announcements posted yet.</p>
                            ) : (
                                [...tournament.announcements].reverse().map((a, idx) => (
                                    <div key={a._id || idx} className="p-3 rounded-xl bg-black/25 border border-white/5 text-xs">
                                        <p className="text-gray-200 font-medium">{a.message}</p>
                                        <p className="text-[10px] text-gray-500 mt-1">{formatDisplayDate(a.createdAt)}</p>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>
                </div>

                {/* Scoped Retention & RTM Configuration (Season 2+) */}
                {Number(tournament.season || 1) >= 2 && (
                    <AdminRetentionPanel tournament={tournament} />
                )}

                {/* Phase History & Audit Log */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    <div className="bg-auction-surface p-6 rounded-3xl border border-white/10">
                        <h3 className="font-bold text-white flex items-center gap-2 mb-4">
                            <History size={18} className="text-blue-400" /> Phase History
                        </h3>
                        <div className="space-y-2 max-h-72 overflow-y-auto">
                            {(tournament.phaseHistory || []).length === 0 ? (
                                <p className="text-xs text-gray-500 italic">No phase transitions recorded yet.</p>
                            ) : (
                                [...tournament.phaseHistory].reverse().map((h, i) => (
                                    <div key={i} className="p-3 rounded-xl bg-black/25 border border-white/5 text-xs space-y-1">
                                        <div className="font-bold text-white">
                                            {h.fromPhase} → <span className="text-blue-300">{h.toPhase}</span>{' '}
                                            <span className="text-gray-400 font-normal">({h.fromStatus} → {h.toStatus})</span>
                                        </div>
                                        {h.reason && <p className="text-gray-400">{h.reason}</p>}
                                        <p className="text-[10px] text-gray-500">{new Date(h.timestamp).toLocaleString()}</p>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>

                    <div className="bg-auction-surface p-6 rounded-3xl border border-white/10">
                        <h3 className="font-bold text-white flex items-center gap-2 mb-4">
                            <History size={18} className="text-amber-400" /> Audit Log
                        </h3>
                        <div className="space-y-2 max-h-72 overflow-y-auto">
                            {(tournament.auditLog || []).length === 0 ? (
                                <p className="text-xs text-gray-500 italic">No audit entries recorded yet.</p>
                            ) : (
                                [...tournament.auditLog].reverse().map((entry, i) => (
                                    <div key={i} className="p-3 rounded-xl bg-black/25 border border-white/5 text-xs space-y-1">
                                        <div className="font-bold text-amber-300">{entry.operation}</div>
                                        <p className="text-gray-300">{entry.reason}</p>
                                        <p className="text-[10px] text-gray-500">{new Date(entry.timestamp).toLocaleString()}</p>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>
                </div>
            </div>

            {/* End Season Confirmation Dialog */}
            {showEndConfirm && (
                <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-auction-surface border border-rose-500/30 rounded-3xl max-w-md w-full p-6 space-y-4">
                        <h3 className="text-xl font-black text-white">Confirm End Season</h3>
                        <p className="text-xs text-gray-300 leading-relaxed">
                            You are about to end <strong>{tournament.name}</strong> (Season {tournament.season || 1}).
                            This sets <code>seasonPhase = SEASON_ENDED</code> and technical lifecycle to <code>CLOSED</code>.
                            All squads, auction sales, points, and leaderboards remain preserved in read-only history.
                        </p>
                        <input
                            type="text"
                            value={endReason}
                            onChange={(e) => setEndReason(e.target.value)}
                            placeholder="Closure summary / reason..."
                            className="w-full bg-black/40 border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white"
                        />
                        <div className="flex justify-end gap-3 pt-2">
                            <button
                                type="button"
                                onClick={() => setShowEndConfirm(false)}
                                className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-bold text-gray-300"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                disabled={endingSeason}
                                onClick={handleConfirmEndSeason}
                                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-xs font-bold text-white"
                            >
                                {endingSeason ? 'Closing...' : 'Confirm & End Season'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {showEditModal && (
                <EditTournamentModal
                    tournament={tournament}
                    parentTournament={parentTournament}
                    siblingSeasons={siblingSeasons || []}
                    onClose={() => setShowEditModal(false)}
                    onSaved={() => loadWorkspace()}
                />
            )}
        </div>
    );
};

export default ManageSeasonPage;
