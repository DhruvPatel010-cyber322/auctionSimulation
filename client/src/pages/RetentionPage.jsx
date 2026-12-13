import React, { useCallback, useEffect, useState } from 'react';
import { Shield, Lock, Plus, Trash2, AlertTriangle, CheckCircle2, Sparkles } from 'lucide-react';
import { useSocket } from '../context/SocketContext';
import {
    getMyTeamRetention,
    selectRetentionPlayer,
    removeRetentionPlayer
} from '../services/api';
import { decodeJwtPayload } from '../utils/jwt';
import { PageErrorState } from '../components/FormFeedback';
import { extractApiError, retryReadOperation } from '../utils/errorHandling';
import notify from '../utils/notify';

function decodeSeasonId() {
    const token = localStorage.getItem('token');
    const payload = decodeJwtPayload(token);
    return payload?.seasonId || payload?.tournamentId || null;
}

const RetentionPage = () => {
    const { socket } = useSocket();
    const seasonId = decodeSeasonId();

    const [loading, setLoading] = useState(true);
    const [busyId, setBusyId] = useState(null);
    const [error, setError] = useState('');
    const [successMsg, setSuccessMsg] = useState('');
    const [state, setState] = useState(null);

    const loadRetention = useCallback(async () => {
        if (!seasonId) {
            setLoading(false);
            setError('Retention is only available inside a Season 2+ session.');
            return;
        }
        setLoading(true);
        setError('');
        try {
            const data = await retryReadOperation(() => getMyTeamRetention(seasonId));
            setState(data);
        } catch (err) {
            setError(extractApiError(err, 'Failed to load retention state.').message);
        } finally {
            setLoading(false);
        }
    }, [seasonId]);

    useEffect(() => {
        loadRetention();
    }, [loadRetention]);

    useEffect(() => {
        if (!socket || !seasonId) return;

        const handleRefresh = () => loadRetention();
        socket.on('retention:updated', handleRefresh);
        socket.on('retention:locked', handleRefresh);
        socket.on('rtm:cards_updated', handleRefresh);
        socket.on('connect', handleRefresh);

        return () => {
            socket.off('retention:updated', handleRefresh);
            socket.off('retention:locked', handleRefresh);
            socket.off('rtm:cards_updated', handleRefresh);
            socket.off('connect', handleRefresh);
        };
    }, [socket, seasonId, loadRetention]);

    const handleSelect = async (seasonPlayerId) => {
        setBusyId(seasonPlayerId);
        setError('');
        setSuccessMsg('');
        try {
            await selectRetentionPlayer(seasonId, seasonPlayerId);
            setSuccessMsg('Player retained successfully.');
            notify.success('Player retained successfully.');
            await loadRetention();
        } catch (err) {
            const msg = extractApiError(err, 'Failed to retain player.').message;
            setError(msg);
            notify.error(msg);
        } finally {
            setBusyId(null);
        }
    };

    const handleRemove = async (seasonPlayerId) => {
        setBusyId(seasonPlayerId);
        setError('');
        setSuccessMsg('');
        try {
            await removeRetentionPlayer(seasonId, seasonPlayerId);
            setSuccessMsg('Player removed from retention list.');
            notify.success('Player removed from retention list.');
            await loadRetention();
        } catch (err) {
            const msg = extractApiError(err, 'Failed to remove player.').message;
            setError(msg);
            notify.error(msg);
        } finally {
            setBusyId(null);
        }
    };

    if (loading) {
        return <div className="p-8 text-center text-gray-500">Loading Retention Center...</div>;
    }

    if (!state) {
        return (
            <div className="max-w-3xl mx-auto p-6">
                <PageErrorState
                    title="Retention Not Available"
                    message={error || 'This tournament does not use Season 2+ retention.'}
                    onRetry={seasonId ? loadRetention : null}
                    retrying={loading}
                />
            </div>
        );
    }

    const {
        teamCode,
        retentionLocked,
        retentionConfig,
        maxRetentions,
        remainingSlots,
        retentionCost,
        remainingPurse,
        expectedRtmCards,
        selectedRetentions = [],
        eligiblePlayers = []
    } = state;

    return (
        <div className="max-w-7xl mx-auto p-4 md:p-8 space-y-6">
            <header className="flex flex-wrap items-center justify-between gap-4">
                <div>
                    <h1 className="text-2xl md:text-3xl font-black text-gray-900 flex items-center gap-3">
                        <Shield className="text-blue-600" size={28} />
                        {teamCode} — Retention Center
                    </h1>
                    <p className="text-sm text-gray-500 mt-1">
                        Pricing Mode: <span className="font-bold text-gray-700">{retentionConfig?.pricingMode || 'Not Configured'}</span>
                    </p>
                </div>
                {retentionLocked ? (
                    <span className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-emerald-100 text-emerald-800 font-bold text-sm">
                        <Lock size={16} /> Retention Locked
                    </span>
                ) : (
                    <span className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-blue-100 text-blue-800 font-bold text-sm">
                        Open ({remainingSlots} slots remaining)
                    </span>
                )}
            </header>

            {error && (
                <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-sm flex items-center gap-2">
                    <AlertTriangle size={18} className="shrink-0" />
                    <span>{error}</span>
                </div>
            )}
            {successMsg && (
                <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-sm flex items-center gap-2">
                    <CheckCircle2 size={18} className="shrink-0" />
                    <span>{successMsg}</span>
                </div>
            )}

            {/* Summary Metrics */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
                <div className="bg-white rounded-2xl p-4 border border-gray-100 shadow-sm">
                    <p className="text-xs font-bold text-gray-400 uppercase">Retained</p>
                    <p className="text-2xl font-black text-gray-900">{selectedRetentions.length} / {maxRetentions}</p>
                </div>
                <div className="bg-white rounded-2xl p-4 border border-gray-100 shadow-sm">
                    <p className="text-xs font-bold text-gray-400 uppercase">Slots Left</p>
                    <p className="text-2xl font-black text-blue-600">{remainingSlots}</p>
                </div>
                <div className="bg-white rounded-2xl p-4 border border-gray-100 shadow-sm">
                    <p className="text-xs font-bold text-gray-400 uppercase">Retention Cost</p>
                    <p className="text-2xl font-black text-gray-900">₹{retentionCost} Cr</p>
                </div>
                <div className="bg-white rounded-2xl p-4 border border-gray-100 shadow-sm">
                    <p className="text-xs font-bold text-gray-400 uppercase">Remaining Purse</p>
                    <p className="text-2xl font-black text-emerald-600">₹{remainingPurse} Cr</p>
                </div>
                <div className="bg-white rounded-2xl p-4 border border-gray-100 shadow-sm">
                    <p className="text-xs font-bold text-gray-400 uppercase flex items-center gap-1">
                        <Sparkles size={12} className="text-amber-500" /> RTM Cards
                    </p>
                    <p className="text-2xl font-black text-amber-600">{expectedRtmCards}</p>
                </div>
            </div>

            {/* Selected Retained Players */}
            <section className="bg-white rounded-3xl p-6 border border-gray-100 shadow-sm space-y-4">
                <h2 className="text-lg font-black text-gray-900">Selected Retained Players</h2>
                {selectedRetentions.length === 0 ? (
                    <p className="text-sm text-gray-500">No players retained yet.</p>
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                        {selectedRetentions.map((item) => (
                            <div key={item.player._id} className="p-4 rounded-2xl border border-blue-100 bg-blue-50/40 flex items-center justify-between gap-3">
                                <div>
                                    <span className="text-[10px] font-black uppercase text-blue-600">Slot #{item.order}</span>
                                    <h3 className="font-bold text-gray-900">{item.player.name}</h3>
                                    <p className="text-xs text-gray-500">{item.player.role} • ₹{item.price} Cr</p>
                                </div>
                                {!retentionLocked && (
                                    <button
                                        type="button"
                                        disabled={busyId === item.player._id}
                                        onClick={() => handleRemove(item.player._id)}
                                        className="p-2 rounded-xl bg-red-100 hover:bg-red-200 text-red-700 disabled:opacity-50"
                                        title="Remove retention"
                                    >
                                        <Trash2 size={16} />
                                    </button>
                                )}
                            </div>
                        ))}
                    </div>
                )}
            </section>

            {/* Eligible Former Players */}
            <section className="bg-white rounded-3xl p-6 border border-gray-100 shadow-sm space-y-4">
                <h2 className="text-lg font-black text-gray-900">Eligible Former Squad Players</h2>
                {eligiblePlayers.length === 0 ? (
                    <p className="text-sm text-gray-500">No eligible former players found for {teamCode}.</p>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-left text-sm">
                            <thead>
                                <tr className="text-xs uppercase text-gray-400 border-b border-gray-100">
                                    <th className="py-3 pr-4">Player</th>
                                    <th className="py-3 px-3">Role</th>
                                    <th className="py-3 px-3">Prev Team</th>
                                    <th className="py-3 px-3 text-right">Prev Price</th>
                                    <th className="py-3 px-3 text-right">Retention Price</th>
                                    <th className="py-3 pl-3 text-right">Action</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-50">
                                {eligiblePlayers.map((p) => {
                                    const cannotRetain =
                                        retentionLocked ||
                                        p.isRetained ||
                                        remainingSlots <= 0 ||
                                        Boolean(p.priceError) ||
                                        (p.projectedRetentionPrice != null && p.projectedRetentionPrice > remainingPurse);

                                    return (
                                        <tr key={p._id} className="hover:bg-gray-50">
                                            <td className="py-3 pr-4 font-bold text-gray-900">{p.name}</td>
                                            <td className="py-3 px-3 text-gray-600">{p.role}</td>
                                            <td className="py-3 px-3 font-semibold text-gray-700">{p.formerTeamCode}</td>
                                            <td className="py-3 px-3 text-right text-gray-600">
                                                {p.formerSoldPrice != null ? `₹${p.formerSoldPrice} Cr` : '—'}
                                            </td>
                                            <td className="py-3 px-3 text-right font-bold text-blue-700">
                                                {p.isRetained
                                                    ? `₹${p.retentionPrice} Cr`
                                                    : p.priceError
                                                        ? <span className="text-xs text-red-500">{p.priceError}</span>
                                                        : p.projectedRetentionPrice != null
                                                            ? `₹${p.projectedRetentionPrice} Cr`
                                                            : '—'}
                                            </td>
                                            <td className="py-3 pl-3 text-right">
                                                {p.isRetained ? (
                                                    <span className="text-xs font-bold text-emerald-600">Retained</span>
                                                ) : (
                                                    <button
                                                        type="button"
                                                        disabled={cannotRetain || busyId === p._id}
                                                        onClick={() => handleSelect(p._id)}
                                                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white font-bold text-xs"
                                                    >
                                                        <Plus size={14} /> {busyId === p._id ? 'Saving...' : 'Retain'}
                                                    </button>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>
        </div>
    );
};

export default RetentionPage;
