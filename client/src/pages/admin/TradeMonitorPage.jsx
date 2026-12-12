import React, { useCallback, useEffect, useState } from 'react';
import {
    ArrowLeftRight,
    RefreshCw,
    AlertTriangle,
    CheckCircle2,
    Clock,
    Ban,
    Coins,
    History,
    ShieldCheck,
    Lock,
    Unlock,
    ChevronDown,
    ChevronUp,
    X
} from 'lucide-react';
import { useAdminContext } from '../../components/admin/AdminContext';
import { useSocket } from '../../context/SocketContext';
import {
    getAdminTrades,
    getTeams,
    toggleTradingWindow,
    adminCancelTradeProposal
} from '../../services/api';
import StatCard from '../../components/admin/StatCard';
import StatusBadge from '../../components/admin/StatusBadge';
import LoadingState from '../../components/admin/LoadingState';
import EmptyState from '../../components/admin/EmptyState';
import ConfirmDialog from '../../components/admin/ConfirmDialog';
import { toCr } from '../../utils/formatCurrency';
import { cn } from '../../lib/utils';

const STATUS_TABS = ['ALL', 'PENDING', 'COUNTERED', 'COMPLETED', 'REJECTED', 'CANCELLED', 'EXPIRED'];

const STATUS_TO_VARIANT = {
    PENDING: 'gold',
    COUNTERED: 'blue',
    COMPLETED: 'green',
    ACCEPTED: 'green',
    REJECTED: 'danger',
    CANCELLED: 'neutral',
    EXPIRED: 'danger'
};

function formatPrice(player) {
    if (Number(player?.soldPrice) === -1) return 'Traded';
    if (player?.soldPrice == null) return '₹0.00 Cr';
    return `₹${toCr(player.soldPrice)} Cr`;
}

const TradeMonitorPage = () => {
    const { selectedSeasonId, selectedSeason } = useAdminContext();
    const { socket } = useSocket();

    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [successMsg, setSuccessMsg] = useState('');

    const [trades, setTrades] = useState([]);
    const [teams, setTeams] = useState([]);
    const [summary, setSummary] = useState({
        PENDING: 0,
        COUNTERED: 0,
        COMPLETED: 0,
        REJECTED: 0,
        CANCELLED: 0,
        EXPIRED: 0
    });
    const [eligiblePlayersCount, setEligiblePlayersCount] = useState(0);
    const [tradedPlayersCount, setTradedPlayersCount] = useState(0);
    const [isTradingOpen, setIsTradingOpen] = useState(false);
    const [limits, setLimits] = useState({ maxSquadSize: 25, maxOverseas: 8, minSquadSize: 0 });
    const [pagination, setPagination] = useState({ page: 1, limit: 20, total: 0, totalPages: 1 });

    // Filters
    const [statusFilter, setStatusFilter] = useState('ALL');
    const [teamFilter, setTeamFilter] = useState('');
    const [page, setPage] = useState(1);
    const [expandedHistory, setExpandedHistory] = useState({});

    // Admin Cancel Modal State
    const [cancelTarget, setCancelTarget] = useState(null);
    const [cancelReason, setCancelReason] = useState('');
    const [cancelling, setCancelling] = useState(false);

    // Trading Window Toggle Dialog
    const [confirmToggle, setConfirmToggle] = useState(false);
    const [togglingWindow, setTogglingWindow] = useState(false);

    const isReadOnlySeason =
        selectedSeason?.status === 'CLOSED' ||
        selectedSeason?.status === 'ARCHIVED' ||
        selectedSeason?.seasonPhase === 'SEASON_ENDED';

    const loadMonitorData = useCallback(async () => {
        if (!selectedSeasonId) return;
        setLoading(true);
        setError('');
        try {
            const [monitorRes, teamsRes] = await Promise.all([
                getAdminTrades({
                    seasonId: selectedSeasonId,
                    status: statusFilter,
                    teamCode: teamFilter || undefined,
                    page,
                    limit: 20
                }),
                getTeams(selectedSeasonId)
            ]);

            setTrades(monitorRes?.trades || []);
            setSummary(monitorRes?.summary || {});
            setEligiblePlayersCount(Number(monitorRes?.eligiblePlayersCount || 0));
            setTradedPlayersCount(Number(monitorRes?.tradedPlayersCount || 0));
            setIsTradingOpen(Boolean(monitorRes?.isTradingOpen));
            if (monitorRes?.limits) setLimits(monitorRes.limits);
            if (monitorRes?.pagination) setPagination(monitorRes.pagination);
            setTeams(Array.isArray(teamsRes) ? teamsRes : []);
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Failed to load trade monitor data.');
        } finally {
            setLoading(false);
        }
    }, [selectedSeasonId, statusFilter, teamFilter, page]);

    useEffect(() => {
        loadMonitorData();
    }, [loadMonitorData]);

    // Real-time season room subscription & cleanup
    useEffect(() => {
        if (!socket || !selectedSeasonId) return;

        socket.emit('season:join_admin_room', selectedSeasonId);

        const matchesSeason = (payload) => {
            if (!payload?.seasonId) return true;
            return String(payload.seasonId) === String(selectedSeasonId);
        };

        const handleTradeEvent = (payload) => {
            if (!matchesSeason(payload)) return;
            loadMonitorData();
        };

        const handleTradingStatus = (payload) => {
            if (!matchesSeason(payload)) return;
            setIsTradingOpen(Boolean(payload?.isOpen));
        };

        socket.on('trading:status', handleTradingStatus);
        socket.on('trade:proposed', handleTradeEvent);
        socket.on('trade:countered', handleTradeEvent);
        socket.on('trade:completed', handleTradeEvent);
        socket.on('trade:rejected', handleTradeEvent);
        socket.on('trade:cancelled', handleTradeEvent);
        socket.on('trade:expired', handleTradeEvent);

        return () => {
            socket.off('trading:status', handleTradingStatus);
            socket.off('trade:proposed', handleTradeEvent);
            socket.off('trade:countered', handleTradeEvent);
            socket.off('trade:completed', handleTradeEvent);
            socket.off('trade:rejected', handleTradeEvent);
            socket.off('trade:cancelled', handleTradeEvent);
            socket.off('trade:expired', handleTradeEvent);
        };
    }, [socket, selectedSeasonId, loadMonitorData]);

    const handleToggleTradingWindow = async () => {
        if (!selectedSeasonId) return;
        try {
            setTogglingWindow(true);
            setError('');
            const res = await toggleTradingWindow(selectedSeasonId);
            setIsTradingOpen(Boolean(res?.isTradingOpen));
            setSuccessMsg(`Trading window is now ${res?.isTradingOpen ? 'OPEN' : 'CLOSED'} for this season.`);
            setConfirmToggle(false);
        } catch (err) {
            setError(err?.response?.data?.message || 'Failed to toggle trading window.');
        } finally {
            setTogglingWindow(false);
        }
    };

    const handleConfirmAdminCancel = async (e) => {
        e.preventDefault();
        if (!cancelTarget) return;
        const reason = cancelReason.trim();
        if (!reason) {
            setError('Please enter an audit reason before cancelling a pending trade.');
            return;
        }
        try {
            setCancelling(true);
            setError('');
            await adminCancelTradeProposal(cancelTarget._id, {
                seasonId: selectedSeasonId,
                reason
            });
            setSuccessMsg(`Cancelled trade proposal (${cancelTarget.senderTeam?.code} ↔ ${cancelTarget.receiverTeam?.code}) and recorded audit entry.`);
            setCancelTarget(null);
            setCancelReason('');
            await loadMonitorData();
        } catch (err) {
            setError(err?.response?.data?.message || 'Failed to cancel pending proposal.');
        } finally {
            setCancelling(false);
        }
    };

    if (!selectedSeasonId) {
        return (
            <EmptyState
                icon={ArrowLeftRight}
                title="No Season Selected"
                description="Select a parent tournament and season from the top context bar to monitor trades."
            />
        );
    }

    return (
        <div className="space-y-6">
            {/* Header Actions Bar */}
            <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
                <div>
                    <h2 className="text-lg font-bold text-white flex items-center gap-2">
                        <ArrowLeftRight size={18} className="text-admin-green" />
                        Season Trade Monitor
                    </h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                        Limits: Max {limits.maxSquadSize} Squad · Max {limits.maxOverseas} Overseas
                        {limits.minSquadSize > 0 ? ` · Min ${limits.minSquadSize} Squad` : ''} · 1 Completed Trade / Player
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                    <button
                        type="button"
                        disabled={isReadOnlySeason}
                        onClick={() => setConfirmToggle(true)}
                        className={cn(
                            'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors disabled:opacity-40',
                            isTradingOpen
                                ? 'bg-admin-green/15 border-admin-green/35 text-admin-green'
                                : 'bg-white/5 border-white/10 text-slate-200 hover:bg-white/10'
                        )}
                    >
                        {isTradingOpen ? <Unlock size={13} /> : <Lock size={13} />}
                        <span>Trading Window: {isTradingOpen ? 'OPEN' : 'CLOSED'}</span>
                    </button>

                    <button
                        type="button"
                        onClick={loadMonitorData}
                        disabled={loading}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-200 disabled:opacity-50"
                    >
                        <RefreshCw size={13} className={loading ? 'animate-spin' : ''} /> Refresh
                    </button>
                </div>
            </div>

            {error && (
                <div className="p-4 rounded-2xl bg-red-500/15 border border-red-500/30 text-red-200 text-xs font-semibold flex items-center gap-2">
                    <AlertTriangle size={16} className="shrink-0" />
                    <span>{error}</span>
                </div>
            )}

            {successMsg && (
                <div className="p-4 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-xs font-semibold flex items-center gap-2">
                    <CheckCircle2 size={16} className="shrink-0" />
                    <span>{successMsg}</span>
                </div>
            )}

            {/* Stats Overview */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <StatCard label="Pending Proposals" value={summary.PENDING ?? 0} subtext="Awaiting franchise action" icon={Clock} accent="gold" />
                <StatCard label="Countered Versions" value={summary.COUNTERED ?? 0} subtext="Superseded negotiations" icon={History} accent="blue" />
                <StatCard label="Completed Trades" value={summary.COMPLETED ?? 0} subtext="Executed & committed" icon={CheckCircle2} accent="green" />
                <StatCard
                    label="Player Trade Eligibility"
                    value={`${eligiblePlayersCount} Eligible`}
                    subtext={`${tradedPlayersCount} locked (already traded)`}
                    icon={ShieldCheck}
                    accent="neutral"
                />
            </div>

            {/* Filters Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5">
                    {STATUS_TABS.map(st => (
                        <button
                            key={st}
                            type="button"
                            onClick={() => {
                                setStatusFilter(st);
                                setPage(1);
                            }}
                            className={cn(
                                'px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors',
                                statusFilter === st
                                    ? 'bg-admin-green/15 text-admin-green border-admin-green/35'
                                    : 'bg-admin-card text-slate-400 border-white/[0.08] hover:text-white'
                            )}
                        >
                            {st}
                        </button>
                    ))}
                </div>

                <select
                    value={teamFilter}
                    onChange={(e) => {
                        setTeamFilter(e.target.value);
                        setPage(1);
                    }}
                    className="px-3 py-2 rounded-xl bg-admin-card border border-white/[0.08] text-xs text-white focus:outline-none focus:border-admin-green/60"
                >
                    <option value="">All Franchises</option>
                    {teams.map(t => (
                        <option key={t.code} value={t.code}>
                            {t.code} — {t.name}
                        </option>
                    ))}
                </select>
            </div>

            {/* Trades List */}
            {loading && trades.length === 0 ? (
                <LoadingState label="Loading season trade ledger..." />
            ) : trades.length === 0 ? (
                <EmptyState
                    icon={ArrowLeftRight}
                    title="No Trades Found"
                    description="No proposals or executed trades match the current filters for this season."
                />
            ) : (
                <div className="space-y-4">
                    {trades.map(trade => {
                        const pa = trade.purseAdjustment;
                        const hasPurse = Boolean(pa && pa.amount > 0 && pa.payerSide !== 'NONE');
                        const history = trade.counterOfferHistory || [];
                        const showHistory = Boolean(expandedHistory[trade._id]);

                        return (
                            <div
                                key={trade._id}
                                className="bg-admin-card border border-white/[0.08] rounded-2xl p-5 space-y-4"
                            >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                                        <span className="font-mono font-bold text-slate-200 bg-white/5 px-2 py-0.5 rounded">
                                            v{trade.version || 1}
                                        </span>
                                        <span className="font-bold text-white">
                                            {trade.senderTeam?.code || trade.senderTeamCode} ↔ {trade.receiverTeam?.code || trade.receiverTeamCode}
                                        </span>
                                        {hasPurse && (
                                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 font-semibold">
                                                <Coins size={11} />
                                                {pa.payerTeamCode || pa.payerSide} pays {pa.receiverTeamCode || 'Other'} ₹{toCr(pa.amount)} Cr
                                            </span>
                                        )}
                                        <span>· Created {new Date(trade.createdAt).toLocaleString()}</span>
                                        {trade.completedAt && (
                                            <span className="text-emerald-300">· Completed {new Date(trade.completedAt).toLocaleString()}</span>
                                        )}
                                    </div>

                                    <div className="flex items-center gap-2">
                                        <StatusBadge
                                            label={trade.status}
                                            variant={STATUS_TO_VARIANT[trade.status] || 'neutral'}
                                        />
                                        {trade.status === 'PENDING' && !isReadOnlySeason && (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setCancelTarget(trade);
                                                    setCancelReason('');
                                                }}
                                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 text-xs font-semibold"
                                            >
                                                <Ban size={12} /> Cancel
                                            </button>
                                        )}
                                    </div>
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                    <div className="bg-admin-navy-light border border-white/[0.06] rounded-xl p-3.5 space-y-2">
                                        <p className="text-[11px] font-bold uppercase tracking-wider text-blue-300">
                                            {trade.senderTeam?.name || trade.senderTeam?.code} Offers
                                        </p>
                                        {(trade.offerPlayers || []).map(p => (
                                            <div key={p._id} className="flex items-center justify-between text-xs bg-white/[0.03] px-3 py-2 rounded-lg">
                                                <div className="flex items-center gap-2">
                                                    <span className="font-semibold text-white">{p.name}</span>
                                                    <span className="text-slate-400">({p.role}{p.isOverseas ? ', OS' : ''})</span>
                                                    <span
                                                        className={cn(
                                                            'text-[10px] font-semibold px-1.5 py-0.5 rounded',
                                                            p.hasBeenTraded
                                                                ? 'bg-red-500/15 text-red-300'
                                                                : 'bg-emerald-500/15 text-emerald-300'
                                                        )}
                                                    >
                                                        {p.hasBeenTraded ? 'Traded' : 'Eligible'}
                                                    </span>
                                                </div>
                                                <span className="font-mono text-slate-300">{formatPrice(p)}</span>
                                            </div>
                                        ))}
                                    </div>

                                    <div className="bg-admin-navy-light border border-white/[0.06] rounded-xl p-3.5 space-y-2">
                                        <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-300">
                                            {trade.receiverTeam?.name || trade.receiverTeam?.code} Sends
                                        </p>
                                        {(trade.requestPlayers || []).map(p => (
                                            <div key={p._id} className="flex items-center justify-between text-xs bg-white/[0.03] px-3 py-2 rounded-lg">
                                                <div className="flex items-center gap-2">
                                                    <span className="font-semibold text-white">{p.name}</span>
                                                    <span className="text-slate-400">({p.role}{p.isOverseas ? ', OS' : ''})</span>
                                                    <span
                                                        className={cn(
                                                            'text-[10px] font-semibold px-1.5 py-0.5 rounded',
                                                            p.hasBeenTraded
                                                                ? 'bg-red-500/15 text-red-300'
                                                                : 'bg-emerald-500/15 text-emerald-300'
                                                        )}
                                                    >
                                                        {p.hasBeenTraded ? 'Traded' : 'Eligible'}
                                                    </span>
                                                </div>
                                                <span className="font-mono text-slate-300">{formatPrice(p)}</span>
                                            </div>
                                        ))}
                                    </div>
                                </div>

                                {(trade.cancellationReason || trade.failureReason) && (
                                    <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-xs text-red-200">
                                        <span className="font-bold">Reason ({trade.cancelledByRole || 'INFO'}): </span>
                                        {trade.cancellationReason || trade.failureReason}
                                    </div>
                                )}

                                {history.length > 0 && (
                                    <div className="pt-2 border-t border-white/[0.06]">
                                        <button
                                            type="button"
                                            onClick={() => setExpandedHistory(prev => ({ ...prev, [trade._id]: !prev[trade._id] }))}
                                            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-300 hover:text-white"
                                        >
                                            <History size={13} />
                                            <span>Counteroffer / Version History ({history.length})</span>
                                            {showHistory ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                                        </button>
                                        {showHistory && (
                                            <div className="mt-2.5 space-y-2">
                                                {history.map(h => (
                                                    <div key={h.version} className="bg-admin-navy border border-white/[0.06] rounded-xl p-3 text-xs text-slate-300">
                                                        <div className="flex justify-between font-semibold text-white mb-1">
                                                            <span>v{h.version}: {h.proposedByCode} → {h.toTeamCode}</span>
                                                            <span className="text-slate-400">{new Date(h.createdAt).toLocaleString()}</span>
                                                        </div>
                                                        <div>
                                                            Offered: {(h.offerPlayerSummaries || []).map(x => x.name).join(', ') || `${h.offerPlayers?.length || 0} player(s)`}
                                                            {' · '}
                                                            Requested: {(h.requestPlayerSummaries || []).map(x => x.name).join(', ') || `${h.requestPlayers?.length || 0} player(s)`}
                                                            {h.purseAdjustment?.amount > 0 && (
                                                                <span className="text-amber-300"> · Purse: {h.purseAdjustment.payerTeamCode} pays ₹{toCr(h.purseAdjustment.amount)} Cr</span>
                                                            )}
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        );
                    })}

                    {/* Pagination */}
                    {pagination.totalPages > 1 && (
                        <div className="flex items-center justify-between pt-2 text-xs text-slate-400">
                            <span>
                                Page {pagination.page} of {pagination.totalPages} ({pagination.total} total)
                            </span>
                            <div className="flex gap-2">
                                <button
                                    type="button"
                                    disabled={page <= 1}
                                    onClick={() => setPage(p => Math.max(1, p - 1))}
                                    className="px-3 py-1.5 rounded-lg bg-admin-card border border-white/10 text-white disabled:opacity-40"
                                >
                                    Previous
                                </button>
                                <button
                                    type="button"
                                    disabled={page >= pagination.totalPages}
                                    onClick={() => setPage(p => p + 1)}
                                    className="px-3 py-1.5 rounded-lg bg-admin-card border border-white/10 text-white disabled:opacity-40"
                                >
                                    Next
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {/* Confirm Trading Window Toggle */}
            <ConfirmDialog
                open={confirmToggle}
                title={`${isTradingOpen ? 'Close' : 'Open'} Player Trading Window?`}
                description={`Sets trade proposal creation and acceptance ${isTradingOpen ? 'disabled' : 'enabled'} across this season.`}
                confirmLabel={isTradingOpen ? 'Close Trading' : 'Open Trading'}
                variant={isTradingOpen ? 'gold' : 'green'}
                loading={togglingWindow}
                onConfirm={handleToggleTradingWindow}
                onCancel={() => setConfirmToggle(false)}
            />

            {/* Admin Cancel Pending Proposal Dialog (Mandatory Reason for Audit Log) */}
            {cancelTarget && (
                <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
                    <form
                        onSubmit={handleConfirmAdminCancel}
                        className="bg-admin-card border border-white/10 rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl"
                    >
                        <div className="flex items-center justify-between">
                            <h3 className="text-base font-bold text-white">Cancel Pending Trade Proposal</h3>
                            <button
                                type="button"
                                onClick={() => setCancelTarget(null)}
                                className="p-1 text-slate-400 hover:text-white"
                            >
                                <X size={18} />
                            </button>
                        </div>

                        <p className="text-xs text-slate-300">
                            Cancelling proposal <span className="font-bold text-white">{cancelTarget.senderTeam?.code} ↔ {cancelTarget.receiverTeam?.code}</span> (v{cancelTarget.version || 1}).
                            This action will be recorded permanently in the Season & Tournament audit logs.
                        </p>

                        <div>
                            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                                Mandatory Audit Reason
                            </label>
                            <textarea
                                required
                                rows={3}
                                value={cancelReason}
                                onChange={(e) => setCancelReason(e.target.value)}
                                placeholder="Explain why this pending trade proposal is being cancelled..."
                                className="w-full p-3 rounded-xl bg-admin-navy border border-white/10 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-admin-green"
                            />
                        </div>

                        <div className="flex justify-end gap-2 pt-2">
                            <button
                                type="button"
                                onClick={() => setCancelTarget(null)}
                                className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-300"
                            >
                                Keep Proposal
                            </button>
                            <button
                                type="submit"
                                disabled={cancelling || !cancelReason.trim()}
                                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-xs font-semibold text-white"
                            >
                                {cancelling ? 'Cancelling...' : 'Cancel & Log Audit'}
                            </button>
                        </div>
                    </form>
                </div>
            )}
        </div>
    );
};

export default TradeMonitorPage;
