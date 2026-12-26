import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useSocket } from '../context/SocketContext';
import { getTeams } from '../services/api';
import { formatCurrency } from '../utils/formatCurrency';
import { Trophy, Plane, User, ChevronDown } from 'lucide-react';
import { cn } from '../lib/utils';
import { useAuth } from '../context/AuthContext';
import { API_BASE_URL as API_URL } from '../config';
import TeamLogo from '../components/TeamLogo';
import PlayerAvatar from '../components/PlayerAvatar';
import { PageErrorState } from '../components/FormFeedback';
import EmptyState from '../components/admin/EmptyState';
import { extractApiError, retryReadOperation } from '../utils/errorHandling';

const ROLE_ORDER = ['Batsman', 'Wicket Keeper', 'All Rounder', 'Bowler'];

function getGroupedPlayers(players) {
    const groups = {
        Batsman: [],
        'Wicket Keeper': [],
        'All Rounder': [],
        Bowler: []
    };
    if (!Array.isArray(players)) return groups;

    players.forEach(p => {
        if (!p || p.status === 'REPLACED') return;
        let role = p.role;
        if (role === 'Wicketkeeper') role = 'Wicket Keeper';
        if (role === 'All-Rounder') role = 'All Rounder';
        if (groups[role]) {
            groups[role].push(p);
        } else {
            if (!groups.Others) groups.Others = [];
            groups.Others.push(p);
        }
    });
    return groups;
}

const TeamsPage = () => {
    const { socket } = useSocket();
    const { user } = useAuth();
    const [teams, setTeams] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [squadError, setSquadError] = useState('');
    const [selectedTeam, setSelectedTeam] = useState(null);
    const [collapsedRoles, setCollapsedRoles] = useState({});
    const [squadReloadTick, setSquadReloadTick] = useState(0);

    const activeSeasonId = user?.seasonId || user?.tournamentId || (
        user?.role === 'admin' ? sessionStorage.getItem('admin_selected_season_id') : null
    );

    const fetchTeams = useCallback(async ({ preserveSelection = false } = {}) => {
        if (!preserveSelection) {
            setLoading(true);
            setLoadError('');
        }
        try {
            let data = [];
            let serverMyTeamCode = null;
            const token = localStorage.getItem('token');

            if (activeSeasonId && token) {
                const payload = await retryReadOperation(async () => {
                    const res = await fetch(`${API_URL}/api/v2/auth/seasons/${activeSeasonId}/teams`, {
                        headers: { 'Authorization': `Bearer ${token}` }
                    });
                    const resData = await res.json().catch(() => ({}));
                    if (!res.ok) {
                        const err = new Error(resData?.message || 'Failed to load season teams.');
                        err.response = { status: res.status, data: resData };
                        throw err;
                    }
                    return {
                        teams: resData.teams || [],
                        myTeamCode: resData.myTeamCode || null
                    };
                });
                data = payload.teams;
                serverMyTeamCode = payload.myTeamCode;
            } else {
                data = await retryReadOperation(() => getTeams());
            }

            setTeams(data);

            if (preserveSelection) {
                setSelectedTeam(prev => {
                    if (!prev) return prev;
                    const prevCode = String(prev.code || prev.id || '').toUpperCase();
                    const updated = data.find(t => String(t.code || t.id || '').toUpperCase() === prevCode);
                    if (!updated) return prev;
                    return {
                        ...prev,
                        ...updated,
                        playersBought: prev.playersBought || updated.playersBought,
                        playing11: prev.playing11 || updated.playing11
                    };
                });
                return;
            }

            const myCode = user?.code || user?.teamCode || serverMyTeamCode;
            if (myCode) {
                const targetCode = String(myCode).trim().toUpperCase();
                const myTeam = data.find(t => String(t.code || t.id || '').toUpperCase() === targetCode);
                if (myTeam) setSelectedTeam(myTeam);
                else if (data.length > 0) setSelectedTeam(data[0]);
            } else if (data.length > 0) {
                setSelectedTeam(data[0]);
            }
        } catch (err) {
            if (!preserveSelection) {
                console.error('Failed to fetch teams', err);
                setLoadError(extractApiError(err, 'Failed to load teams. Please retry.').message);
            }
        } finally {
            if (!preserveSelection) {
                setLoading(false);
            }
        }
    }, [activeSeasonId, user?.code, user?.teamCode]);

    useEffect(() => {
        fetchTeams();

        if (!socket) return;
        const handleUpdate = (state) => {
            if (state?.seasonId && activeSeasonId && String(state.seasonId) !== String(activeSeasonId)) {
                return;
            }
            if (Array.isArray(state.teams)) {
                setTeams(prev =>
                    state.teams.map(t => {
                        const incomingCode = String(t.code || t.id || '').toUpperCase();
                        const existing = prev.find(
                            p => String(p.code || p.id || '').toUpperCase() === incomingCode
                        ) || {};
                        const resolvedOwner = t.ownerUsername || existing.ownerUsername || null;
                        return {
                            ...existing,
                            ...t,
                            playersBought: existing.playersBought || t.playersBought,
                            playing11: existing.playing11 || t.playing11,
                            budget: t.remainingPurse ?? t.budget,
                            logo: t.logo || existing.logo,
                            ownerUsername: resolvedOwner,
                            isTaken: Boolean(t.isTaken || existing.isTaken || resolvedOwner)
                        };
                    })
                );

                setSelectedTeam(prev => {
                    if (!prev) return null;
                    const prevCode = String(prev.code || prev.id || '').toUpperCase();
                    const updated = state.teams.find(
                        t => String(t.code || t.id || '').toUpperCase() === prevCode
                    );
                    if (!updated) return prev;
                    const resolvedOwner = updated.ownerUsername || prev.ownerUsername || null;
                    return {
                        ...prev,
                        ...updated,
                        budget: updated.remainingPurse ?? updated.budget,
                        logo: updated.logo || prev.logo,
                        ownerUsername: resolvedOwner,
                        isTaken: Boolean(updated.isTaken || prev.isTaken || resolvedOwner)
                    };
                });
            }
        };

        const handleTeamTaken = (data) => {
            if (data?.seasonId && activeSeasonId && String(data.seasonId) !== String(activeSeasonId)) {
                return;
            }
            const targetCode = String(data?.teamCode || '').toUpperCase();
            if (!targetCode) return;
            setTeams(prev => prev.map(t => {
                if (String(t.code || t.id || '').toUpperCase() === targetCode) {
                    return { ...t, isTaken: true, ownerUsername: data.ownerUsername };
                }
                return t;
            }));
            setSelectedTeam(prev => {
                if (prev && String(prev.code || prev.id || '').toUpperCase() === targetCode) {
                    return { ...prev, isTaken: true, ownerUsername: data.ownerUsername };
                }
                return prev;
            });
        };

        const handleTeamAssignmentChanged = (data) => {
            if (data?.seasonId && activeSeasonId && String(data.seasonId) !== String(activeSeasonId)) {
                return;
            }
            fetchTeams({ preserveSelection: true });
        };

        socket.on('auction:state', handleUpdate);
        socket.on('auction:sync', handleUpdate);
        socket.on('tournament:team_taken', handleTeamTaken);
        socket.on('tournament:team_assigned', handleTeamAssignmentChanged);
        socket.on('tournament:team_freed', handleTeamAssignmentChanged);
        socket.emit('auction:request_sync');

        return () => {
            socket.off('auction:state', handleUpdate);
            socket.off('auction:sync', handleUpdate);
            socket.off('tournament:team_taken', handleTeamTaken);
            socket.off('tournament:team_assigned', handleTeamAssignmentChanged);
            socket.off('tournament:team_freed', handleTeamAssignmentChanged);
        };
    }, [socket, activeSeasonId, fetchTeams]);

    // Fetch populated squad on demand per selected team
    const selectedTeamCode = selectedTeam?.id || selectedTeam?.code || null;
    useEffect(() => {
        if (!selectedTeam || !selectedTeamCode) return;
        const token = localStorage.getItem('token');
        if (!activeSeasonId || !token) return;

        if (
            Array.isArray(selectedTeam.playersBought) &&
            selectedTeam.playersBought.length > 0 &&
            typeof selectedTeam.playersBought[0] === 'object' &&
            Array.isArray(selectedTeam.replacementHistory) &&
            squadReloadTick === 0
        ) {
            return;
        }

        let cancelled = false;
        const fetchSquad = async () => {
            setSquadError('');
            try {
                const res = await fetch(
                    `${API_URL}/api/v2/auth/seasons/${activeSeasonId}/teams/${selectedTeamCode}/squad`,
                    { headers: { 'Authorization': `Bearer ${token}` } }
                );
                const data = await res.json().catch(() => ({}));
                if (cancelled) return;
                if (!res.ok) {
                    setSquadError(data?.message || 'Unable to load squad details for this team.');
                    return;
                }
                setSelectedTeam(prev => {
                    if (!prev) return prev;
                    const id = prev.id || prev.code;
                    if (String(id).toLowerCase() !== String(selectedTeamCode).toLowerCase()) return prev;
                    return {
                        ...prev,
                        playersBought: data.players || [],
                        replacementHistory: Array.isArray(data.replacementHistory) ? data.replacementHistory : []
                    };
                });
            } catch (e) {
                if (!cancelled) {
                    console.error('Failed to fetch squad for team:', selectedTeamCode, e);
                    setSquadError('Network error while loading squad details.');
                }
            }
        };
        fetchSquad();
        return () => {
            cancelled = true;
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedTeamCode, activeSeasonId, squadReloadTick]);

    const groupedPlayers = useMemo(
        () => (selectedTeam ? getGroupedPlayers(selectedTeam.playersBought) : {}),
        [selectedTeam]
    );

    const roleCategories = useMemo(() => {
        const keys = [...ROLE_ORDER];
        if (groupedPlayers.Others?.length > 0) keys.push('Others');
        return keys;
    }, [groupedPlayers]);

    // Reset collapse preferences cleanly when switching team: populated expanded, empty collapsed
    useEffect(() => {
        if (!selectedTeamCode) return;
        setCollapsedRoles({});
    }, [selectedTeamCode]);

    if (loading) {
        return <div className="p-10 text-center text-gray-400 text-sm font-bold animate-pulse">Loading Teams...</div>;
    }

    const isRoleExpanded = (category, count) => {
        if (Object.prototype.hasOwnProperty.call(collapsedRoles, category)) {
            return Boolean(collapsedRoles[category]);
        }
        return count > 0;
    };

    const toggleRoleSection = (category, currentExpanded) => {
        setCollapsedRoles(prev => ({ ...prev, [category]: !currentExpanded }));
    };

    const maxSquad = Number(selectedTeam?.maxSquadSize || 25);
    const maxOS = Number(selectedTeam?.maxOverseas || 8);

    return (
        <div className="flex flex-col space-y-3 sm:space-y-5 pb-10">
            {/* Compact Franchise Selector Bar (pills on mobile, clean cards on desktop) */}
            <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-2 sm:p-3">
                <div className="flex gap-1.5 sm:gap-2.5 overflow-x-auto scrollbar-hide snap-x py-0.5">
                    {teams.map(team => {
                        const code = String(team.code || team.id || '').toUpperCase();
                        const isSelected = String(selectedTeam?.code || selectedTeam?.id || '').toUpperCase() === code;
                        return (
                            <button
                                key={team.id || code}
                                type="button"
                                onClick={() => setSelectedTeam(team)}
                                className={cn(
                                    'flex-shrink-0 snap-start border transition-all flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl md:flex-col md:w-24 md:p-2.5 md:rounded-2xl md:gap-1.5',
                                    isSelected
                                        ? 'bg-emerald-50 border-emerald-500 ring-1 ring-emerald-500 text-emerald-900 shadow-sm'
                                        : 'bg-gray-50 border-gray-200/80 text-gray-700 hover:bg-gray-100'
                                )}
                            >
                                <div className="w-6 h-6 md:w-10 md:h-10 rounded-full bg-white border border-gray-200 p-0.5 overflow-hidden shrink-0">
                                    <TeamLogo
                                        team={team}
                                        code={code}
                                        className="w-full h-full object-contain rounded-full"
                                        fallbackClassName="w-full h-full text-[9px] font-black text-gray-500"
                                    />
                                </div>
                                <span className="text-xs font-black tracking-wide whitespace-nowrap">{code}</span>
                            </button>
                        );
                    })}
                </div>
            </div>

            {selectedTeam ? (
                <div className="space-y-3 sm:space-y-5">
                    {/* Compact Franchise Summary (tight desktop layout, compact mobile) */}
                    <div className="bg-white rounded-2xl p-3.5 sm:p-4 lg:p-5 shadow-sm border border-gray-100 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3.5 lg:gap-6">
                        <div className="flex items-center gap-3 sm:gap-4 min-w-0">
                            <div className="w-12 h-12 sm:w-14 sm:h-14 flex-shrink-0 bg-gray-50 rounded-xl border border-gray-200 p-1.5 flex items-center justify-center">
                                <TeamLogo
                                    team={selectedTeam}
                                    className="w-full h-full object-contain"
                                    fallbackClassName="w-full h-full text-base font-black text-gray-400"
                                />
                            </div>
                            <div className="min-w-0">
                                <h1 className="text-lg sm:text-2xl font-black text-gray-900 tracking-tight leading-tight break-words">
                                    {selectedTeam.name}
                                </h1>
                                <div className="mt-1 flex flex-wrap items-center gap-2">
                                    {selectedTeam.ownerUsername ? (
                                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-gray-900 text-white rounded-full font-bold text-[11px]">
                                            <User size={11} className="text-blue-400" />
                                            @{selectedTeam.ownerUsername}
                                        </span>
                                    ) : (
                                        <span className="inline-flex px-2.5 py-0.5 bg-gray-100 text-gray-500 rounded-full font-bold text-[10px] uppercase tracking-wider">
                                            No Owner
                                        </span>
                                    )}
                                </div>
                            </div>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3 lg:min-w-[440px] shrink-0">
                            <div className="bg-emerald-50/60 rounded-xl px-3 py-2 border border-emerald-100">
                                <div className="text-[10px] uppercase font-bold text-emerald-700/80">Purse Left</div>
                                <div className="text-sm sm:text-base font-black text-emerald-700 tabular-nums whitespace-nowrap">
                                    {formatCurrency(selectedTeam.budget ?? selectedTeam.remainingPurse)}
                                </div>
                            </div>
                            <div className="bg-gray-50 rounded-xl px-3 py-2 border border-gray-100">
                                <div className="text-[10px] uppercase font-bold text-gray-500">Spent</div>
                                <div className="text-sm sm:text-base font-black text-gray-900 tabular-nums whitespace-nowrap">
                                    {formatCurrency(selectedTeam.totalSpent)}
                                </div>
                            </div>
                            <div className="bg-gray-50 rounded-xl px-3 py-2 border border-gray-100">
                                <div className="text-[10px] uppercase font-bold text-gray-500">Squad</div>
                                <div className="text-sm sm:text-base font-black text-gray-900 tabular-nums">
                                    {selectedTeam.squadSize ?? 0}<span className="text-xs font-bold text-gray-400">/{maxSquad}</span>
                                </div>
                            </div>
                            <div className="bg-gray-50 rounded-xl px-3 py-2 border border-gray-100">
                                <div className="text-[10px] uppercase font-bold text-gray-500">Overseas</div>
                                <div className="text-sm sm:text-base font-black text-gray-900 tabular-nums">
                                    {selectedTeam.overseasCount ?? 0}<span className="text-xs font-bold text-gray-400">/{maxOS}</span>
                                </div>
                            </div>
                        </div>
                    </div>

                    {squadError && (
                        <PageErrorState
                            title="Could not load full squad"
                            message={squadError}
                            onRetry={() => setSquadReloadTick((n) => n + 1)}
                        />
                    )}

                    {/* Collapsible Role Sections (empty collapsed, populated expanded) */}
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4 items-start">
                        {roleCategories.map(category => {
                            const players = groupedPlayers[category] || [];
                            const expanded = isRoleExpanded(category, players.length);
                            return (
                                <div key={category} className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
                                    <button
                                        type="button"
                                        onClick={() => toggleRoleSection(category, expanded)}
                                        className="w-full px-4 py-3 flex items-center justify-between gap-2 hover:bg-gray-50 transition-colors"
                                    >
                                        <span className="font-bold text-sm text-gray-800">{category}</span>
                                        <span className="flex items-center gap-2">
                                            <span className="bg-gray-100 text-gray-600 text-xs font-bold px-2 py-0.5 rounded-full tabular-nums">
                                                {players.length}
                                            </span>
                                            <ChevronDown
                                                size={16}
                                                className={cn('text-gray-400 transition-transform', expanded && 'rotate-180')}
                                            />
                                        </span>
                                    </button>

                                    {expanded && (
                                        <div className="px-3 pb-3 pt-1 border-t border-gray-100">
                                            {players.length === 0 ? (
                                                <div className="py-4 text-center text-gray-400 text-xs italic">
                                                    No players in this role yet.
                                                </div>
                                            ) : (
                                                <div className="divide-y divide-gray-50">
                                                    {players.map(p => {
                                                        const isReplacement = p.acquiredVia === 'REPLACEMENT';
                                                        const isTraded = p.hasBeenTraded || p.acquiredVia === 'TRADE' || Number(p.soldPrice) === -1;
                                                        const isRetained = Boolean(p.isRetained || p.status === 'RETAINED' || p.acquiredVia === 'RETENTION');
                                                        const authoritativePrice = isReplacement
                                                            ? 0
                                                            : isRetained && p.retentionPrice != null
                                                                ? Number(p.retentionPrice)
                                                                : (p.soldPrice != null && Number(p.soldPrice) >= 0 ? Number(p.soldPrice) : null);

                                                        const acqLabel = isReplacement
                                                            ? 'Replacement'
                                                            : isRetained
                                                                ? 'Retained'
                                                                : isTraded
                                                                    ? 'Trade'
                                                                    : 'Auction';
                                                        const acqClass = isReplacement
                                                            ? 'bg-sky-50 text-sky-700 border-sky-200'
                                                            : isRetained
                                                                ? 'bg-amber-50 text-amber-800 border-amber-200'
                                                                : isTraded
                                                                    ? 'bg-purple-50 text-purple-700 border-purple-200'
                                                                    : 'bg-gray-50 text-gray-600 border-gray-200';

                                                        return (
                                                            <div key={p._id || p.id || p.name} className="py-2.5 flex items-center justify-between gap-2.5">
                                                                <div className="flex items-center gap-2.5 min-w-0">
                                                                    <PlayerAvatar
                                                                        src={p.image}
                                                                        alt={p.name}
                                                                        className="w-9 h-9 rounded-full bg-gray-100 border border-gray-200"
                                                                        iconSize={15}
                                                                        iconClassName="text-gray-400"
                                                                    />
                                                                    <div className="min-w-0">
                                                                        <p className="font-bold text-xs sm:text-sm text-gray-900 leading-snug break-words flex items-center gap-1 flex-wrap">
                                                                            <span>{p.name}</span>
                                                                            {p.isOverseas && <Plane size={11} className="text-blue-500 shrink-0" title="Overseas player" />}
                                                                        </p>
                                                                        <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                                                                            <span className="text-[10px] font-semibold text-gray-500 uppercase">{p.role}</span>
                                                                            <span className={cn('text-[9px] font-bold px-1.5 py-0.5 rounded border uppercase tracking-wide', acqClass)}>
                                                                                {acqLabel}
                                                                            </span>
                                                                        </div>
                                                                    </div>
                                                                </div>
                                                                <span className="text-xs font-bold text-gray-800 tabular-nums whitespace-nowrap shrink-0 text-right">
                                                                    {authoritativePrice != null
                                                                        ? formatCurrency(authoritativePrice)
                                                                        : '—'}
                                                                </span>
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            );
                        })}

                        {Array.isArray(selectedTeam.replacementHistory) && selectedTeam.replacementHistory.length > 0 && (
                            <details className="bg-white rounded-2xl border border-gray-200 md:col-span-2 xl:col-span-4 group">
                                <summary className="px-4 py-3 cursor-pointer list-none flex items-center justify-between gap-2 text-xs font-bold uppercase tracking-wide text-gray-700 hover:bg-gray-50 rounded-2xl">
                                    <span>Replacement History ({selectedTeam.replacementHistory.length})</span>
                                    <ChevronDown size={15} className="text-gray-400 transition-transform group-open:rotate-180" />
                                </summary>
                                <div className="px-4 pb-3.5 pt-1 border-t border-gray-100 grid grid-cols-1 md:grid-cols-2 gap-2.5">
                                    {selectedTeam.replacementHistory.map((r) => (
                                        <div key={r._id || r.operationId} className="p-2.5 rounded-lg bg-gray-50 border border-gray-100 text-xs space-y-1">
                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                                <span className="font-semibold text-gray-900">
                                                    {r.outgoingPlayerName} → {r.incomingPlayerName}
                                                </span>
                                                <span className={cn(
                                                    'px-2 py-0.5 rounded-full text-[10px] font-bold uppercase',
                                                    r.status === 'APPLIED'
                                                        ? 'bg-emerald-100 text-emerald-700'
                                                        : r.status === 'PENDING'
                                                            ? 'bg-amber-100 text-amber-800'
                                                            : r.status === 'CANCELLED'
                                                                ? 'bg-slate-200 text-slate-700'
                                                                : 'bg-red-100 text-red-700'
                                                )}>
                                                    {r.status} · W{r.effectiveWeek}
                                                </span>
                                            </div>
                                            {r.reason && (
                                                <p className="text-[11px] text-gray-600">{r.reason}</p>
                                            )}
                                            <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-gray-500 tabular-nums">
                                                <span>Preserved: <strong className="text-emerald-700">{r.historicalContributionPreserved?.total ?? 0} pts</strong></span>
                                                {Number(r.incomingPreJoinPoints || 0) > 0 && (
                                                    <span>Excl. pre-join: <strong className="text-amber-700">{r.incomingPreJoinPoints} pts</strong></span>
                                                )}
                                                <span>Purse impact: <strong>₹0 Cr</strong></span>
                                            </div>
                                            {r.deferredReason && (
                                                <p className="text-[11px] text-amber-700">{r.deferredReason}</p>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            </details>
                        )}
                    </div>
                </div>
            ) : loadError ? (
                <div className="max-w-2xl mx-auto w-full my-6">
                    <PageErrorState
                        title="Could not load teams"
                        message={loadError}
                        onRetry={fetchTeams}
                        retrying={loading}
                    />
                </div>
            ) : teams.length === 0 ? (
                <EmptyState
                    icon={Trophy}
                    title="No teams found"
                    description="No franchises are registered for this season yet."
                />
            ) : (
                <div className="flex-1 flex flex-col items-center justify-center text-gray-400 py-12">
                    <Trophy size={40} className="mb-3 opacity-25" />
                    <p className="font-bold text-base">Select a team to view details</p>
                </div>
            )}
        </div>
    );
};

export default TeamsPage;
