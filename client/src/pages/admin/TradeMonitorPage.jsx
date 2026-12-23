import React, { useCallback, useEffect, useState } from 'react';
import {
    ArrowLeftRight,
    RefreshCw,
    AlertTriangle,
    CheckCircle2,
    Ban,
    Lock,
    Unlock,
    Eye,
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
import PageHeader from '../../components/admin/PageHeader';
import StatusBadge from '../../components/admin/StatusBadge';
import DataTable from '../../components/admin/DataTable';
import DetailDrawer from '../../components/admin/DetailDrawer';
import EmptyState from '../../components/admin/EmptyState';
import ConfirmDialog from '../../components/admin/ConfirmDialog';
import { toCr } from '../../utils/formatCurrency';
import { formatDisplayDate } from '../../utils/seasonStatus';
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
    const [summary, setSummary] = useState({});
    const [isTradingOpen, setIsTradingOpen] = useState(false);
    const [limits, setLimits] = useState({ maxSquadSize: 25, maxOverseas: 8, minSquadSize: 0 });
    const [pagination, setPagination] = useState({ page: 1, limit: 20, total: 0, totalPages: 1 });

    const [statusFilter, setStatusFilter] = useState('ALL');
    const [teamFilter, setTeamFilter] = useState('');
    const [page, setPage] = useState(1);

    const [detailTrade, setDetailTrade] = useState(null);
    const [cancelTarget, setCancelTarget] = useState(null);
    const [cancelReason, setCancelReason] = useState('');
    const [cancelling, setCancelling] = useState(false);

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
            setSuccessMsg(`Cancelled trade proposal (${cancelTarget.senderTeam?.code} ↔ ${cancelTarget.receiverTeam?.code}).`);
            setCancelTarget(null);
            setDetailTrade(null);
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
                description="Select a tournament and season from the top header to monitor trades."
            />
        );
    }

    const columns = [
        {
            key: 'teams',
            label: 'Teams',
            render: (t) => (
                <div className="font-medium text-[#111827]">
                    {t.senderTeam?.code || t.senderTeamCode} ↔ {t.receiverTeam?.code || t.receiverTeamCode}
                    <span className="ml-2 text-xs text-[#64748B]">v{t.version || 1}</span>
                </div>
            )
        },
            {
                key: 'summary',
                label: 'Player Exchange',
                render: (t) => {
                    const offered =
                        (t.offerPlayers || []).length > 0
                            ? (t.offerPlayers || []).map((p) => p.name).join(', ')
                            : 'No players (Purse compensation)';
                    const requested =
                        (t.requestPlayers || []).length > 0
                            ? (t.requestPlayers || []).map((p) => p.name).join(', ')
                            : 'No players (Purse compensation)';
                    return (
                        <div className="text-xs text-[#64748B] max-w-[300px] truncate" title={`${offered} ↔ ${requested}`}>
                            <span className="text-[#111827]">{offered}</span> ↔ <span>{requested}</span>
                        </div>
                    );
                }
            },
        {
            key: 'purse',
            label: 'Purse Adjustment',
            render: (t) => {
                const pa = t.purseAdjustment;
                if (!pa || !(pa.amount > 0) || pa.payerSide === 'NONE') {
                    return <span className="text-xs text-[#64748B]">None</span>;
                }
                return (
                    <span className="text-xs font-medium text-[#D97706] tabular-nums">
                        {pa.payerTeamCode || pa.payerSide} +₹{toCr(pa.amount)} Cr
                    </span>
                );
            }
        },
        {
            key: 'status',
            label: 'Status',
            render: (t) => (
                <StatusBadge label={t.status} variant={STATUS_TO_VARIANT[t.status] || 'neutral'} />
            )
        },
        {
            key: 'createdAt',
            label: 'Date',
            render: (t) => (
                <span className="text-xs text-[#64748B] tabular-nums">
                    {formatDisplayDate(t.completedAt || t.createdAt)}
                </span>
            )
        },
        {
            key: 'actions',
            label: '',
            align: 'right',
            render: (t) => (
                <div className="inline-flex items-center gap-2">
                    <button
                        type="button"
                        onClick={(e) => {
                            e.stopPropagation();
                            setDetailTrade(t);
                        }}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#059669] hover:text-[#047857]"
                    >
                        <Eye size={13} /> Details
                    </button>
                    {t.status === 'PENDING' && !isReadOnlySeason && (
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                setCancelTarget(t);
                                setCancelReason('');
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white hover:bg-red-50 border border-[#E2E8F0] hover:border-red-200 text-[#DC2626] text-xs font-medium"
                        >
                            <Ban size={12} /> Cancel
                        </button>
                    )}
                </div>
            )
        }
    ];

    return (
        <div className="space-y-6">
            <PageHeader
                title="Trades"
                description={`Pending: ${summary.PENDING ?? 0} · Completed: ${summary.COMPLETED ?? 0} · Limits: ${limits.maxSquadSize} squad / ${limits.maxOverseas} overseas · 1 trade per player`}
                actions={
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            disabled={isReadOnlySeason}
                            onClick={() => setConfirmToggle(true)}
                            className={cn(
                                'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-medium border transition-colors disabled:opacity-40',
                                isTradingOpen
                                    ? 'bg-[#059669] border-[#059669] text-white'
                                    : 'bg-white border-[#E2E8F0] text-[#111827] hover:bg-[#F8FAFC]'
                            )}
                        >
                            {isTradingOpen ? <Unlock size={14} /> : <Lock size={14} />}
                            <span>Trading: {isTradingOpen ? 'Open' : 'Closed'}</span>
                        </button>
                        <button
                            type="button"
                            onClick={loadMonitorData}
                            disabled={loading}
                            className="p-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#64748B]"
                            title="Refresh"
                        >
                            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                        </button>
                    </div>
                }
            />

            {error && (
                <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-[#DC2626] text-xs font-medium flex items-center gap-2">
                    <AlertTriangle size={15} className="shrink-0" />
                    <span>{error}</span>
                </div>
            )}

            {successMsg && (
                <div className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium flex items-center gap-2">
                    <CheckCircle2 size={15} className="shrink-0" />
                    <span>{successMsg}</span>
                </div>
            )}

            {/* Filters Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1 bg-white border border-[#E2E8F0] rounded-lg p-1">
                    {STATUS_TABS.map((st) => (
                        <button
                            key={st}
                            type="button"
                            onClick={() => {
                                setStatusFilter(st);
                                setPage(1);
                            }}
                            className={cn(
                                'px-2.5 py-1 rounded-md text-xs font-medium transition-colors',
                                statusFilter === st
                                    ? 'bg-[#059669] text-white'
                                    : 'text-[#64748B] hover:text-[#111827]'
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
                    className="h-9 px-3 rounded-lg bg-white border border-[#E2E8F0] text-xs font-medium text-[#111827]"
                >
                    <option value="">All Teams</option>
                    {teams.map((t) => (
                        <option key={t.code} value={t.code}>
                            {t.code} — {t.name}
                        </option>
                    ))}
                </select>
            </div>

            <DataTable
                columns={columns}
                data={trades}
                keyField="_id"
                loading={loading && trades.length === 0}
                searchable
                searchPlaceholder="Filter loaded trades..."
                searchKeys={['status']}
                onRowClick={setDetailTrade}
                emptyTitle="No Trades Found"
                emptyDescription="No proposals or executed trades match the current filters for this season."
            />

            {pagination.totalPages > 1 && (
                <div className="flex items-center justify-between text-xs text-[#64748B]">
                    <span>
                        Page {pagination.page} of {pagination.totalPages} ({pagination.total} total)
                    </span>
                    <div className="flex gap-2">
                        <button
                            type="button"
                            disabled={page <= 1}
                            onClick={() => setPage((p) => Math.max(1, p - 1))}
                            className="px-3 py-1.5 rounded-lg bg-white border border-[#E2E8F0] text-[#111827] disabled:opacity-40"
                        >
                            Previous
                        </button>
                        <button
                            type="button"
                            disabled={page >= pagination.totalPages}
                            onClick={() => setPage((p) => p + 1)}
                            className="px-3 py-1.5 rounded-lg bg-white border border-[#E2E8F0] text-[#111827] disabled:opacity-40"
                        >
                            Next
                        </button>
                    </div>
                </div>
            )}

            {/* Trade Detail Drawer */}
            <DetailDrawer
                open={Boolean(detailTrade)}
                title={detailTrade ? `${detailTrade.senderTeam?.code || detailTrade.senderTeamCode} ↔ ${detailTrade.receiverTeam?.code || detailTrade.receiverTeamCode}` : 'Trade Details'}
                subtitle={detailTrade ? `Version ${detailTrade.version || 1} · Created ${new Date(detailTrade.createdAt).toLocaleString()}` : ''}
                badge={
                    detailTrade && (
                        <StatusBadge
                            label={detailTrade.status}
                            variant={STATUS_TO_VARIANT[detailTrade.status] || 'neutral'}
                        />
                    )
                }
                onClose={() => setDetailTrade(null)}
                footer={
                    detailTrade?.status === 'PENDING' && !isReadOnlySeason ? (
                        <button
                            type="button"
                            onClick={() => {
                                setCancelTarget(detailTrade);
                                setCancelReason('');
                            }}
                            className="px-4 py-2 rounded-lg bg-[#DC2626] hover:bg-red-700 text-white text-sm font-medium inline-flex items-center gap-1.5"
                        >
                            <Ban size={14} /> Cancel Pending Trade
                        </button>
                    ) : null
                }
            >
                {detailTrade && (
                    <div className="space-y-5 text-sm">
                        {detailTrade.purseAdjustment?.amount > 0 && detailTrade.purseAdjustment?.payerSide !== 'NONE' && (
                            <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs font-medium">
                                Purse Adjustment: {detailTrade.purseAdjustment.payerTeamCode || detailTrade.purseAdjustment.payerSide} pays{' '}
                                {detailTrade.purseAdjustment.receiverTeamCode || 'Receiving Team'} ₹{toCr(detailTrade.purseAdjustment.amount)} Cr
                            </div>
                        )}

                        <div className="space-y-2">
                            <h4 className="text-xs font-semibold text-[#64748B]">
                                {detailTrade.senderTeam?.name || detailTrade.senderTeam?.code} Offers
                            </h4>
                            <div className="border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
                                {(detailTrade.offerPlayers || []).length === 0 ? (
                                    <p className="px-3.5 py-2.5 text-xs text-[#64748B] italic">
                                        No players offered (Purse compensation trade)
                                    </p>
                                ) : (
                                    (detailTrade.offerPlayers || []).map((p) => (
                                        <div key={p._id} className="px-3.5 py-2.5 flex items-center justify-between text-xs">
                                            <div>
                                                <span className="font-medium text-[#111827]">{p.name}</span>
                                                <span className="text-[#64748B] ml-1.5">({p.role}{p.isOverseas ? ', OS' : ''})</span>
                                            </div>
                                            <span className="font-mono text-[#111827]">{formatPrice(p)}</span>
                                        </div>
                                    ))
                                )}
                            </div>
                        </div>

                        <div className="space-y-2">
                            <h4 className="text-xs font-semibold text-[#64748B]">
                                {detailTrade.receiverTeam?.name || detailTrade.receiverTeam?.code} Sends
                            </h4>
                            <div className="border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
                                {(detailTrade.requestPlayers || []).length === 0 ? (
                                    <p className="px-3.5 py-2.5 text-xs text-[#64748B] italic">
                                        No players sent (Purse compensation trade)
                                    </p>
                                ) : (
                                    (detailTrade.requestPlayers || []).map((p) => (
                                        <div key={p._id} className="px-3.5 py-2.5 flex items-center justify-between text-xs">
                                            <div>
                                                <span className="font-medium text-[#111827]">{p.name}</span>
                                                <span className="text-[#64748B] ml-1.5">({p.role}{p.isOverseas ? ', OS' : ''})</span>
                                            </div>
                                            <span className="font-mono text-[#111827]">{formatPrice(p)}</span>
                                        </div>
                                    ))
                                )}
                            </div>
                        </div>

                        {(detailTrade.cancellationReason || detailTrade.failureReason) && (
                            <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-[#DC2626]">
                                <strong>Reason ({detailTrade.cancelledByRole || 'INFO'}): </strong>
                                {detailTrade.cancellationReason || detailTrade.failureReason}
                            </div>
                        )}

                        {Array.isArray(detailTrade.counterOfferHistory) && detailTrade.counterOfferHistory.length > 0 && (
                            <div className="space-y-2">
                                <h4 className="text-xs font-semibold text-[#64748B]">
                                    Counteroffer History ({detailTrade.counterOfferHistory.length})
                                </h4>
                                <div className="space-y-2">
                                    {detailTrade.counterOfferHistory.map((h) => (
                                        <div key={h.version} className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs space-y-1">
                                            <div className="flex justify-between font-medium text-[#111827]">
                                                <span>v{h.version}: {h.proposedByCode} → {h.toTeamCode}</span>
                                                <span className="text-[#64748B]">{new Date(h.createdAt).toLocaleString()}</span>
                                            </div>
                                            <p className="text-[#64748B]">
                                                Offered: {(h.offerPlayerSummaries || []).map((x) => x.name).join(', ') || `${h.offerPlayers?.length || 0} player(s)`}
                                                {' · '}
                                                Requested: {(h.requestPlayerSummaries || []).map((x) => x.name).join(', ') || `${h.requestPlayers?.length || 0} player(s)`}
                                            </p>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </DetailDrawer>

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

            {cancelTarget && (
                <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
                    <form
                        onSubmit={handleConfirmAdminCancel}
                        className="bg-white border border-[#E2E8F0] rounded-xl max-w-md w-full max-h-[90dvh] overflow-y-auto p-4 sm:p-6 space-y-4 shadow-xl"
                    >
                        <div className="flex items-center justify-between">
                            <h3 className="text-base font-semibold text-[#111827]">Cancel Pending Trade</h3>
                            <button
                                type="button"
                                onClick={() => setCancelTarget(null)}
                                className="p-1 text-[#64748B] hover:text-[#111827]"
                            >
                                <X size={18} />
                            </button>
                        </div>

                        <p className="text-xs text-[#64748B]">
                            Cancelling <strong className="text-[#111827]">{cancelTarget.senderTeam?.code} ↔ {cancelTarget.receiverTeam?.code}</strong> (v{cancelTarget.version || 1}). Logged permanently in audit logs.
                        </p>

                        <div>
                            <label className="block text-xs font-medium text-[#64748B] mb-1">
                                Mandatory Audit Reason
                            </label>
                            <textarea
                                required
                                rows={3}
                                value={cancelReason}
                                onChange={(e) => setCancelReason(e.target.value)}
                                placeholder="Reason for cancelling pending trade..."
                                className="w-full p-3 rounded-lg bg-white border border-[#E2E8F0] text-sm text-[#111827] placeholder-[#94A3B8] focus:outline-none focus:border-[#059669]"
                            />
                        </div>

                        <div className="flex justify-end gap-2 pt-2">
                            <button
                                type="button"
                                onClick={() => setCancelTarget(null)}
                                className="px-4 py-2 rounded-lg bg-white border border-[#E2E8F0] text-sm font-medium text-[#111827]"
                            >
                                Keep
                            </button>
                            <button
                                type="submit"
                                disabled={cancelling || !cancelReason.trim()}
                                className="px-4 py-2 rounded-lg bg-[#DC2626] hover:bg-red-700 disabled:opacity-50 text-sm font-medium text-white"
                            >
                                {cancelling ? 'Cancelling...' : 'Cancel Trade'}
                            </button>
                        </div>
                    </form>
                </div>
            )}
        </div>
    );
};

export default TradeMonitorPage;
