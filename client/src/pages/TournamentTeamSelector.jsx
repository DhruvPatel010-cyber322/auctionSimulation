import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate, useParams, useSearchParams, Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import {
    Shield,
    ArrowRight,
    ArrowLeft,
    Check,
    X as XIcon,
    Edit2,
    Eye,
    Lock,
    RefreshCw,
    Clock,
    Trophy
} from 'lucide-react';
import TeamSelector from '../components/TeamSelector';
import ArenaBrandMark from '../components/ArenaBrandMark';
import SeasonEndedModal from '../components/SeasonEndedModal';
import { getSeasonEntryStatus, enterHistoricalSeason } from '../services/api';
import { getTeamLogo } from '../utils/teamLogos';
import {
    applyOptimisticTeamAssignment,
    normalizeFranchiseCode,
    resolveAssignedTeamState,
    shouldPollFranchiseLobby
} from '../utils/franchiseAssignment';
import { clearReturnTo, consumeReturnTo, saveReturnTo } from '../utils/seasonSession';
import { PageErrorState } from '../components/FormFeedback';
import { extractApiError } from '../utils/errorHandling';
import notify from '../utils/notify';
import { API_BASE_URL as API_URL } from '../config';

function resolvePhasePrimaryAction(seasonPhase, isReadOnly) {
    if (isReadOnly || seasonPhase === 'SEASON_ENDED') {
        return { label: 'View Historical Board', route: '/points-table' };
    }
    if (seasonPhase === 'RETENTION_STARTED') {
        return { label: 'Open Retention Center', route: '/retention' };
    }
    if (seasonPhase === 'AUCTION_STARTED') {
        return { label: 'Enter Live Auction', route: '/auction' };
    }
    if (seasonPhase === 'TOURNAMENT_IN_PROGRESS' || seasonPhase === 'TOURNAMENT_UPCOMING') {
        return { label: 'Open Points Table', route: '/points-table' };
    }
    return { label: 'Enter Franchise Dashboard', route: '/dashboard' };
}

const TournamentTeamSelector = () => {
    const { id: tournamentId } = useParams();
    const [searchParams] = useSearchParams();
    const navigate = useNavigate();
    const { refreshUser } = useAuth();
    const bottomRef = React.useRef(null);

    useEffect(() => {
        const returnToParam = searchParams.get('returnTo');
        if (returnToParam) {
            saveReturnTo(returnToParam, 'admin');
        }
    }, [searchParams]);
    const requestIdRef = React.useRef(0);
    const activeSeasonRef = React.useRef(tournamentId);
    const silentInFlightRef = React.useRef(false);

    const [teams, setTeams] = useState([]);
    const [initialLoading, setInitialLoading] = useState(true);
    const [selectedTeam, setSelectedTeam] = useState(null);
    const [loading, setLoading] = useState(false);
    const [refreshing, setRefreshing] = useState(false);
    const [error, setError] = useState('');
    const [entryStatus, setEntryStatus] = useState(null);
    const [endedPopupOpen, setEndedPopupOpen] = useState(false);

    const [seasonMeta, setSeasonMeta] = useState({
        seasonName: null,
        seasonNumber: null,
        parentTournamentName: null
    });
    const [selectionMode, setSelectionMode] = useState('USER_CHOICE');
    const [assignmentPending, setAssignmentPending] = useState(false);
    const [myAssignedTeam, setMyAssignedTeam] = useState(null);

    const [isAdmin, setIsAdmin] = useState(false);
    const [joinedUsers, setJoinedUsers] = useState([]);
    const [assignLoading, setAssignLoading] = useState(false);
    const [adminSelectingForUser, setAdminSelectingForUser] = useState(null);

    const applyTeamsPayload = useCallback((data) => {
        const next = resolveAssignedTeamState(data);
        setTeams(next.teams);
        setSelectionMode(next.selectionMode);
        setIsAdmin(next.isAdmin);
        setJoinedUsers(next.joinedUsers);
        setSeasonMeta(next.seasonMeta);
        setMyAssignedTeam(next.myAssignedTeam);
        setAssignmentPending(next.assignmentPending);
    }, []);

    const fetchTeams = useCallback(async ({ silent = false } = {}) => {
        const firebaseToken = localStorage.getItem('token');
        if (!firebaseToken) {
            navigate('/email-login');
            return;
        }

        if (silent && silentInFlightRef.current) return;
        const requestedSeasonId = tournamentId;
        const reqId = ++requestIdRef.current;

        if (silent) {
            silentInFlightRef.current = true;
            setRefreshing(true);
        } else {
            setInitialLoading(true);
            setError('');
        }

        try {
            const res = await fetch(`${API_URL}/api/v2/auth/seasons/${requestedSeasonId}/teams`, {
                headers: { 'Authorization': `Bearer ${firebaseToken}` }
            });
            const data = await res.json().catch(() => null);

            if (reqId !== requestIdRef.current || activeSeasonRef.current !== requestedSeasonId) {
                return;
            }

            if (!res.ok) {
                throw new Error(data?.message || `Failed to load team availability (${res.status})`);
            }
            if (!Array.isArray(data?.teams)) {
                throw new Error('Invalid team list response from server');
            }

            applyTeamsPayload(data);

            if (!silent) {
                try {
                    const statusRes = await getSeasonEntryStatus(requestedSeasonId);
                    if (reqId !== requestIdRef.current || activeSeasonRef.current !== requestedSeasonId) {
                        return;
                    }
                    setEntryStatus(statusRes);
                    if (statusRes?.shouldShowEndedPopup) {
                        setEndedPopupOpen(true);
                    }
                } catch (statusErr) {
                    if (reqId !== requestIdRef.current || activeSeasonRef.current !== requestedSeasonId) {
                        return;
                    }
                    if (statusErr.response?.status === 403) {
                        setError(statusErr.response?.data?.message || 'Not authorized for this tournament.');
                    }
                }
            }
        } catch (err) {
            if (!silent && reqId === requestIdRef.current && activeSeasonRef.current === requestedSeasonId) {
                console.error(err);
                setError(extractApiError(err, 'Failed to load team availability').message);
            }
        } finally {
            if (silent) {
                silentInFlightRef.current = false;
                if (activeSeasonRef.current === requestedSeasonId) {
                    setRefreshing(false);
                }
            } else if (reqId === requestIdRef.current && activeSeasonRef.current === requestedSeasonId) {
                setInitialLoading(false);
            }
        }
    }, [tournamentId, navigate, applyTeamsPayload]);

    useEffect(() => {
        activeSeasonRef.current = tournamentId;
        requestIdRef.current += 1;
        silentInFlightRef.current = false;
        setTeams([]);
        setSelectedTeam(null);
        setMyAssignedTeam(null);
        setAssignmentPending(false);
        setEntryStatus(null);
        setEndedPopupOpen(false);
        setAdminSelectingForUser(null);
        setJoinedUsers([]);
        setSeasonMeta({ seasonName: null, seasonNumber: null, parentTournamentName: null });
        setError('');
        fetchTeams({ silent: false });
    }, [tournamentId, fetchTeams]);

    const isReadOnly = Boolean(entryStatus?.isReadOnly);

    // Poll cleanly for assignment/reassignment/unassignment updates on active seasons
    useEffect(() => {
        const { shouldPoll, intervalMs } = shouldPollFranchiseLobby({
            isReadOnly,
            initialLoading,
            isAdmin,
            selectionMode,
            assignmentPending
        });
        if (!shouldPoll) return;

        const interval = setInterval(() => {
            if (typeof document === 'undefined' || document.visibilityState === 'visible') {
                fetchTeams({ silent: true });
            }
        }, intervalMs);
        return () => clearInterval(interval);
    }, [isReadOnly, initialLoading, isAdmin, selectionMode, assignmentPending, fetchTeams]);

    // Refresh immediately when returning to tab or restoring from browser bfcache (Back/Forward)
    useEffect(() => {
        const handlePageShow = () => {
            fetchTeams({ silent: true });
        };
        const handleVisibilityChange = () => {
            if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
                fetchTeams({ silent: true });
            }
        };
        window.addEventListener('pageshow', handlePageShow);
        document.addEventListener('visibilitychange', handleVisibilityChange);
        return () => {
            window.removeEventListener('pageshow', handlePageShow);
            document.removeEventListener('visibilitychange', handleVisibilityChange);
        };
    }, [fetchTeams]);

    const enterHistoricalBoard = async () => {
        setLoading(true);
        try {
            const histRes = await enterHistoricalSeason(tournamentId);
            if (histRes?.token && histRes?.team) {
                localStorage.setItem('token', histRes.token);
                localStorage.setItem('user', JSON.stringify(histRes.team));
                refreshUser?.();
                const target = consumeReturnTo('/points-table', histRes.team.role);
                window.location.href = target;
            } else {
                notify.error(histRes?.message || 'Unable to enter historical board.');
                setLoading(false);
            }
        } catch (histErr) {
            notify.error(extractApiError(histErr, 'Unable to open historical board.').message);
            setLoading(false);
        }
    };

    const handleTeamSelect = async (manualTeamId = null, targetRoute = '/points-table') => {
        const teamIdToUse = typeof manualTeamId === 'string'
            ? manualTeamId
            : (selectedTeam?.code || selectedTeam?.id);
        if (!teamIdToUse) return;

        setLoading(true);
        setError('');

        const firebaseToken = localStorage.getItem('token');
        if (!firebaseToken) {
            navigate('/email-login');
            return;
        }

        try {
            const res = await fetch(`${API_URL}/api/v2/auth/seasons/${tournamentId}/select-team`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${firebaseToken}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ teamCode: teamIdToUse })
            });
            const data = await res.json();

            if (res.ok) {
                localStorage.setItem('token', data.token);
                localStorage.setItem('user', JSON.stringify(data.team));
                refreshUser?.();
                const target = consumeReturnTo(targetRoute, data.team?.role);
                window.location.href = target;
            } else {
                setError(data.message || 'Team Selection Failed');
                setLoading(false);
                if (res.status === 403 || res.status === 409) {
                    fetchTeams({ silent: true });
                }
            }
        } catch (err) {
            console.error(err);
            setError(err.message || 'Network error while entering season.');
            setLoading(false);
        }
    };

    const handleWatchAuction = async () => {
        setLoading(true);
        setError('');
        const firebaseToken = localStorage.getItem('token');
        if (!firebaseToken) {
            navigate('/email-login');
            return;
        }

        try {
            const res = await fetch(`${API_URL}/api/v2/auth/seasons/${tournamentId}/watch`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${firebaseToken}` }
            });
            const data = await res.json();

            if (res.ok) {
                localStorage.setItem('token', data.token);
                localStorage.setItem('user', JSON.stringify(data.team));
                refreshUser?.();
                const target = consumeReturnTo('/points-table', 'spectator');
                window.location.href = target;
            } else {
                setError(data.message || 'Failed to enter watch mode');
                setLoading(false);
            }
        } catch {
            setError('Network error while entering spectator mode.');
            setLoading(false);
        }
    };

    const handleAdminProceed = async () => {
        setLoading(true);
        setError('');
        const firebaseToken = localStorage.getItem('token');
        if (!firebaseToken) {
            navigate('/email-login');
            return;
        }

        try {
            const res = await fetch(`${API_URL}/api/v2/auth/admin/login`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${firebaseToken}` }
            });
            const data = await res.json();

            if (res.ok) {
                clearReturnTo();
                localStorage.setItem('token', data.token);
                localStorage.setItem('user', JSON.stringify(data.user));
                refreshUser?.();
                window.location.href = '/admin';
            } else {
                setError(data.message || 'Failed to authenticate as admin');
                setLoading(false);
            }
        } catch {
            setError('Network error while authenticating.');
            setLoading(false);
        }
    };

    const confirmAdminAssign = async () => {
        if (!adminSelectingForUser || !selectedTeam) return;

        setAssignLoading(true);
        setError('');
        const firebaseToken = localStorage.getItem('token');
        try {
            const res = await fetch(`${API_URL}/api/v2/auth/seasons/${tournamentId}/assign-team`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${firebaseToken}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ userId: adminSelectingForUser, teamCode: selectedTeam.id })
            });

            if (res.ok) {
                const chosenCode = normalizeFranchiseCode(selectedTeam.code || selectedTeam.id);
                const next = applyOptimisticTeamAssignment(teams, joinedUsers, adminSelectingForUser, chosenCode);
                setJoinedUsers(next.joinedUsers);
                setTeams(next.teams);
                setAdminSelectingForUser(null);
                setSelectedTeam(null);
                notify.success('Franchise assigned.');
                await fetchTeams({ silent: true });
            } else {
                const errData = await res.json().catch(() => null);
                setError(errData?.message || 'Failed to assign team');
            }
        } catch {
            setError('Network error while assigning team.');
        } finally {
            setAssignLoading(false);
        }
    };

    const startAdminSelection = (userId) => {
        setAdminSelectingForUser(userId);
        setSelectedTeam(null);
        setError('');
        setTimeout(() => {
            bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
        }, 100);
    };

    const cancelAdminSelection = () => {
        setAdminSelectingForUser(null);
        setSelectedTeam(null);
    };

    const seasonYear = entryStatus?.tournament?.seasonYear || null;
    const seasonPhase = entryStatus?.tournament?.seasonPhase || 'NOT_STARTED';
    const backUrl = entryStatus?.parentTournament?._id
        ? `/tournaments/${entryStatus.parentTournament._id}/seasons`
        : '/tournaments';
    const backLabel = entryStatus?.parentTournament?.name || seasonMeta.parentTournamentName || 'Seasons';
    const selectedSeasonDisplay = seasonMeta.seasonName || entryStatus?.tournament?.seasonName || 'Selected Season';
    const primaryAction = resolvePhasePrimaryAction(seasonPhase, isReadOnly);

    const isAssignedUserView = Boolean(myAssignedTeam && !isAdmin);
    const isWaitingUserView = Boolean(assignmentPending && !isAdmin && !myAssignedTeam);
    const isSelectionGridView = Boolean(!isWaitingUserView && !isAssignedUserView && (!isReadOnly || isAdmin));

    return (
        <div
            className="min-h-[100dvh] bg-slate-50 flex flex-col items-center px-3.5 sm:px-6 py-4 sm:py-8 pb-28"
            style={{
                paddingTop: 'max(1rem, env(safe-area-inset-top))',
                paddingBottom: selectedTeam || adminSelectingForUser ? '7rem' : 'max(2rem, env(safe-area-inset-bottom))'
            }}
        >
            <div className="w-full max-w-5xl space-y-4">
                {/* Branded Top Bar (zero overlapping absolute links) */}
                <div className="flex items-center justify-between gap-3">
                    <ArenaBrandMark size="sm" theme="light" />
                    <Link
                        to={backUrl}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-slate-600 hover:text-slate-900 hover:border-slate-300 text-xs font-bold shadow-sm transition-colors"
                    >
                        <ArrowLeft size={14} aria-hidden="true" />
                        <span className="truncate max-w-[140px] sm:max-w-none">{backLabel}</span>
                    </Link>
                </div>

                {error && (
                    <PageErrorState
                        title="Could not load season teams"
                        message={error}
                        onRetry={() => fetchTeams({ silent: false })}
                        retrying={initialLoading}
                    />
                )}

                {/* Historical Read-Only Season Banner */}
                {isReadOnly && (
                    <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-start gap-2.5 text-amber-900">
                            <Lock size={18} className="shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
                            <div>
                                <p className="font-bold text-sm">Historical Season · Read-Only</p>
                                <p className="text-xs text-amber-800 mt-0.5">
                                    Assignments are locked. You can review final squads, auctions, and leaderboards.
                                </p>
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={enterHistoricalBoard}
                            disabled={loading}
                            className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs inline-flex items-center justify-center gap-1.5 shrink-0 disabled:opacity-50"
                        >
                            <Eye size={14} aria-hidden="true" />
                            View Historical Board
                        </button>
                    </div>
                )}

                {initialLoading ? (
                    <div className="bg-white rounded-3xl border border-slate-200 p-10 text-center">
                        <div className="w-8 h-8 border-4 border-emerald-600 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
                        <p className="text-sm font-semibold text-slate-500">Loading season lobby...</p>
                    </div>
                ) : (
                    <>
                        {/* CASE A: ASSIGNED FRANCHISE */}
                        {isAssignedUserView && (
                            <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-5 sm:p-8 max-w-lg mx-auto w-full text-center space-y-5">
                                <div>
                                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold uppercase tracking-wider mb-2">
                                        Your Franchise
                                    </span>
                                    <p className="text-xs text-slate-500 font-medium">
                                        {selectedSeasonDisplay}
                                        {seasonYear ? ` · IPL ${seasonYear}` : ''}
                                    </p>
                                </div>

                                <div className="w-20 h-20 sm:w-24 sm:h-24 mx-auto rounded-2xl bg-slate-50 border border-slate-200 p-2 flex items-center justify-center shadow-sm">
                                    {getTeamLogo(myAssignedTeam.code || myAssignedTeam.id, myAssignedTeam.logo) ? (
                                        <img
                                            src={getTeamLogo(myAssignedTeam.code || myAssignedTeam.id, myAssignedTeam.logo)}
                                            alt={myAssignedTeam.name}
                                            className="w-full h-full object-contain"
                                        />
                                    ) : (
                                        <span className="text-2xl font-black text-slate-700">{myAssignedTeam.code || myAssignedTeam.id}</span>
                                    )}
                                </div>

                                <div>
                                    <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
                                        {myAssignedTeam.name}
                                    </h1>
                                    <p className="text-xs font-bold text-slate-400 uppercase tracking-wider mt-0.5">
                                        {myAssignedTeam.code || myAssignedTeam.id}
                                    </p>
                                </div>

                                <div className="space-y-2.5 pt-1">
                                    <button
                                        type="button"
                                        disabled={loading}
                                        onClick={() =>
                                            isReadOnly
                                                ? enterHistoricalBoard()
                                                : handleTeamSelect(myAssignedTeam.id, primaryAction.route)
                                        }
                                        className="w-full min-h-[46px] px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm rounded-xl shadow-sm flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
                                    >
                                        <span>{loading ? 'Entering...' : primaryAction.label}</span>
                                        {!loading && <ArrowRight size={16} aria-hidden="true" />}
                                    </button>

                                    <div className="grid grid-cols-2 gap-2">
                                        {primaryAction.route !== '/points-table' && (
                                            <button
                                                type="button"
                                                disabled={loading}
                                                onClick={() =>
                                                    isReadOnly
                                                        ? enterHistoricalBoard()
                                                        : handleTeamSelect(myAssignedTeam.id, '/points-table')
                                                }
                                                className="min-h-[40px] px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs rounded-xl transition-colors"
                                            >
                                                Points Table
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            disabled={loading}
                                            onClick={() =>
                                                isReadOnly
                                                    ? enterHistoricalBoard()
                                                    : handleTeamSelect(myAssignedTeam.id, '/teams')
                                            }
                                            className={`min-h-[40px] px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs rounded-xl transition-colors ${
                                                primaryAction.route === '/points-table' ? 'col-span-2' : ''
                                            }`}
                                        >
                                            View Squads
                                        </button>
                                    </div>
                                </div>
                            </div>
                        )}

                        {/* CASE B: WAITING FOR ADMIN ASSIGNMENT */}
                        {isWaitingUserView && (
                            <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6 sm:p-8 max-w-md mx-auto w-full text-center space-y-4">
                                <div className="w-14 h-14 mx-auto rounded-2xl bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center">
                                    <Clock size={26} aria-hidden="true" />
                                </div>
                                <div>
                                    <h1 className="text-xl font-black text-slate-900">Waiting for Team Assignment</h1>
                                    <p className="text-xs sm:text-sm text-slate-600 mt-1.5 leading-relaxed">
                                        You&apos;ve joined <strong>{selectedSeasonDisplay}</strong>. The tournament administrator must assign your franchise before you can bid or manage a squad.
                                    </p>
                                </div>

                                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-100 text-slate-600 text-[11px] font-semibold">
                                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                                    Auto-checking assignment status
                                </div>

                                <div className="space-y-2 pt-2">
                                    <button
                                        type="button"
                                        onClick={() => fetchTeams({ silent: true })}
                                        disabled={refreshing}
                                        className="w-full min-h-[44px] px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs sm:text-sm rounded-xl inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
                                    >
                                        <RefreshCw size={15} className={refreshing ? 'animate-spin' : ''} aria-hidden="true" />
                                        {refreshing ? 'Checking...' : 'Check Assignment Now'}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handleWatchAuction}
                                        disabled={loading}
                                        className="w-full min-h-[42px] px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs sm:text-sm rounded-xl inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                                    >
                                        <Eye size={15} aria-hidden="true" />
                                        {loading ? 'Opening...' : 'Watch as Spectator'}
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* ADMIN ASSIGNMENT PANEL */}
                        {isAdmin && (
                            <div className="bg-white rounded-2xl sm:rounded-3xl border border-slate-200 shadow-sm p-4 sm:p-6 space-y-4">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div>
                                        <h1 className="text-lg sm:text-xl font-black text-slate-900 flex items-center gap-2">
                                            <Shield size={18} className="text-emerald-600" aria-hidden="true" />
                                            Admin Assignment Panel
                                        </h1>
                                        <p className="text-xs text-slate-500">
                                            {selectedSeasonDisplay}
                                            {seasonYear ? ` · IPL ${seasonYear}` : ''}
                                        </p>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={handleAdminProceed}
                                        disabled={loading}
                                        className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl inline-flex items-center gap-1.5 shrink-0"
                                    >
                                        Admin Dashboard <ArrowRight size={14} aria-hidden="true" />
                                    </button>
                                </div>

                                {joinedUsers.length === 0 ? (
                                    <p className="text-xs text-slate-500 py-3">No participants have joined this season yet.</p>
                                ) : (
                                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                                        {joinedUsers.map(u => {
                                            const isBeingEdited = adminSelectingForUser === u.userId;
                                            const displayLabel = u.username || u.name || 'User';
                                            return (
                                                <div
                                                    key={u.userId}
                                                    className={`p-3 rounded-xl flex items-center justify-between gap-2 border transition-all ${
                                                        isBeingEdited
                                                            ? 'bg-amber-50 border-amber-400 ring-1 ring-amber-400'
                                                            : 'bg-slate-50 border-slate-200'
                                                    }`}
                                                >
                                                    <div className="flex items-center gap-2.5 min-w-0">
                                                        <div className="w-8 h-8 rounded-lg bg-slate-900 text-emerald-400 flex items-center justify-center font-black text-xs shrink-0">
                                                            {displayLabel.substring(0, 2).toUpperCase()}
                                                        </div>
                                                        <div className="min-w-0">
                                                            <p className="font-bold text-xs text-slate-900 truncate">{displayLabel}</p>
                                                            <p className={`text-[10px] font-bold uppercase ${u.teamCode ? 'text-emerald-700' : 'text-slate-400'}`}>
                                                                {u.teamCode || 'Unassigned'}
                                                            </p>
                                                        </div>
                                                    </div>

                                                    {!isBeingEdited ? (
                                                        <button
                                                            type="button"
                                                            onClick={() => startAdminSelection(u.userId)}
                                                            className="p-2 rounded-lg bg-white border border-slate-200 text-slate-600 hover:text-slate-900 hover:border-slate-300"
                                                            title={`Assign franchise to ${displayLabel}`}
                                                            aria-label={`Assign franchise to ${displayLabel}`}
                                                        >
                                                            <Edit2 size={14} aria-hidden="true" />
                                                        </button>
                                                    ) : (
                                                        <span className="px-2 py-0.5 bg-amber-100 text-amber-800 text-[10px] font-bold rounded-full shrink-0">
                                                            Selecting
                                                        </span>
                                                    )}
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        )}

                        {/* CASE C: TEAM SELECTION GRID */}
                        {isSelectionGridView && (
                            <div className="bg-white rounded-2xl sm:rounded-3xl border border-slate-200 shadow-sm p-4 sm:p-6 space-y-4">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div>
                                        <h1 className="text-lg sm:text-2xl font-black text-slate-900 flex items-center gap-2">
                                            <Trophy size={20} className="text-emerald-600 shrink-0" aria-hidden="true" />
                                            <span>{adminSelectingForUser ? 'Assign a Franchise' : 'Select Your Franchise'}</span>
                                        </h1>
                                        <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                                            {adminSelectingForUser
                                                ? 'Pick a team from the grid below to assign to the selected participant.'
                                                : `${selectedSeasonDisplay}${seasonYear ? ` · IPL ${seasonYear}` : ''} — choose an available team to join.`}
                                        </p>
                                    </div>
                                    {!isAdmin && (
                                        <button
                                            type="button"
                                            onClick={handleWatchAuction}
                                            disabled={loading}
                                            className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold inline-flex items-center gap-1.5 shrink-0 disabled:opacity-50"
                                        >
                                            <Eye size={14} aria-hidden="true" />
                                            Spectator Mode
                                        </button>
                                    )}
                                </div>

                                <TeamSelector
                                    teams={teams}
                                    selectedTeam={selectedTeam}
                                    onSelect={(team) => {
                                        setSelectedTeam(team);
                                        setError('');
                                    }}
                                    isAdminMode={Boolean(adminSelectingForUser)}
                                />
                            </div>
                        )}
                    </>
                )}

                <div ref={bottomRef} />
            </div>

            {/* Sticky User Selection Confirmation Footer */}
            {selectedTeam && !isAdmin && (
                <div
                    className="fixed bottom-0 left-0 right-0 z-50 bg-white/95 backdrop-blur-md border-t border-slate-200 shadow-2xl px-4 py-3"
                    style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
                >
                    <div className="max-w-5xl mx-auto flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                            <div className="w-10 h-10 rounded-xl bg-slate-50 border border-slate-200 p-1 shrink-0 flex items-center justify-center">
                                {getTeamLogo(selectedTeam.code || selectedTeam.id, selectedTeam.logo) ? (
                                    <img
                                        src={getTeamLogo(selectedTeam.code || selectedTeam.id, selectedTeam.logo)}
                                        alt={selectedTeam.name}
                                        className="w-full h-full object-contain"
                                    />
                                ) : (
                                    <span className="text-xs font-black text-slate-700">{selectedTeam.code || selectedTeam.id}</span>
                                )}
                            </div>
                            <div className="min-w-0">
                                <p className="text-[10px] font-bold text-slate-400 uppercase leading-none">Joining As</p>
                                <p className="text-sm sm:text-base font-black text-slate-900 truncate">{selectedTeam.name}</p>
                            </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                            <button
                                type="button"
                                onClick={() => setSelectedTeam(null)}
                                className="px-3.5 py-2.5 rounded-xl font-bold text-xs text-slate-600 hover:bg-slate-100"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={() => handleTeamSelect()}
                                disabled={loading}
                                className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-xs sm:text-sm inline-flex items-center gap-1.5 disabled:opacity-60"
                            >
                                {loading ? 'Joining...' : 'Confirm'} <ArrowRight size={15} aria-hidden="true" />
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Sticky Admin Assignment Confirmation Footer */}
            {adminSelectingForUser && (
                <div
                    className="fixed bottom-0 left-0 right-0 z-50 bg-slate-900 text-white border-t border-slate-700 shadow-2xl px-4 py-3"
                    style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
                >
                    <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2 text-xs sm:text-sm min-w-0">
                            <span className="text-slate-400 font-semibold">Assign</span>
                            <strong className="text-white truncate">
                                {joinedUsers.find(u => u.userId === adminSelectingForUser)?.username ||
                                    joinedUsers.find(u => u.userId === adminSelectingForUser)?.name}
                            </strong>
                            <ArrowRight size={14} className="text-slate-500 shrink-0" aria-hidden="true" />
                            <strong className={selectedTeam ? 'text-emerald-400 truncate' : 'text-slate-500 italic'}>
                                {selectedTeam ? selectedTeam.name : 'Pick a team'}
                            </strong>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                            <button
                                type="button"
                                onClick={cancelAdminSelection}
                                className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold inline-flex items-center gap-1"
                            >
                                <XIcon size={14} aria-hidden="true" /> Cancel
                            </button>
                            <button
                                type="button"
                                onClick={confirmAdminAssign}
                                disabled={!selectedTeam || assignLoading}
                                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-700 disabled:text-slate-400 text-white text-xs font-bold inline-flex items-center gap-1"
                            >
                                <Check size={14} aria-hidden="true" /> {assignLoading ? 'Saving...' : 'Assign'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {endedPopupOpen && entryStatus?.tournament && (
                <SeasonEndedModal
                    tournament={entryStatus.tournament}
                    parentTournament={entryStatus.parentTournament}
                    nextSeason={entryStatus.nextSeason}
                    onEnterNewSeason={(res) => {
                        setEndedPopupOpen(false);
                        const nextSeason = res?.nextSeason;
                        if (!nextSeason) return;
                        if (res.nextSeasonJoined) {
                            navigate(`/seasons/${nextSeason._id}/teams`);
                        } else if (nextSeason.tournamentId || entryStatus?.parentTournament?._id) {
                            const parentId = nextSeason.tournamentId || entryStatus.parentTournament._id;
                            navigate(`/tournaments/${parentId}/seasons?select=${nextSeason._id}`);
                        } else {
                            navigate(`/tournaments?select=${nextSeason._id}`);
                        }
                    }}
                    onViewPreviousSeason={(promptRes, histRes) => {
                        setEndedPopupOpen(false);
                        if (histRes?.token && histRes?.team) {
                            localStorage.setItem('token', histRes.token);
                            localStorage.setItem('user', JSON.stringify(histRes.team));
                            refreshUser?.();
                            const target = consumeReturnTo('/points-table', histRes.team.role);
                            window.location.href = target;
                        }
                    }}
                    onClose={() => navigate(backUrl)}
                />
            )}
        </div>
    );
};

export default TournamentTeamSelector;
