import React, { useState, useEffect, useMemo } from 'react';
import { API_BASE_URL as API_URL } from '../config';
import { Trophy, Star, AlertCircle } from 'lucide-react';
import { cn } from '../lib/utils';
import TeamLogo from '../components/TeamLogo';
import { decodeJwtPayload } from '../utils/jwt';
import { PageErrorState } from '../components/FormFeedback';
import { extractApiError, retryReadOperation } from '../utils/errorHandling';

const getTeamPoints = (team) => team.totalPoints ?? 0;

const PointsTablePage = () => {
    const [pointsTable, setPointsTable] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [showAllWeeks, setShowAllWeeks] = useState(false);

    useEffect(() => {
        let cancelled = false;
        let interval = null;

        const fetchPoints = async () => {
            const localToken = localStorage.getItem('token');
            if (!localToken) {
                if (!cancelled) {
                    setError('Please sign in to view the points table.');
                    setLoading(false);
                }
                return;
            }

            try {
                const payload = decodeJwtPayload(localToken);
                const seasonId = payload?.seasonId || payload?.tournamentId || (
                    payload?.role === 'admin' ? sessionStorage.getItem('admin_selected_season_id') : null
                );
                if (!seasonId) {
                    if (!cancelled) {
                        setError('Select a season to view the points table.');
                        setLoading(false);
                    }
                    return;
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

                if (cancelled) return;
                setError('');
                setPointsTable(data.pointsTable || []);
                if (data.isReadOnly && interval) {
                    clearInterval(interval);
                    interval = null;
                }
            } catch (err) {
                if (!cancelled) {
                    console.error(err);
                    setError(extractApiError(err, 'Failed to load points table.').message);
                }
            } finally {
                if (!cancelled) setLoading(false);
            }
        };

        fetchPoints();
        interval = setInterval(() => {
            if (document.visibilityState === 'visible') {
                fetchPoints();
            }
        }, 60000);
        return () => {
            cancelled = true;
            if (interval) clearInterval(interval);
        };
    }, []);

    // Memoize sorted standings and week headers once per data/toggle change
    const { sortedTable, displayWeeks } = useMemo(() => {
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
        return { sortedTable: sorted, displayWeeks: weeks };
    }, [pointsTable, showAllWeeks]);

    if (loading) return <div className="min-h-screen flex items-center justify-center text-gray-400">Loading Points Table...</div>;
    if (error) {
        return (
            <div className="max-w-3xl mx-auto p-6">
                <PageErrorState
                    title="Failed to load Points Table"
                    message={error}
                    onRetry={() => {
                        setError('');
                        setLoading(true);
                        window.location.reload();
                    }}
                />
            </div>
        );
    }

    return (
        <div className="max-w-7xl mx-auto p-4 md:p-8">
            <header className="mb-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <h1 className="text-2xl md:text-3xl font-black text-gray-900 flex items-center gap-3">
                        <Trophy className="text-yellow-500" size={28} />
                        Points Table
                    </h1>
                    <p className="text-sm text-gray-500 mt-1">Standings based on Playing XI performance.</p>
                </div>

                <div className="shrink-0 flex items-center gap-2 px-4 py-2 rounded-xl border text-sm font-bold text-indigo-600 bg-indigo-50 border-indigo-200">
                    <Star size={14} />
                    Total Points
                </div>
            </header>

            <div className="flex justify-end mb-4">
                <button
                    onClick={() => setShowAllWeeks(!showAllWeeks)}
                    className="text-sm font-bold text-blue-600 hover:text-blue-700 bg-blue-50 hover:bg-blue-100 px-4 py-2 rounded-xl transition-colors flex items-center gap-2"
                >
                    {showAllWeeks ? 'Hide Previous Weeks' : 'Show All Weeks'}
                </button>
            </div>

            <div className="bg-white rounded-3xl shadow-sm border border-gray-100 overflow-hidden animate-in fade-in slide-in-from-bottom-4">
                <div className="overflow-x-auto">
                    <table className="w-full text-left">
                        <thead>
                            <tr className="bg-gray-50 border-b border-gray-100 text-xs uppercase text-gray-400 font-bold tracking-wider">
                                <th className="p-3 md:p-6">Pos</th>
                                <th className="p-3 md:p-6">Team</th>
                                
                                {/* Dynamic Week Columns */}
                                {displayWeeks.map(w => (
                                    <th key={w} className="p-3 md:p-6 text-center">Wk {w}</th>
                                ))}

                                <th className="p-3 md:p-6 text-center text-blue-600 bg-blue-50/50">Live</th>
                                <th className="p-3 md:p-6 text-right font-black text-indigo-600">Total Pts</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-50">
                            {sortedTable.map((team, index) => {
                                const pts = getTeamPoints(team);

                                return (
                                    <tr key={team.id} className="hover:bg-blue-50/50 transition-colors group">
                                        <td className="p-3 md:p-6 font-bold text-gray-400 group-hover:text-blue-600 transition-colors">
                                            {index === 0 ? '🥇' : index === 1 ? '🥈' : index === 2 ? '🥉' : `#${index + 1}`}
                                        </td>
                                        <td className="p-3 md:p-6">
                                            <div className="flex items-center gap-2 md:gap-4">
                                                <div className="w-9 h-9 md:w-12 md:h-12 rounded-xl bg-gray-100 border border-gray-200 overflow-hidden p-1 shrink-0">
                                                    <TeamLogo
                                                        team={team}
                                                        code={team.id}
                                                        className="w-full h-full object-contain rounded-lg"
                                                        fallbackClassName="w-full h-full bg-gray-200 text-xs font-bold text-gray-600 rounded-lg"
                                                    />
                                                </div>
                                                <div>
                                                    <div className="font-bold text-gray-900 text-sm md:text-lg group-hover:text-blue-700 transition-colors">{team.name}</div>
                                                    <div className="text-xs font-bold text-gray-400 uppercase tracking-wider">{team.id}</div>
                                                </div>
                                            </div>
                                        </td>
                                        
                                        {/* Weekly Data Cells */}
                                        {(() => {
                                            const maxWeeks = Math.max(0, ...pointsTable.flatMap(t => 
                                                Object.keys(t.weeklyBreakdown || {}).map(k => parseInt(k.replace('week', '')))
                                            ));
                                            const displayWeeks = showAllWeeks ? Array.from({ length: maxWeeks }, (_, i) => i + 1) 
                                                : Array.from({ length: Math.min(2, maxWeeks) }, (_, i) => maxWeeks - 1 + i).filter(w => w > 0);
                                            
                                            return displayWeeks.map(w => (
                                                <td key={w} className="p-3 md:p-6 text-center font-bold text-gray-500">
                                                    {team.weeklyBreakdown?.[`week${w}`] || '-'}
                                                </td>
                                            ));
                                        })()}

                                        <td className="p-3 md:p-6 text-center bg-blue-50/20">
                                            <span className="font-black text-blue-600">
                                                +{team.livePoints || 0}
                                            </span>
                                        </td>

                                        <td className="p-3 md:p-6 text-right">
                                            <div className="text-2xl md:text-3xl font-black group-hover:scale-110 transition-transform origin-right text-indigo-600">
                                                {pts}
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
                {pointsTable.length === 0 && (
                    <div className="p-12 text-center text-gray-400 flex flex-col items-center">
                        <AlertCircle size={48} className="mb-4 opacity-50" />
                        <p>No teams found.</p>
                    </div>
                )}
            </div>
        </div>
    );
};

export default PointsTablePage;
