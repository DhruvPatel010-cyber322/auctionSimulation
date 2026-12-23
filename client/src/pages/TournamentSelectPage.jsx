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
    Layers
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
import { useAuth } from '../context/AuthContext';
import SeasonEndedModal from '../components/SeasonEndedModal';
import ConfirmDialog from '../components/admin/ConfirmDialog';
import { PageErrorState } from '../components/FormFeedback';
import { extractApiError, retryReadOperation } from '../utils/errorHandling';
import notify from '../utils/notify';

const TournamentSelectPage = () => {
    const navigate = useNavigate();
    const { tournamentId: routeParentId } = useParams();
    const [searchParams, setSearchParams] = useSearchParams();
    const { refreshUser } = useAuth();

    // Step 1: Parent Tournaments list
    const [parentTournaments, setParentTournaments] = useState([]);
    // Step 2: Child Seasons for selected Parent Tournament
    const [selectedParent, setSelectedParent] = useState(null);
    const [seasons, setSeasons] = useState([]);

    const [loading, setLoading] = useState(true);
    const [selectedSeason, setSelectedSeason] = useState(null);
    const [accessCode, setAccessCode] = useState('');
    const [error, setError] = useState('');
    const [userRole, setUserRole] = useState(null);

    // Season Ended First-Time Popup State (strictly within same parent tournament)
    const [endedPopupData, setEndedPopupData] = useState(null);

    // Admin Quick Create Parent Tournament Modal (on Step 1)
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
        try {
            const userPromise = fetch(`${API_URL}/api/v2/auth/profile-status`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (routeParentId) {
                // Step 2: Fetch ONLY seasons under this selected Parent Tournament
                const [seasonsRes, userRes] = await Promise.all([
                    retryReadOperation(() => getUserTournamentSeasons(routeParentId, false)),
                    userPromise
                ]);
                setSelectedParent(seasonsRes?.tournament || null);
                const loadedSeasons = seasonsRes?.seasons || [];
                setSeasons(loadedSeasons);

                if (userRes.ok) {
                    const userData = await userRes.json();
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
                // Step 1: Fetch authorized Parent Tournaments
                const [parentsRes, userRes] = await Promise.all([
                    retryReadOperation(() => getUserParentTournaments(false)),
                    userPromise
                ]);
                setSelectedParent(null);
                setSeasons([]);
                setSelectedSeason(null);
                const loadedParents = parentsRes?.tournaments || [];
                setParentTournaments(loadedParents);

                if (userRes.ok) {
                    const userData = await userRes.json();
                    setUserRole(userData.role || 'user');
                }
            }
        } catch (err) {
            console.error('Failed to load tournament/season explorer data', err);
            const parsed = extractApiError(err, 'Failed to load tournaments.');
            setError(parsed.message);
        } finally {
            setLoading(false);
        }
    }, [routeParentId, navigate, searchParams]);

    useEffect(() => {
        loadData();
    }, [loadData]);

    const openHistoricalReadOnly = async (seasonId) => {
        const histRes = await enterHistoricalSeason(seasonId);
        if (histRes?.token && histRes?.team) {
            localStorage.setItem('token', histRes.token);
            localStorage.setItem('user', JSON.stringify(histRes.team));
            refreshUser?.();
            window.location.href = '/points-table';
        }
    };

    const handleJoinSeason = async (e, bypassCode = false, targetSeason = null) => {
        if (e) e.preventDefault();
        setError('');

        const s = targetSeason || selectedSeason;
        if (!s) return;

        const token = localStorage.getItem('token');
        try {
            const res = await fetch(`${API_URL}/api/v2/auth/seasons/${s._id}/join`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ accessCode: bypassCode ? '' : accessCode })
            });
            const data = await res.json();

            if (res.ok) {
                if (data.autoLogin && data.token) {
                    localStorage.setItem('token', data.token);
                    localStorage.setItem('user', JSON.stringify(data.team));
                    refreshUser?.();
                    window.location.href = '/points-table';
                } else {
                    navigate(`/seasons/${s._id}/teams`);
                }
            } else {
                setError(data.message || 'Invalid Access Code');
            }
        } catch {
            setError('Failed to join season');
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
            window.location.href = '/points-table';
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

    return (
        <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4 py-10">
            <div className="bg-white p-6 md:p-8 rounded-3xl shadow-xl w-full max-w-3xl border border-gray-100">
                <div className="text-center mb-8">
                    {selectedSeason ? (
                        <div className="flex flex-col items-center">
                            <button
                                onClick={() => {
                                    setSelectedSeason(null);
                                    setSearchParams({});
                                }}
                                className="text-sm text-gray-400 hover:text-gray-600 mb-4"
                            >
                                &larr; Back to {selectedParent?.name || 'Seasons'}
                            </button>
                            <span className="text-xs font-black uppercase tracking-wider text-indigo-600 bg-indigo-50 px-3 py-1 rounded-full mb-2">
                                {selectedParent?.name || 'Tournament'} · Season {selectedSeason.seasonNumber ?? selectedSeason.season ?? 1}
                            </span>
                            <h1 className="text-2xl font-black text-gray-900 mb-1">
                                {selectedSeason.seasonName || `Season ${selectedSeason.seasonNumber ?? selectedSeason.season ?? 1}`}
                            </h1>
                            <p className="text-gray-500 text-sm">Enter Access Code to join and select your franchise</p>
                        </div>
                    ) : routeParentId ? (
                        <>
                            <div className="flex items-center justify-between mb-3">
                                <button
                                    onClick={() => navigate('/tournaments')}
                                    className="flex items-center gap-1 text-xs font-bold text-gray-500 hover:text-gray-800 transition"
                                >
                                    <ArrowLeft size={14} /> All Tournaments
                                </button>
                                <span className="text-[10px] font-black text-indigo-600 uppercase tracking-widest bg-indigo-50 px-2.5 py-1 rounded-full">
                                    Step 2 · Choose Season
                                </span>
                            </div>
                            <h1 className="text-2xl md:text-3xl font-black text-gray-900 mb-1">
                                {selectedParent?.name || 'Tournament Seasons'}
                            </h1>
                            <p className="text-gray-500 text-sm">
                                {selectedParent?.description || 'Select a season inside this tournament to enter or review history.'}
                            </p>
                        </>
                    ) : (
                        <>
                            <div className="flex items-center justify-between mb-3">
                                <button
                                    onClick={() => navigate('/main-menu')}
                                    className="flex items-center gap-1 text-xs font-bold text-gray-400 hover:text-gray-600 transition"
                                >
                                    <ArrowLeft size={14} /> Main Menu
                                </button>
                                <span className="text-[10px] font-black text-blue-600 uppercase tracking-widest bg-blue-50 px-2.5 py-1 rounded-full">
                                    Step 1 · Select Tournament
                                </span>
                            </div>
                            <h1 className="text-2xl md:text-3xl font-black text-gray-900 mb-1">Tournaments</h1>
                            <p className="text-gray-500 text-sm">
                                Choose a competition first, then pick your active or historical season inside it.
                            </p>
                        </>
                    )}
                </div>

                {error && !selectedSeason && (
                    <PageErrorState
                        className="mb-5"
                        title="Could not load tournaments"
                        message={error}
                        onRetry={loadData}
                        retrying={loading}
                    />
                )}

                {selectedSeason ? (
                    <form onSubmit={handleJoinSeason} className="max-w-md mx-auto space-y-4">
                        <div className="space-y-1">
                            <label className="text-xs font-bold text-gray-500 uppercase ml-1">Season Access Code</label>
                            <div className="relative">
                                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={18} />
                                <input
                                    type="text"
                                    value={accessCode}
                                    onChange={(e) => setAccessCode(e.target.value)}
                                    className="w-full pl-10 pr-4 py-3 bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 transition-all font-medium text-black"
                                    placeholder="Enter Code"
                                    required
                                />
                            </div>
                        </div>
                        {error && <div className="p-3 bg-red-50 text-red-600 font-bold text-center rounded-lg text-sm">{error}</div>}
                        <button type="submit" className="w-full py-3 bg-blue-600 text-white font-bold rounded-xl hover:bg-blue-700 transition">
                            Verify &amp; Enter Season
                        </button>
                    </form>
                ) : routeParentId ? (
                    /* STEP 2: Child Seasons strictly scoped to selected Parent Tournament */
                    <div className="grid grid-cols-1 gap-4">
                        {loading ? (
                            <p className="text-center text-gray-500 py-6 font-semibold">Loading seasons...</p>
                        ) : seasons.length === 0 ? (
                            <div className="text-center py-8 px-4 rounded-2xl bg-gray-50 border border-gray-200 space-y-3">
                                <p className="text-gray-700 font-bold">No Seasons Available in {selectedParent?.name || 'this tournament'}</p>
                                <p className="text-xs text-gray-500">Ask an administrator to create a season inside this tournament.</p>
                                {userRole === 'admin' && (
                                    <button
                                        onClick={() => navigate(`/admin/tournaments/${routeParentId}/seasons`)}
                                        className="px-4 py-2 bg-blue-600 text-white text-xs font-bold rounded-xl hover:bg-blue-700"
                                    >
                                        Create Season in Admin Workspace
                                    </button>
                                )}
                            </div>
                        ) : (
                            seasons.map(s => {
                                const sNum = s.seasonNumber ?? s.season ?? 1;
                                const phaseMeta = getSeasonPhaseMeta(s.displayKey || s.seasonPhase || 'NOT_STARTED');
                                const actionLabel = s.recommendedAction?.label || (s.isReadOnly ? 'View History' : 'Enter Season');

                                return (
                                    <div
                                        key={s._id}
                                        onClick={() => handleSeasonClick(s)}
                                        className="p-5 md:p-6 border border-gray-200 rounded-2xl hover:border-blue-500 hover:shadow-md cursor-pointer transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-4 group"
                                    >
                                        <div className="flex items-start gap-4">
                                            <div className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 ${s.isReadOnly ? 'bg-gray-100 text-gray-600' : 'bg-blue-50 text-blue-600'}`}>
                                                {s.isReadOnly ? <Eye size={22} /> : <Trophy size={22} />}
                                            </div>
                                            <div>
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <span className="text-xs font-black uppercase tracking-wider text-indigo-700 bg-indigo-50 px-2.5 py-0.5 rounded-full border border-indigo-100">
                                                        Season {sNum}
                                                    </span>
                                                    <span className={`inline-flex items-center gap-1 text-xs font-bold px-2.5 py-0.5 rounded-full border ${phaseMeta.lightBadgeClass}`}>
                                                        {s.isLive && <Radio size={12} className="animate-pulse text-red-600" />}
                                                        {s.displayLabel || phaseMeta.label}
                                                    </span>
                                                    {s.isReadOnly && (
                                                        <span className="text-[10px] font-bold uppercase text-gray-500 bg-gray-100 px-2 py-0.5 rounded-full border border-gray-200">
                                                            Read-Only
                                                        </span>
                                                    )}
                                                </div>

                                                <h3 className="font-black text-gray-900 text-lg mt-1.5">
                                                    {s.seasonName || `Season ${sNum}`}
                                                </h3>

                                                <div className="flex flex-wrap gap-3 mt-2 text-[11px] text-gray-500">
                                                    {s.assignedTeamCode && (
                                                        <span className="font-bold text-emerald-700">Your Team: {s.assignedTeamCode}</span>
                                                    )}
                                                    {s.endedAt && (
                                                        <span className="inline-flex items-center gap-1">
                                                            <Calendar size={11} /> Ended {formatDisplayDate(s.endedAt)}
                                                        </span>
                                                    )}
                                                    {s.announcements?.length > 0 && (
                                                        <span className="inline-flex items-center gap-1 text-purple-700 font-semibold">
                                                            <Megaphone size={11} /> {s.announcements[0].message}
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        </div>

                                        <div className="flex items-center justify-end gap-2 shrink-0">
                                            {userRole === 'admin' && !s.isDefaultLegacy && !s.isReadOnly && (
                                                <button
                                                    onClick={(e) => handleDeleteSeason(e, s._id)}
                                                    className="p-2 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-full transition"
                                                    title="Delete Season"
                                                >
                                                    <Trash2 size={18} />
                                                </button>
                                            )}
                                            <span className="px-3.5 py-2 rounded-xl bg-gray-100 group-hover:bg-blue-600 group-hover:text-white text-gray-800 text-xs font-bold inline-flex items-center gap-1.5 transition-colors">
                                                {actionLabel}
                                                <ArrowRight size={14} />
                                            </span>
                                        </div>
                                    </div>
                                );
                            })
                        )}
                    </div>
                ) : (
                    /* STEP 1: Parent Tournaments list */
                    <div className="grid grid-cols-1 gap-4">
                        {loading ? (
                            <p className="text-center text-gray-500 py-6 font-semibold">Loading tournaments...</p>
                        ) : parentTournaments.length === 0 ? (
                            <div className="text-center py-8 px-4 rounded-2xl bg-gray-50 border border-gray-200">
                                <p className="text-gray-700 font-bold mb-1">No Tournaments Available</p>
                                <p className="text-xs text-gray-500">Ask an administrator to create a tournament and open a season.</p>
                            </div>
                        ) : (
                            parentTournaments.map(p => {
                                const latest = p.latestSeason;
                                const phaseMeta = latest ? getSeasonPhaseMeta(latest.displayKey || latest.seasonPhase || 'NOT_STARTED') : null;

                                return (
                                    <div
                                        key={p._id}
                                        onClick={() => navigate(`/tournaments/${p._id}/seasons`)}
                                        className="p-5 md:p-6 border border-gray-200 rounded-2xl hover:border-blue-500 hover:shadow-md cursor-pointer transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-4 group"
                                    >
                                        <div className="flex items-start gap-4">
                                            <div className="w-12 h-12 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                                                <Layers size={22} />
                                            </div>
                                            <div>
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <span className="text-xs font-black uppercase tracking-wider text-indigo-700 bg-indigo-50 px-2.5 py-0.5 rounded-full border border-indigo-100">
                                                        {p.seasonsCount || 0} Season{p.seasonsCount === 1 ? '' : 's'}
                                                    </span>
                                                    {p.activeSeasonsCount > 0 && (
                                                        <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-200">
                                                            {p.activeSeasonsCount} Active
                                                        </span>
                                                    )}
                                                    {p.hasJoinedSeason && (
                                                        <span className="text-[11px] font-bold text-blue-700 bg-blue-50 px-2.5 py-0.5 rounded-full border border-blue-200">
                                                            Joined
                                                        </span>
                                                    )}
                                                    {latest && phaseMeta && (
                                                        <span className={`inline-flex items-center gap-1 text-xs font-bold px-2.5 py-0.5 rounded-full border ${phaseMeta.lightBadgeClass}`}>
                                                            {latest.isLive && <Radio size={12} className="animate-pulse text-red-600" />}
                                                            Latest: S{latest.seasonNumber || 1} · {latest.displayLabel || phaseMeta.label}
                                                        </span>
                                                    )}
                                                </div>

                                                <h3 className="font-black text-gray-900 text-lg mt-1.5">{p.name}</h3>
                                                {p.description && (
                                                    <p className="text-xs font-medium text-gray-500 mt-0.5">{p.description}</p>
                                                )}
                                            </div>
                                        </div>

                                        <div className="flex items-center justify-end shrink-0">
                                            <span className="px-3.5 py-2 rounded-xl bg-gray-100 group-hover:bg-blue-600 group-hover:text-white text-gray-800 text-xs font-bold inline-flex items-center gap-1.5 transition-colors">
                                                View Seasons <ArrowRight size={14} />
                                            </span>
                                        </div>
                                    </div>
                                );
                            })
                        )}

                        {userRole === 'admin' && (
                            <button
                                onClick={() => setShowCreateModal(true)}
                                className="p-5 border-2 border-dashed border-gray-300 rounded-2xl hover:border-blue-500 hover:bg-blue-50 cursor-pointer transition-all flex items-center justify-center group gap-2 text-gray-500 hover:text-blue-600 font-bold"
                            >
                                <Plus size={22} /> Create New Parent Tournament
                            </button>
                        )}
                    </div>
                )}
            </div>

            {showCreateModal && (
                <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
                    <div className="bg-white rounded-3xl p-5 sm:p-8 max-w-md w-full max-h-[90dvh] overflow-y-auto shadow-2xl animate-in zoom-in-95">
                        <h2 className="text-2xl font-black text-gray-900 mb-2">New IPL Parent Tournament</h2>
                        <p className="text-gray-500 mb-6">Create an IPL competition container, then add Season 1, 2, 3+ inside it.</p>

                        <form onSubmit={handleCreateParentTournament} className="space-y-4">
                            <div>
                                <label className="text-xs font-bold text-gray-500 uppercase ml-1">Tournament Name</label>
                                <input
                                    type="text"
                                    value={createName}
                                    onChange={(e) => setCreateName(e.target.value)}
                                    className="w-full px-4 py-3 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none font-bold text-black"
                                    placeholder="e.g. IPL Fantasy League"
                                    required
                                />
                            </div>
                            <div>
                                <label className="text-xs font-bold text-gray-500 uppercase ml-1">Description (Optional)</label>
                                <input
                                    type="text"
                                    value={createDescription}
                                    onChange={(e) => setCreateDescription(e.target.value)}
                                    className="w-full px-4 py-3 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none font-medium text-black"
                                    placeholder="Competition overview"
                                />
                            </div>
                            <div>
                                <label className="text-xs font-bold text-gray-500 uppercase ml-1">Default Team Selection Mode</label>
                                <select
                                    value={createMode}
                                    onChange={(e) => setCreateMode(e.target.value)}
                                    className="w-full px-4 py-3 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none font-bold text-black"
                                >
                                    <option value="USER_CHOICE">User Choice (Classic)</option>
                                    <option value="ADMIN_ASSIGN">Admin Assignment (Locked)</option>
                                </select>
                            </div>

                            {error && <div className="p-3 bg-red-50 text-red-600 font-bold text-sm rounded-lg">{error}</div>}

                            <div className="flex gap-3 pt-2">
                                <button
                                    type="button"
                                    onClick={() => setShowCreateModal(false)}
                                    className="flex-1 py-3 text-gray-500 font-bold hover:bg-gray-50 rounded-xl transition"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={creating}
                                    className="flex-1 py-3 bg-blue-600 text-white font-bold rounded-xl hover:bg-blue-700 transition disabled:bg-gray-400"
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
