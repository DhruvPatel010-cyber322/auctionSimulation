import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
    Trophy,
    Lock,
    ArrowRight,
    Plus,
    Trash2,
    ArrowLeft,
    Eye,
    Radio,
    Calendar,
    Megaphone,
    Layers,
    AlertCircle
} from 'lucide-react';
import { API_BASE_URL as API_URL } from '../config';
import {
    getUserParentTournaments,
    getUserTournamentSeasons,
    getSeasonEntryStatus,
    enterHistoricalSeason,
    createAdminParentTournament,
    deleteAdminSeason
} from '../services/api';
import { getSeasonPhaseMeta, formatDisplayDate } from '../utils/seasonStatus';
import { consumeReturnTo, saveReturnTo } from '../utils/seasonSession';
import { useAuth } from '../context/AuthContext';
import ArenaBrandMark from '../components/ArenaBrandMark';
import SeasonEndedModal from '../components/SeasonEndedModal';
import ConfirmDialog from '../components/admin/ConfirmDialog';
import { PageErrorState } from '../components/FormFeedback';
import { extractApiError, retryReadOperation } from '../utils/errorHandling';
import notify from '../utils/notify';

function isRedundantSeasonLabel(seasonName, seasonNumber) {
    if (!seasonName) return true;
    const normName = String(seasonName).trim().toLowerCase();
    return normName === `season ${seasonNumber}` || normName === `s${seasonNumber}`;
}

const TournamentSelectPage = () => {
    const navigate = useNavigate();
    const { tournamentId: routeParentId } = useParams();
    const [searchParams, setSearchParams] = useSearchParams();
    const { refreshUser } = useAuth();
    const requestIdRef = React.useRef(0);

    // Persist safe internal deep-link target across Step 1 -> Step 2 -> Team Lobby
    useEffect(() => {
        const returnToParam = searchParams.get('returnTo');
        if (returnToParam) {
            saveReturnTo(returnToParam, 'admin');
        }
    }, [searchParams]);

    const [parentTournaments, setParentTournaments] = useState([]);
    const [selectedParent, setSelectedParent] = useState(null);
    const [seasons, setSeasons] = useState([]);

    const [loading, setLoading] = useState(true);
    const [selectedSeason, setSelectedSeason] = useState(null);
    const [accessCode, setAccessCode] = useState('');
    const [error, setError] = useState('');
    const [joining, setJoining] = useState(false);
    const [userRole, setUserRole] = useState(null);

    const [endedPopupData, setEndedPopupData] = useState(null);

    const [showCreateModal, setShowCreateModal] = useState(false);
    const [createName, setCreateName] = useState('');
    const [createDescription, setCreateDescription] = useState('');
    const [createMode, setCreateMode] = useState('USER_CHOICE');
    const [creating, setCreating] = useState(false);
    const [confirmDeleteSeasonId, setConfirmDeleteSeasonId] = useState(null);
    const [deletingSeason, setDeletingSeason] = useState(false);

    const loadData = useCallback(async () => {
        const token = localStorage.getItem('token');
        if (!token) {
            navigate('/email-login');
            return;
        }

        setLoading(true);
        setError('');
        const reqId = ++requestIdRef.current;
        const activeRouteParentId = routeParentId;
        try {
            const userPromise = fetch(`${API_URL}/api/v2/auth/profile-status`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (activeRouteParentId) {
                const [seasonsRes, userRes] = await Promise.all([
                    retryReadOperation(() => getUserTournamentSeasons(activeRouteParentId, false)),
                    userPromise
                ]);
                if (reqId !== requestIdRef.current) return;
                setSelectedParent(seasonsRes?.tournament || null);
                const loadedSeasons = seasonsRes?.seasons || [];
                setSeasons(loadedSeasons);

                if (userRes.ok) {
                    const userData = await userRes.json();
                    if (reqId !== requestIdRef.current) return;
                    setUserRole(userData.role || 'user');
                }

                const preselectId = searchParams.get('select');
                if (preselectId && Array.isArray(loadedSeasons)) {
                    const match = loadedSeasons.find(s => String(s._id) === String(preselectId));
                    if (match && !match.isReadOnly) {
                        if (match.inLobby || match.isJoined) {
                            navigate(`/seasons/${match._id}/teams`);
                        } else {
                            setSelectedSeason(match);
                        }
                    }
                }
            } else {
                const [parentsRes, userRes] = await Promise.all([
                    retryReadOperation(() => getUserParentTournaments(false)),
                    userPromise
                ]);
                if (reqId !== requestIdRef.current) return;
                setSelectedParent(null);
                setSeasons([]);
                setSelectedSeason(null);
                setParentTournaments(parentsRes?.tournaments || []);

                if (userRes.ok) {
                    const userData = await userRes.json();
                    if (reqId !== requestIdRef.current) return;
                    setUserRole(userData.role || 'user');
                }
            }
        } catch (err) {
            if (reqId !== requestIdRef.current) return;
            console.error('Failed to load tournament/season explorer data', err);
            const parsed = extractApiError(err, 'Failed to load tournaments.');
            setError(parsed.message);
        } finally {
            if (reqId === requestIdRef.current) {
                setLoading(false);
            }
        }
    }, [routeParentId, navigate, searchParams]);

    useEffect(() => {
        setSelectedSeason(null);
        setAccessCode('');
        setError('');
        loadData();
    }, [loadData]);

    // Refresh season assignment badges when returning via browser bfcache (Back/Forward) or refocusing
    useEffect(() => {
        const handlePageShow = (event) => {
            if (event?.persisted && !selectedSeason) {
                loadData();
            }
        };
        const handleVisibilityChange = () => {
            if (
                typeof document !== 'undefined' &&
                document.visibilityState === 'visible' &&
                !selectedSeason &&
                !joining &&
                !showCreateModal
            ) {
                loadData();
            }
        };
        window.addEventListener('pageshow', handlePageShow);
        document.addEventListener('visibilitychange', handleVisibilityChange);
        return () => {
            window.removeEventListener('pageshow', handlePageShow);
            document.removeEventListener('visibilitychange', handleVisibilityChange);
        };
    }, [loadData, selectedSeason, joining, showCreateModal]);

    const openHistoricalReadOnly = async (seasonId) => {
        const histRes = await enterHistoricalSeason(seasonId);
        if (histRes?.token && histRes?.team) {
            localStorage.setItem('token', histRes.token);
            localStorage.setItem('user', JSON.stringify(histRes.team));
            refreshUser?.();
            const target = consumeReturnTo('/points-table', histRes.team.role);
            window.location.href = target;
        }
    };

    const handleJoinSeason = async (e, bypassCode = false, targetSeason = null) => {
        if (e) e.preventDefault();
        setError('');

        const s = targetSeason || selectedSeason;
        if (!s) return;
        if (!bypassCode && !accessCode.trim()) {
            setError('Enter the season access code.');
            return;
        }

        const token = localStorage.getItem('token');
        setJoining(true);
        try {
            const res = await fetch(`${API_URL}/api/v2/auth/seasons/${s._id}/join`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ accessCode: bypassCode ? '' : accessCode.trim() })
            });
            const data = await res.json();

            if (res.ok) {
                if (data.autoLogin && data.token) {
                    localStorage.setItem('token', data.token);
                    localStorage.setItem('user', JSON.stringify(data.team));
                    refreshUser?.();
                    const target = consumeReturnTo('/points-table', data.team?.role);
                    window.location.href = target;
                } else {
                    navigate(`/seasons/${s._id}/teams`);
                }
            } else {
                setError(data.message || 'Invalid Access Code');
            }
        } catch {
            setError('Failed to join season. Please try again.');
        } finally {
            setJoining(false);
        }
    };

    const handleSeasonClick = async (s) => {
        setError('');
        const isEnded = s.isReadOnly || s.seasonPhase === 'SEASON_ENDED' || s.status === 'CLOSED' || s.status === 'ARCHIVED';

        if (isEnded) {
            try {
                const entry = await getSeasonEntryStatus(s._id);
                if (entry.shouldShowEndedPopup) {
                    setEndedPopupData({
                        tournament: entry.tournament,
                        parentTournament: entry.parentTournament,
                        nextSeason: entry.nextSeason
                    });
                    return;
                }
                await openHistoricalReadOnly(s._id);
            } catch (err) {
                setError(err.response?.data?.message || 'Unable to open ended season.');
            }
            return;
        }

        if (s.inLobby || s.isJoined) {
            handleJoinSeason(null, true, s);
        } else {
            setSelectedSeason(s);
            setAccessCode('');
        }
    };

    const handlePopupEnterNewSeason = async (promptRes) => {
        const nextSeason = promptRes?.nextSeason;
        setEndedPopupData(null);
        await loadData();

        if (!nextSeason) return;
        if (promptRes.nextSeasonJoined) {
            navigate(`/seasons/${nextSeason._id}/teams`);
            return;
        }

        const matched = seasons.find(s => String(s._id) === String(nextSeason._id)) || nextSeason;
        setSelectedSeason(matched);
        setAccessCode('');
        setSearchParams({ select: nextSeason._id });
    };

    const handlePopupViewPrevious = (promptRes, histRes) => {
        setEndedPopupData(null);
        if (histRes?.token && histRes?.team) {
            localStorage.setItem('token', histRes.token);
            localStorage.setItem('user', JSON.stringify(histRes.team));
            refreshUser?.();
            const target = consumeReturnTo('/points-table', histRes.team.role);
            window.location.href = target;
        }
    };

    const handleCreateParentTournament = async (e) => {
        e.preventDefault();
        if (!createName.trim()) {
            setError('Tournament name is required.');
            return;
        }
        setCreating(true);
        setError('');

        try {
            const res = await createAdminParentTournament({
                name: createName.trim(),
                description: createDescription.trim(),
                config: { defaultSelectionMode: createMode }
            });
            setShowCreateModal(false);
            setCreateName('');
            setCreateDescription('');
            setCreateMode('USER_CHOICE');
            notify.success('Parent tournament created.');
            await loadData();
            if (res?.tournament?._id) {
                navigate(`/admin/tournaments/${res.tournament._id}/seasons`);
            }
        } catch (err) {
            setError(extractApiError(err, 'Failed to create parent tournament').message);
        } finally {
            setCreating(false);
        }
    };

    const handleDeleteSeason = (e, seasonId) => {
        e.stopPropagation();
        setConfirmDeleteSeasonId(seasonId);
    };

    const confirmSeasonDeletion = async () => {
        if (!confirmDeleteSeasonId || deletingSeason) return;
        setDeletingSeason(true);
        try {
            await deleteAdminSeason(confirmDeleteSeasonId);
            setSeasons(prev => prev.filter(s => s._id !== confirmDeleteSeasonId));
            notify.success('Season deleted successfully.');
            setConfirmDeleteSeasonId(null);
        } catch (err) {
            notify.error(extractApiError(err, 'Failed to delete season').message);
        } finally {
            setDeletingSeason(false);
        }
    };

    const handleCardKeyDown = (e, action) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            action();
        }
    };

    const backTargetLabel = selectedSeason
        ? selectedParent?.name || 'Seasons'
        : routeParentId
        ? 'Tournaments'
        : 'Main Menu';

    const handleBackClick = () => {
        if (selectedSeason) {
            setSelectedSeason(null);
            setError('');
            setSearchParams({});
        } else if (routeParentId) {
            navigate('/tournaments');
        } else {
            navigate('/main-menu');
        }
    };

    return (
        <div
            className="min-h-[100dvh] bg-slate-50 flex flex-col items-center px-3.5 sm:px-6 py-4 sm:py-8"
            style={{
                paddingTop: 'max(1rem, env(safe-area-inset-top))',
                paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom))'
            }}
        >
            <div className="w-full max-w-3xl space-y-4 sm:space-y-5">
                {/* Compact Branded Nav Bar */}
                <div className="flex items-center justify-between gap-3">
                    <ArenaBrandMark size="sm" theme="light" />
                    <button
                        type="button"
                        onClick={handleBackClick}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-slate-600 hover:text-slate-900 hover:border-slate-300 text-xs font-bold shadow-sm transition-colors"
                    >
                        <ArrowLeft size={14} aria-hidden="true" />
                        <span className="truncate max-w-[140px] sm:max-w-none">{backTargetLabel}</span>
                    </button>
                </div>

                {/* Main Content Container */}
                <div className="bg-white rounded-2xl sm:rounded-3xl border border-slate-200 shadow-sm p-4 sm:p-6 space-y-4">
                    {/* Header */}
                    <div className="border-b border-slate-100 pb-3.5">
                        {selectedSeason ? (
                            <div>
                                <div className="flex flex-wrap items-center gap-1.5 mb-1">
                                    <span className="text-[11px] font-bold text-emerald-700">
                                        {selectedParent?.name || 'Tournament'}
                                    </span>
                                    {selectedSeason.seasonYear && (
                                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                                            IPL {selectedSeason.seasonYear}
                                        </span>
                                    )}
                                </div>
                                <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
                                    {selectedSeason.seasonName || `Season ${selectedSeason.seasonNumber ?? selectedSeason.season ?? 1}`}
                                </h1>
                                <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                                    Enter the season access code to claim or view your franchise.
                                </p>
                            </div>
                        ) : routeParentId ? (
                            <div>
                                <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
                                    {selectedParent?.name || 'Tournament Seasons'}
                                </h1>
                                <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                                    {selectedParent?.description || 'Choose an active or historical season to enter.'}
                                </p>
                            </div>
                        ) : (
                            <div>
                                <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
                                    Tournaments
                                </h1>
                                <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                                    Select a competition to view your accessible seasons.
                                </p>
                            </div>
                        )}
                    </div>

                    {error && !selectedSeason && (
                        <PageErrorState
                            title="Could not load tournaments"
                            message={error}
                            onRetry={loadData}
                            retrying={loading}
                        />
                    )}

                    {/* ACCESS CODE FORM */}
                    {selectedSeason ? (
                        <form onSubmit={handleJoinSeason} className="max-w-md mx-auto py-2 space-y-3.5">
                            <div className="space-y-1">
                                <label htmlFor="season-access-code" className="text-[11px] font-bold text-slate-600 uppercase tracking-wider ml-0.5 block">
                                    Season Access Code
                                </label>
                                <div className="relative">
                                    <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" size={16} aria-hidden="true" />
                                    <input
                                        id="season-access-code"
                                        type="text"
                                        value={accessCode}
                                        onChange={(e) => {
                                            setAccessCode(e.target.value);
                                            if (error) setError('');
                                        }}
                                        className="w-full min-h-[44px] pl-9 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500 text-sm font-semibold text-slate-900 placeholder:text-slate-400"
                                        placeholder="Enter access code"
                                        autoFocus
                                        required
                                    />
                                </div>
                            </div>

                            {error && (
                                <div role="alert" className="p-2.5 bg-red-50 border border-red-200 text-red-700 font-semibold text-xs rounded-xl flex items-center gap-2">
                                    <AlertCircle size={15} className="shrink-0" aria-hidden="true" />
                                    <span>{error}</span>
                                </div>
                            )}

                            <button
                                type="submit"
                                disabled={joining || !accessCode.trim()}
                                className="w-full min-h-[46px] py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold text-sm rounded-xl shadow-sm transition-colors"
                            >
                                {joining ? 'Verifying...' : 'Verify & Enter Season'}
                            </button>
                        </form>
                    ) : routeParentId ? (
                        /* STEP 2: CHILD SEASONS */
                        <div className="space-y-3">
                            {loading ? (
                                <p className="text-center text-slate-500 py-8 text-sm font-semibold">Loading seasons...</p>
                            ) : seasons.length === 0 ? (
                                <div className="text-center py-8 px-4 rounded-2xl bg-slate-50 border border-dashed border-slate-200 space-y-2.5">
                                    <p className="text-slate-800 font-bold text-sm">
                                        No accessible seasons in {selectedParent?.name || 'this tournament'}.
                                    </p>
                                    <p className="text-xs text-slate-500">
                                        Ask an administrator to open a season or grant access.
                                    </p>
                                    {userRole === 'admin' && (
                                        <button
                                            type="button"
                                            onClick={() => navigate(`/admin/tournaments/${routeParentId}/seasons`)}
                                            className="px-4 py-2 bg-emerald-600 text-white text-xs font-bold rounded-xl hover:bg-emerald-700"
                                        >
                                            Manage Seasons in Admin
                                        </button>
                                    )}
                                </div>
                            ) : (
                                seasons.map(s => {
                                    const sNum = s.seasonNumber ?? s.season ?? 1;
                                    const sTitle = s.seasonName || `Season ${sNum}`;
                                    const showSeasonNumBadge = !isRedundantSeasonLabel(sTitle, sNum);
                                    const phaseMeta = getSeasonPhaseMeta(s.displayKey || s.seasonPhase || 'NOT_STARTED');
                                    const isHistorical = Boolean(
                                        s.isReadOnly || s.seasonPhase === 'SEASON_ENDED' || s.status === 'CLOSED' || s.status === 'ARCHIVED'
                                    );
                                    const actionLabel = s.recommendedAction?.label || (isHistorical ? 'View History' : 'Enter');

                                    return (
                                        <div
                                            key={s._id}
                                            role="button"
                                            tabIndex={0}
                                            onClick={() => handleSeasonClick(s)}
                                            onKeyDown={(e) => handleCardKeyDown(e, () => handleSeasonClick(s))}
                                            className={`p-3.5 sm:p-4 rounded-2xl border transition-all cursor-pointer focus:outline-none focus:ring-2 focus:ring-emerald-500/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3 group ${
                                                isHistorical
                                                    ? 'bg-slate-50/80 border-slate-200 hover:border-slate-400'
                                                    : 'bg-white border-slate-200 hover:border-emerald-500 hover:shadow-sm'
                                            }`}
                                        >
                                            <div className="flex items-start gap-3 min-w-0">
                                                <div
                                                    className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                                                        isHistorical
                                                            ? 'bg-slate-200/80 text-slate-600'
                                                            : 'bg-emerald-50 text-emerald-600'
                                                    }`}
                                                >
                                                    {isHistorical ? <Eye size={19} aria-hidden="true" /> : <Trophy size={19} aria-hidden="true" />}
                                                </div>
                                                <div className="min-w-0 flex-1">
                                                    <div className="flex flex-wrap items-center gap-1.5">
                                                        <h2 className="font-black text-slate-900 text-sm sm:text-base leading-snug truncate">
                                                            {sTitle}
                                                        </h2>
                                                        {showSeasonNumBadge && (
                                                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200">
                                                                S{sNum}
                                                            </span>
                                                        )}
                                                        {s.seasonYear && (
                                                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                                                                IPL {s.seasonYear}
                                                            </span>
                                                        )}
                                                    </div>

                                                    <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                                                        <span className={`inline-flex items-center gap-1 text-[10px] sm:text-[11px] font-bold px-2 py-0.5 rounded-full border ${phaseMeta.lightBadgeClass}`}>
                                                            {s.isLive && <Radio size={11} className="animate-pulse text-red-600" aria-hidden="true" />}
                                                            {s.displayLabel || phaseMeta.label}
                                                        </span>
                                                        {isHistorical && (
                                                            <span className="text-[10px] font-bold uppercase text-slate-600 bg-slate-200/70 px-2 py-0.5 rounded-full">
                                                                Historical · Read-Only
                                                            </span>
                                                        )}
                                                        {s.assignedTeamCode && (
                                                            <span className="text-[10px] sm:text-[11px] font-bold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                                                                Franchise: {s.assignedTeamCode}
                                                            </span>
                                                        )}
                                                    </div>

                                                    {(s.endedAt || s.announcements?.length > 0) && (
                                                        <div className="flex flex-wrap gap-x-3 gap-y-1 mt-1.5 text-[11px] text-slate-500">
                                                            {s.endedAt && (
                                                                <span className="inline-flex items-center gap-1">
                                                                    <Calendar size={11} aria-hidden="true" /> Ended {formatDisplayDate(s.endedAt)}
                                                                </span>
                                                            )}
                                                            {s.announcements?.length > 0 && (
                                                                <span className="inline-flex items-center gap-1 text-purple-700 font-semibold truncate max-w-full">
                                                                    <Megaphone size={11} className="shrink-0" aria-hidden="true" />
                                                                    <span className="truncate">{s.announcements[0].message}</span>
                                                                </span>
                                                            )}
                                                        </div>
                                                    )}
                                                </div>
                                            </div>

                                            <div className="flex items-center justify-end gap-2 shrink-0">
                                                {userRole === 'admin' && !s.isDefaultLegacy && !isHistorical && (
                                                    <button
                                                        type="button"
                                                        onClick={(e) => handleDeleteSeason(e, s._id)}
                                                        className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                                                        aria-label={`Delete ${sTitle}`}
                                                        title="Delete Season"
                                                    >
                                                        <Trash2 size={16} aria-hidden="true" />
                                                    </button>
                                                )}
                                                <span
                                                    className={`px-3 py-1.5 rounded-xl text-xs font-bold inline-flex items-center gap-1 transition-colors whitespace-nowrap ${
                                                        isHistorical
                                                            ? 'bg-slate-200/80 text-slate-800 group-hover:bg-slate-800 group-hover:text-white'
                                                            : 'bg-emerald-50 text-emerald-800 group-hover:bg-emerald-600 group-hover:text-white'
                                                    }`}
                                                >
                                                    {actionLabel}
                                                    <ArrowRight size={13} aria-hidden="true" />
                                                </span>
                                            </div>
                                        </div>
                                    );
                                })
                            )}
                        </div>
                    ) : (
                        /* STEP 1: PARENT TOURNAMENTS */
                        <div className="space-y-3">
                            {loading ? (
                                <p className="text-center text-slate-500 py-8 text-sm font-semibold">Loading tournaments...</p>
                            ) : parentTournaments.length === 0 ? (
                                <div className="text-center py-8 px-4 rounded-2xl bg-slate-50 border border-dashed border-slate-200">
                                    <p className="text-slate-800 font-bold text-sm mb-1">No Tournaments Available</p>
                                    <p className="text-xs text-slate-500">Ask an administrator to create a tournament and open a season.</p>
                                </div>
                            ) : (
                                parentTournaments.map(p => {
                                    const latest = p.latestSeason;
                                    const phaseMeta = latest
                                        ? getSeasonPhaseMeta(latest.displayKey || latest.seasonPhase || 'NOT_STARTED')
                                        : null;
                                    const count = Number(p.seasonsCount || 0);

                                    return (
                                        <div
                                            key={p._id}
                                            role="button"
                                            tabIndex={0}
                                            onClick={() => navigate(`/tournaments/${p._id}/seasons`)}
                                            onKeyDown={(e) => handleCardKeyDown(e, () => navigate(`/tournaments/${p._id}/seasons`))}
                                            className="p-3.5 sm:p-4 bg-white border border-slate-200 rounded-2xl hover:border-emerald-500 hover:shadow-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40 cursor-pointer transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3 group"
                                        >
                                            <div className="flex items-start gap-3 min-w-0">
                                                <div className="w-10 h-10 rounded-xl bg-slate-900 text-emerald-400 flex items-center justify-center shrink-0">
                                                    <Layers size={19} aria-hidden="true" />
                                                </div>
                                                <div className="min-w-0">
                                                    <h2 className="font-black text-slate-900 text-sm sm:text-base leading-snug truncate">
                                                        {p.name}
                                                    </h2>
                                                    {p.description && (
                                                        <p className="text-xs text-slate-500 mt-0.5 line-clamp-1">{p.description}</p>
                                                    )}
                                                    <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                                                        <span className="text-[10px] sm:text-[11px] font-bold text-slate-700 bg-slate-100 px-2 py-0.5 rounded-full border border-slate-200">
                                                            {count} Season{count === 1 ? '' : 's'}
                                                        </span>
                                                        {p.activeSeasonsCount > 0 && (
                                                            <span className="text-[10px] sm:text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                                                                {p.activeSeasonsCount} Active
                                                            </span>
                                                        )}
                                                        {p.hasJoinedSeason && (
                                                            <span className="text-[10px] sm:text-[11px] font-bold text-blue-700 bg-blue-50 px-2 py-0.5 rounded-full border border-blue-200">
                                                                Joined
                                                            </span>
                                                        )}
                                                        {latest && phaseMeta && (
                                                            <span className={`inline-flex items-center gap-1 text-[10px] sm:text-[11px] font-bold px-2 py-0.5 rounded-full border ${phaseMeta.lightBadgeClass}`}>
                                                                {latest.isLive && <Radio size={11} className="animate-pulse text-red-600" aria-hidden="true" />}
                                                                Latest: S{latest.seasonNumber || 1}
                                                                {latest.seasonYear ? ` (${latest.seasonYear})` : ''} · {latest.displayLabel || phaseMeta.label}
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>

                                            <span className="self-end sm:self-center shrink-0 px-3 py-1.5 rounded-xl bg-emerald-50 group-hover:bg-emerald-600 group-hover:text-white text-emerald-800 text-xs font-bold inline-flex items-center gap-1 transition-colors whitespace-nowrap">
                                                View Seasons <ArrowRight size={13} aria-hidden="true" />
                                            </span>
                                        </div>
                                    );
                                })
                            )}

                            {userRole === 'admin' && (
                                <button
                                    type="button"
                                    onClick={() => setShowCreateModal(true)}
                                    className="w-full p-3.5 border-2 border-dashed border-slate-300 rounded-2xl hover:border-emerald-500 hover:bg-emerald-50/50 transition-all flex items-center justify-center gap-2 text-slate-600 hover:text-emerald-700 text-sm font-bold"
                                >
                                    <Plus size={18} aria-hidden="true" /> Create Parent Tournament
                                </button>
                            )}
                        </div>
                    )}
                </div>
            </div>

            {showCreateModal && (
                <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
                    <div className="bg-white rounded-3xl p-5 sm:p-6 max-w-md w-full max-h-[90dvh] overflow-y-auto shadow-2xl">
                        <h2 className="text-lg sm:text-xl font-black text-slate-900 mb-1">New Parent Tournament</h2>
                        <p className="text-xs text-slate-500 mb-4">Create an IPL competition container, then add seasons inside it.</p>

                        <form onSubmit={handleCreateParentTournament} className="space-y-3.5">
                            <div>
                                <label htmlFor="new-parent-name" className="text-[11px] font-bold text-slate-600 uppercase ml-0.5 block mb-1">
                                    Tournament Name
                                </label>
                                <input
                                    id="new-parent-name"
                                    type="text"
                                    value={createName}
                                    onChange={(e) => setCreateName(e.target.value)}
                                    className="w-full min-h-[42px] px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500/40 outline-none text-sm font-bold text-slate-900"
                                    placeholder="e.g. IPL Fantasy League"
                                    required
                                />
                            </div>
                            <div>
                                <label htmlFor="new-parent-desc" className="text-[11px] font-bold text-slate-600 uppercase ml-0.5 block mb-1">
                                    Description (Optional)
                                </label>
                                <input
                                    id="new-parent-desc"
                                    type="text"
                                    value={createDescription}
                                    onChange={(e) => setCreateDescription(e.target.value)}
                                    className="w-full min-h-[42px] px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500/40 outline-none text-sm text-slate-900"
                                    placeholder="Competition overview"
                                />
                            </div>
                            <div>
                                <label htmlFor="new-parent-mode" className="text-[11px] font-bold text-slate-600 uppercase ml-0.5 block mb-1">
                                    Default Team Selection Mode
                                </label>
                                <select
                                    id="new-parent-mode"
                                    value={createMode}
                                    onChange={(e) => setCreateMode(e.target.value)}
                                    className="w-full min-h-[42px] px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500/40 outline-none text-sm font-bold text-slate-900"
                                >
                                    <option value="USER_CHOICE">User Choice (Classic)</option>
                                    <option value="ADMIN_ASSIGN">Admin Assignment (Locked)</option>
                                </select>
                            </div>

                            {error && <div className="p-2.5 bg-red-50 text-red-700 font-semibold text-xs rounded-xl">{error}</div>}

                            <div className="flex gap-2.5 pt-1">
                                <button
                                    type="button"
                                    onClick={() => setShowCreateModal(false)}
                                    className="flex-1 py-2.5 text-slate-600 text-sm font-bold hover:bg-slate-100 rounded-xl transition"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={creating}
                                    className="flex-1 py-2.5 bg-emerald-600 text-white text-sm font-bold rounded-xl hover:bg-emerald-700 transition disabled:bg-slate-300"
                                >
                                    {creating ? 'Creating...' : 'Create Tournament'}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            <ConfirmDialog
                open={Boolean(confirmDeleteSeasonId)}
                title="Delete Season"
                description="Only this child season's isolated records will be permanently removed. Historical data in other seasons and parent tournament settings will remain untouched. This cannot be undone."
                confirmLabel="Delete Season"
                variant="danger"
                loading={deletingSeason}
                onConfirm={confirmSeasonDeletion}
                onCancel={() => !deletingSeason && setConfirmDeleteSeasonId(null)}
            />

            {endedPopupData && (
                <SeasonEndedModal
                    tournament={endedPopupData.tournament}
                    parentTournament={endedPopupData.parentTournament}
                    nextSeason={endedPopupData.nextSeason}
                    onEnterNewSeason={handlePopupEnterNewSeason}
                    onViewPreviousSeason={handlePopupViewPrevious}
                    onClose={() => setEndedPopupData(null)}
                />
            )}
        </div>
    );
};

export default TournamentSelectPage;
