import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { API_BASE_URL as API_URL } from '../config';
import { Trophy, AlertCircle } from 'lucide-react';
import { cn } from '../lib/utils';
import TeamLogo from '../components/TeamLogo';
import { decodeJwtPayload } from '../utils/jwt';
import { useAuth } from '../context/AuthContext';
import { PageErrorState } from '../components/FormFeedback';
import { extractApiError, retryReadOperation } from '../utils/errorHandling';

const getTeamPoints = (team) => team.totalPoints ?? 0;

const PointsTablePage = () => {
    const { user } = useAuth();
    const [pointsTable, setPointsTable] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [showAllWeeks, setShowAllWeeks] = useState(false);

    const activeSeasonId = user?.seasonId || user?.tournamentId || null;

    const myTeamCode = useMemo(() => {
        const direct = user?.teamCode || user?.code || null;
        if (direct) return String(direct).toUpperCase();
        if (typeof window === 'undefined') return null;
        const payload = decodeJwtPayload(window.localStorage?.getItem('token'));
        const code = payload?.teamCode || payload?.code || null;
        return code ? String(code).toUpperCase() : null;
    }, [user?.teamCode, user?.code]);

    const fetchPoints = useCallback(async (signalRef = null) => {
        const localToken = localStorage.getItem('token');
        if (!localToken) {
            if (!signalRef?.cancelled) {
                setError('Please sign in to view the points table.');
                setLoading(false);
            }
            return { isReadOnly: true };
        }

        try {
            const payload = decodeJwtPayload(localToken);
            const seasonId = activeSeasonId || payload?.seasonId || payload?.tournamentId || (
                payload?.role === 'admin' ? sessionStorage.getItem('admin_selected_season_id') : null
            );
            if (!seasonId) {
                if (!signalRef?.cancelled) {
                    setError('Please select a tournament and season to view standings.');
                    setLoading(false);
                }
                return { isReadOnly: true };
            }

            const data = await retryReadOperation(async () => {
                const res = await fetch(`${API_URL}/api/v2/auth/seasons/${seasonId}/points-table`, {
                    headers: { 'Authorization': `Bearer ${localToken}` }
                });
                const json = await res.json().catch(() => ({}));
                if (!res.ok) {
                    const err = new Error(json?.message || 'Failed to load points table.');
                    err.response = { status: res.status, data: json };
                    throw err;
                }
                return json;
            });

            if (signalRef?.cancelled) return { isReadOnly: Boolean(data.isReadOnly) };
            setError('');
            setPointsTable(data.pointsTable || []);
            return { isReadOnly: Boolean(data.isReadOnly) };
        } catch (err) {
            if (!signalRef?.cancelled) {
                console.error(err);
                setError(extractApiError(err, 'Failed to load points table.').message);
            }
            return { isReadOnly: false };
        } finally {
            if (!signalRef?.cancelled) setLoading(false);
        }
    }, [activeSeasonId]);

    useEffect(() => {
        const ref = { cancelled: false };
        let interval = null;

        fetchPoints(ref).then(({ isReadOnly }) => {
            if (isReadOnly || ref.cancelled) return;
            interval = setInterval(() => {
                if (document.visibilityState === 'visible') {
                    fetchPoints(ref).then((res) => {
                        if (res?.isReadOnly && interval) {
                            clearInterval(interval);
                            interval = null;
                        }
                    });
                }
            }, 60000);
        });

        return () => {
            ref.cancelled = true;
            if (interval) clearInterval(interval);
        };
    }, [fetchPoints]);

    // Memoize sorted standings and week headers once per data/toggle change
    const { sortedTable, displayWeeks, hasMoreWeeks } = useMemo(() => {
        const sorted = [...pointsTable].sort((a, b) => getTeamPoints(b) - getTeamPoints(a));
        const maxWeeks = Math.max(
            0,
            ...pointsTable.flatMap(t =>
                Object.keys(t.weeklyBreakdown || {}).map(k => parseInt(k.replace('week', ''), 10) || 0)
            )
        );
        const weeks = showAllWeeks
            ? Array.from({ length: maxWeeks }, (_, i) => i + 1)
            : Array.from({ length: Math.min(2, maxWeeks) }, (_, i) => maxWeeks - 1 + i).filter(w => w > 0);
        return { sortedTable: sorted, displayWeeks: weeks, hasMoreWeeks: maxWeeks > 2 };
    }, [pointsTable, showAllWeeks]);

    if (loading) {
        return <div className="min-h-[50vh] flex items-center justify-center text-gray-400 text-sm font-semibold">Loading Points Table...</div>;
    }

    if (error) {
        return (
            <div className="max-w-3xl mx-auto p-4">
                <PageErrorState
                    title="Failed to load Points Table"
                    message={error}
                    onRetry={() => {
                        setError('');
                        setLoading(true);
                        fetchPoints(null);
                    }}
                />
            </div>
        );
    }

    return (
        <div className="max-w-7xl mx-auto px-1 sm:px-4 md:px-6 py-2 sm:py-6">
            <header className="mb-3 sm:mb-5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                    <h1 className="text-xl sm:text-3xl font-black text-gray-900 flex items-center gap-2 leading-tight">
                        <Trophy className="text-yellow-500 shrink-0" size={22} />
                        <span>Points Table</span>
                    </h1>
                    <p className="text-[11px] sm:text-sm text-gray-500 mt-0.5 hidden sm:block">
                        Standings based on Playing XI performance.
                    </p>
                </div>

                {hasMoreWeeks && (
                    <button
                        type="button"
                        onClick={() => setShowAllWeeks((v) => !v)}
                        className="shrink-0 text-[11px] sm:text-xs font-bold text-blue-700 hover:text-blue-800 bg-blue-50 hover:bg-blue-100 border border-blue-200/80 px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-xl transition-colors whitespace-nowrap"
                    >
                        {showAllWeeks ? 'Recent Weeks' : 'Show All Weeks'}
                    </button>
                )}
            </header>

            <div className="bg-white rounded-2xl sm:rounded-3xl shadow-sm border border-gray-100 overflow-hidden animate-in fade-in duration-300">
                <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                        <thead>
                            <tr className="bg-gray-50 border-b border-gray-100 text-[10px] sm:text-xs uppercase text-gray-500 font-bold tracking-wider">
                                <th className="sticky left-0 z-20 bg-gray-50 px-2 py-2.5 sm:px-4 sm:py-4 w-10 sm:w-14 text-center">
                                    #
                                </th>
                                <th className="sticky left-10 sm:left-14 z-20 bg-gray-50 px-2 py-2.5 sm:px-4 sm:py-4 border-r border-gray-100 min-w-[92px] sm:min-w-[200px]">
                                    Team
                                </th>

                                {displayWeeks.map(w => (
                                    <th key={w} className="px-2 py-2.5 sm:px-4 sm:py-4 text-center whitespace-nowrap">
                                        W{w}
                                    </th>
                                ))}

                                <th className="px-2 py-2.5 sm:px-4 sm:py-4 text-center text-blue-600 bg-blue-50/60 whitespace-nowrap">
                                    Live
                                </th>
                                <th className="px-2.5 py-2.5 sm:px-4 sm:py-4 text-right font-black text-indigo-600 whitespace-nowrap">
                                    Total
                                </th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                            {sortedTable.map((team, index) => {
                                const pts = getTeamPoints(team);
                                const teamCode = String(team.code || team.id || '').toUpperCase();
                                const isMyTeam = Boolean(myTeamCode && teamCode === myTeamCode);
                                const stickyBg = isMyTeam
                                    ? 'bg-emerald-50 group-hover:bg-emerald-50'
                                    : 'bg-white group-hover:bg-blue-50/40';

                                return (
                                    <tr
                                        key={team.id || teamCode}
                                        className={cn(
                                            'transition-colors group',
                                            isMyTeam ? 'bg-emerald-50/70' : 'hover:bg-blue-50/40'
                                        )}
                                    >
                                        <td
                                            className={cn(
                                                'sticky left-0 z-10 px-2 py-2 sm:px-4 sm:py-3.5 text-center font-bold text-xs sm:text-sm text-gray-500 transition-colors',
                                                stickyBg,
                                                isMyTeam && 'shadow-[inset_3px_0_0_0_rgb(16,185,129)]'
                                            )}
                                        >
                                            {index === 0 ? '🥇' : index === 1 ? '🥈' : index === 2 ? '🥉' : `${index + 1}`}
                                        </td>
                                        <td
                                            className={cn(
                                                'sticky left-10 sm:left-14 z-10 px-2 py-2 sm:px-4 sm:py-3.5 border-r border-gray-100 transition-colors',
                                                stickyBg
                                            )}
                                        >
                                            <div className="flex items-center gap-2 sm:gap-3">
                                                <div className="w-7 h-7 sm:w-10 sm:h-10 rounded-lg sm:rounded-xl bg-gray-50 border border-gray-200 overflow-hidden p-0.5 shrink-0">
                                                    <TeamLogo
                                                        team={team}
                                                        code={teamCode}
                                                        className="w-full h-full object-contain rounded-md"
                                                        fallbackClassName="w-full h-full bg-gray-200 text-[10px] font-bold text-gray-600 rounded-md"
                                                    />
                                                </div>
                                                <div className="min-w-0">
                                                    {/* Mobile: short code only (no duplicate abbreviation) */}
                                                    <div className="sm:hidden font-black text-gray-900 text-xs flex items-center gap-1 whitespace-nowrap">
                                                        <span>{teamCode}</span>
                                                        {isMyTeam && (
                                                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" aria-label="Your team" />
                                                        )}
                                                    </div>
                                                    {/* Desktop: full name + subtle code */}
                                                    <div className="hidden sm:block">
                                                        <div className="font-bold text-gray-900 text-sm md:text-base leading-tight flex items-center gap-1.5">
                                                            <span className="truncate">{team.name}</span>
                                                            {isMyTeam && (
                                                                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 shrink-0">
                                                                    You
                                                                </span>
                                                            )}
                                                        </div>
                                                        <div className="text-[11px] font-bold text-gray-400 uppercase tracking-wider">
                                                            {teamCode}
                                                        </div>
                                                    </div>
                                                </div>
                                            </div>
                                        </td>

                                        {displayWeeks.map(w => (
                                            <td
                                                key={w}
                                                className="px-2 py-2 sm:px-4 sm:py-3.5 text-center font-bold text-xs sm:text-sm text-gray-500 tabular-nums whitespace-nowrap"
                                            >
                                                {team.weeklyBreakdown?.[`week${w}`] ?? '-'}
                                            </td>
                                        ))}

                                        <td className="px-2 py-2 sm:px-4 sm:py-3.5 text-center bg-blue-50/20 tabular-nums whitespace-nowrap">
                                            <span className="font-black text-xs sm:text-sm text-blue-600">
                                                +{team.livePoints || 0}
                                            </span>
                                        </td>

                                        <td className="px-2.5 py-2 sm:px-4 sm:py-3.5 text-right tabular-nums whitespace-nowrap">
                                            <span className="text-sm sm:text-xl md:text-2xl font-black text-indigo-600">
                                                {pts}
                                            </span>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
                {pointsTable.length === 0 && (
                    <div className="p-10 text-center text-gray-400 flex flex-col items-center">
                        <AlertCircle size={40} className="mb-3 opacity-50" />
                        <p className="text-sm font-medium">No teams found.</p>
                    </div>
                )}
            </div>
        </div>
    );
};

export default PointsTablePage;
