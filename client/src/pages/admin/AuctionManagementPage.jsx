import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
    Gavel,
    Users,
    CheckCircle2,
    Ban,
    RefreshCw,
    AlertTriangle,
    ArrowLeft,
    RotateCcw,
    X as XIcon,
    Radio,
    Search
} from 'lucide-react';
import { useAdminContext } from '../../components/admin/AdminContext';
import { useSocket } from '../../context/SocketContext';
import {
    getAuctionStatus,
    getPlayers,
    getAdminSeasonDetail,
    getRtmState,
    startAuction,
    startSetAuction,
    setAuctionMode,
    stopAutoSetAuction,
    nextPlayer,
    controlTimer,
    endTurn,
    requeuePlayer
} from '../../services/api';
import StatCard from '../../components/admin/StatCard';
import StatusBadge from '../../components/admin/StatusBadge';
import ConfirmDialog from '../../components/admin/ConfirmDialog';
import EmptyState from '../../components/admin/EmptyState';
import LoadingState from '../../components/admin/LoadingState';
import AuctionPlayerPanel from '../../components/admin/AuctionPlayerPanel';
import AuctionControlPanel from '../../components/admin/AuctionControlPanel';
import TeamPurseTable from '../../components/admin/TeamPurseTable';
import RtmAuctionPanel from '../../components/RtmAuctionPanel';
import { toCr } from '../../utils/formatCurrency';

const AuctionManagementPage = () => {
    const { selectedParent, selectedSeason, selectedSeasonId } = useAdminContext();
    const { socket, isConnected } = useSocket();

    const [auctionState, setAuctionState] = useState(null);
    const [players, setPlayers] = useState([]);
    const [seasonDetail, setSeasonDetail] = useState(null);
    const [rtmState, setRtmState] = useState(null);

    const [loading, setLoading] = useState(false);
    const [submittingAction, setSubmittingAction] = useState(null);
    const [error, setError] = useState('');
    const [successMsg, setSuccessMsg] = useState('');

    // Session event log (real-time Socket.IO events received while viewing this season)
    const [activityLog, setActivityLog] = useState([]);

    // Confirmation modals & Unsold Queue drawer
    const [confirmUnsold, setConfirmUnsold] = useState(false);
    const [forceSellConfirm, setForceSellConfirm] = useState(null); // { teamCode, amountCr }
    const [showUnsoldModal, setShowUnsoldModal] = useState(false);
    const [unsoldSearch, setUnsoldSearch] = useState('');

    const activeSeason = seasonDetail || selectedSeason;
    const isEndedOrClosed =
        activeSeason?.status === 'CLOSED' ||
        activeSeason?.status === 'ARCHIVED' ||
        activeSeason?.seasonPhase === 'SEASON_ENDED';

    const seasonNumber = Number(activeSeason?.seasonNumber ?? activeSeason?.season ?? 1);
    const retentionBlockingStart = seasonNumber >= 2 && !activeSeason?.retentionLocked;
    const rtmPending = Boolean(auctionState?.rtmState?.active || rtmState?.active);

    const appendEventLog = useCallback((type, message) => {
        setActivityLog((prev) => [
            { id: `${Date.now()}-${Math.random()}`, type, message, time: new Date().toLocaleTimeString() },
            ...prev.slice(0, 24)
        ]);
    }, []);

    const loadAuctionWorkspace = useCallback(async () => {
        if (!selectedSeasonId) {
            setAuctionState(null);
            setPlayers([]);
            setSeasonDetail(null);
            setRtmState(null);
            return;
        }
        setLoading(true);
        setError('');
        try {
            const [statusRes, playersRes, detailRes] = await Promise.all([
                getAuctionStatus(selectedSeasonId),
                getPlayers({}, selectedSeasonId),
                getAdminSeasonDetail(selectedSeasonId)
            ]);
            setAuctionState(statusRes);
            setPlayers(Array.isArray(playersRes) ? playersRes : []);
            const sDoc = detailRes?.season || detailRes?.tournament || null;
            setSeasonDetail(sDoc);
            setRtmState(statusRes?.rtmState || null);

            if (Number(sDoc?.seasonNumber ?? sDoc?.season ?? 1) >= 2) {
                getRtmState(selectedSeasonId)
                    .then((r) => setRtmState(r?.rtmState || null))
                    .catch(() => {});
            }
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Failed to load season auction state.');
        } finally {
            setLoading(false);
        }
    }, [selectedSeasonId]);

    useEffect(() => {
        setActivityLog([]);
        setSuccessMsg('');
        loadAuctionWorkspace();
    }, [loadAuctionWorkspace]);

    // Season-scoped Socket.IO subscription with cleanup & reconnect refresh
    useEffect(() => {
        if (!socket || !selectedSeasonId) return;

        // Server season:join_admin_room already emits a fresh auction:sync payload
        const joinRoomAndSync = () => {
            socket.emit('season:join_admin_room', selectedSeasonId);
        };

        const handleStatePayload = (data) => {
            if (data?.seasonId && String(data.seasonId) !== String(selectedSeasonId)) return;
            setAuctionState(data);
            if (data?.rtmState) setRtmState(data.rtmState);
        };

        const handleAuctionStart = (data) => {
            if (data?.seasonId && String(data.seasonId) !== String(selectedSeasonId)) return;
            appendEventLog('NOMINATED', `${data?.currentPlayer?.name || 'Player'} placed on the block at ₹${toCr(data?.currentBid || 0)} Cr`);
        };

        const handleBidPlaced = (data) => {
            if (data?.seasonId && String(data.seasonId) !== String(selectedSeasonId)) return;
            appendEventLog('BID', `New bid placed: ₹${toCr(data?.amount || 0)} Cr`);
        };

        const handlePlayerSold = (data) => {
            if (data?.seasonId && String(data.seasonId) !== String(selectedSeasonId)) return;
            if (data?.isSold && data?.soldTo) {
                appendEventLog('SOLD', `${data.player?.name || 'Player'} sold to ${data.soldTo.name || data.soldTo.id} for ₹${toCr(data.price)} Cr`);
            } else {
                appendEventLog('UNSOLD', `${data?.player?.name || 'Player'} went UNSOLD`);
            }
            getPlayers({}, selectedSeasonId).then((res) => Array.isArray(res) && setPlayers(res)).catch(() => {});
        };

        const handleRtmOpportunity = (data) => {
            if (data?.seasonId && String(data.seasonId) !== String(selectedSeasonId)) return;
            setRtmState({ ...data?.rtmState, player: data?.player });
            appendEventLog('RTM', `RTM opportunity opened for ${data?.player?.name || 'Player'}`);
        };

        const handleRtmTransition = (data) => {
            if (data?.seasonId && String(data.seasonId) !== String(selectedSeasonId)) return;
            if (data?.rtmState) setRtmState((prev) => ({ ...prev, ...data.rtmState }));
        };

        const handleRtmCompleted = (data) => {
            if (data?.seasonId && String(data.seasonId) !== String(selectedSeasonId)) return;
            setRtmState(
                data?.auctionState?.rtmState || {
                    active: false,
                    phase: 'COMPLETED',
                    winnerTeamCode: data?.winningTeam?.id,
                    finalPrice: data?.finalPrice,
                    rtmCardConsumed: data?.rtmCardConsumed,
                    player: data?.player
                }
            );
            appendEventLog('RTM_DONE', `RTM completed for ${data?.player?.name || 'Player'}`);
            socket.emit('auction:request_sync', selectedSeasonId);
        };

        const handleSetCompleted = (data) => {
            if (data?.seasonId && String(data.seasonId) !== String(selectedSeasonId)) return;
            const s = data?.setState;
            appendEventLog('SET_DONE', `Set ${s?.currentSetNumber} (${s?.currentSetName || ''}) completed — Sold ${s?.soldCount || 0}, Unsold ${s?.unsoldCount || 0}`);
        };

        joinRoomAndSync();
        socket.on('connect', joinRoomAndSync);
        socket.on('auction:sync', handleStatePayload);
        socket.on('auction:state', handleStatePayload);
        socket.on('auctionStart', handleAuctionStart);
        socket.on('bidPlaced', handleBidPlaced);
        socket.on('playerSold', handlePlayerSold);
        socket.on('rtm:opportunity', handleRtmOpportunity);
        socket.on('rtm:former_decision_1', handleRtmTransition);
        socket.on('rtm:counter_opportunity', handleRtmTransition);
        socket.on('rtm:counter_submitted', handleRtmTransition);
        socket.on('rtm:former_final_decision', handleRtmTransition);
        socket.on('rtm:completed', handleRtmCompleted);
        socket.on('auction:set_completed', handleSetCompleted);

        return () => {
            socket.off('connect', joinRoomAndSync);
            socket.off('auction:sync', handleStatePayload);
            socket.off('auction:state', handleStatePayload);
            socket.off('auctionStart', handleAuctionStart);
            socket.off('bidPlaced', handleBidPlaced);
            socket.off('playerSold', handlePlayerSold);
            socket.off('rtm:opportunity', handleRtmOpportunity);
            socket.off('rtm:former_decision_1', handleRtmTransition);
            socket.off('rtm:counter_opportunity', handleRtmTransition);
            socket.off('rtm:counter_submitted', handleRtmTransition);
            socket.off('rtm:former_final_decision', handleRtmTransition);
            socket.off('rtm:completed', handleRtmCompleted);
            socket.off('auction:set_completed', handleSetCompleted);
        };
    }, [socket, selectedSeasonId, appendEventLog]);

    const runAction = async (actionKey, fn, successText = '') => {
        if (submittingAction) return;
        setSubmittingAction(actionKey);
        setError('');
        setSuccessMsg('');
        try {
            const res = await fn();
            if (successText) setSuccessMsg(successText);
            if (res?.state) setAuctionState(res.state);
            else await loadAuctionWorkspace();
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Auction action failed.');
        } finally {
            setSubmittingAction(null);
        }
    };

    const playerCounts = useMemo(() => {
        const available = players.filter((p) => p.status === 'AVAILABLE').length;
        const sold = players.filter((p) => p.status === 'SOLD').length;
        const unsold = players.filter((p) => p.status === 'UNSOLD').length;
        return { total: players.length, available, sold, unsold };
    }, [players]);

    const unsoldList = useMemo(() => {
        const list = players.filter((p) => p.status === 'UNSOLD');
        if (!unsoldSearch.trim()) return list;
        const q = unsoldSearch.trim().toLowerCase();
        return list.filter(
            (p) =>
                String(p.name || '').toLowerCase().includes(q) ||
                String(p.role || '').toLowerCase().includes(q) ||
                String(p.country || '').toLowerCase().includes(q)
        );
    }, [players, unsoldSearch]);

    const handleRequeue = async (player) => {
        if (!selectedSeasonId || submittingAction) return;
        setSubmittingAction(`requeue-${player._id}`);
        setError('');
        setSuccessMsg('');
        try {
            await requeuePlayer(player._id, selectedSeasonId);
            setPlayers((prev) => prev.map((p) => (p._id === player._id ? { ...p, status: 'AVAILABLE' } : p)));
            setSuccessMsg(`Requeued "${player.name}" back to the available pool.`);
            appendEventLog('REQUEUED', `${player.name} returned to available pool`);
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Failed to requeue player.');
        } finally {
            setSubmittingAction(null);
        }
    };

    if (!selectedSeasonId) {
        return (
            <EmptyState
                icon={Gavel}
                title="No Child Season Selected"
                description="Select a Parent Tournament and Child Season in the Context Bar above to manage its auction."
                action={
                    <Link
                        to="/admin/tournaments"
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-admin-green/15 border border-admin-green/30 text-admin-green text-xs font-semibold"
                    >
                        <ArrowLeft size={14} /> Open Tournament Directory
                    </Link>
                }
            />
        );
    }

    const teams = auctionState?.teams || [];
    const maxSquad = activeSeason?.auctionConfig?.maxSquadSize ?? 25;
    const maxOverseas = activeSeason?.auctionConfig?.maxOverseas ?? 8;

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
                <div>
                    <div className="flex flex-wrap items-center gap-2 mb-1">
                        <StatusBadge label={selectedParent?.name || 'Tournament'} variant="blue" />
                        <StatusBadge
                            label={activeSeason?.seasonName || `Season ${seasonNumber}`}
                            variant="green"
                        />
                        <StatusBadge
                            label={isConnected ? 'Socket Connected' : 'Socket Disconnected'}
                            variant={isConnected ? 'green' : 'gold'}
                            pulse={isConnected}
                        />
                        {isEndedOrClosed && <StatusBadge label="Read-Only Season" variant="danger" />}
                    </div>
                    <h2 className="text-xl font-bold text-white tracking-tight">Live Auction Management</h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                        Scoped room <code className="text-slate-300">season:{selectedSeasonId}</code> · Season 1 legacy &amp; Season 2+ isolated collections preserved.
                    </p>
                </div>

                <button
                    type="button"
                    onClick={loadAuctionWorkspace}
                    disabled={loading}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-200 disabled:opacity-50"
                >
                    <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Sync State
                </button>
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

            {/* KPI Row */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <StatCard label="Total Pool" value={playerCounts.total} subtext="Players in season" icon={Users} accent="blue" />
                <StatCard label="Available" value={playerCounts.available} subtext="Waiting in sets" icon={Gavel} accent="green" />
                <StatCard label="Sold" value={playerCounts.sold} subtext="Signed to squads" icon={CheckCircle2} accent="gold" />
                <StatCard label="Unsold" value={playerCounts.unsold} subtext="Eligible to requeue" icon={Ban} accent="danger" />
            </div>

            {loading && !auctionState ? (
                <LoadingState label="Syncing season auction state..." />
            ) : (
                <>
                    {/* Player Stage & Control Deck */}
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                        <div className="lg:col-span-8 space-y-6">
                            <AuctionPlayerPanel
                                auctionState={auctionState}
                                currentPlayer={auctionState?.currentPlayer}
                                currentBid={auctionState?.currentBid || 0}
                                highestBidder={auctionState?.highestBidder}
                            />

                            {/* Season 2+ RTM Protection & Live Panel */}
                            {seasonNumber >= 2 && (rtmState?.active || rtmState?.phase === 'COMPLETED') && (
                                <RtmAuctionPanel
                                    tournamentId={selectedSeasonId}
                                    rtmState={rtmState}
                                    currentPlayer={auctionState?.currentPlayer}
                                    teams={teams}
                                    myTeamCode={null}
                                    onCompletedRefresh={loadAuctionWorkspace}
                                />
                            )}

                            {/* Live Bid History / Session Socket Activity */}
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-5 space-y-3">
                                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                                        Current Round Bid History
                                    </h3>
                                    {(auctionState?.bidHistory || []).length === 0 ? (
                                        <p className="text-xs text-slate-500 italic">No bids placed for current player.</p>
                                    ) : (
                                        <div className="space-y-2 max-h-48 overflow-y-auto">
                                            {auctionState.bidHistory.map((b, idx) => (
                                                <div
                                                    key={idx}
                                                    className="px-3 py-2 rounded-xl bg-admin-navy-light border border-white/[0.06] flex items-center justify-between text-xs"
                                                >
                                                    <span className="font-semibold text-white">{b.team}</span>
                                                    <span className="font-bold text-admin-green tabular-nums">
                                                        ₹{toCr(b.amount)} Cr
                                                    </span>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>

                                <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-5 space-y-3">
                                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                                        <Radio size={12} className="text-admin-green" /> Live Session Activity
                                    </h3>
                                    {activityLog.length === 0 ? (
                                        <p className="text-xs text-slate-500 italic">
                                            Listening for Socket.IO auction events in season {selectedSeasonId}...
                                        </p>
                                    ) : (
                                        <div className="space-y-2 max-h-48 overflow-y-auto">
                                            {activityLog.map((ev) => (
                                                <div
                                                    key={ev.id}
                                                    className="px-3 py-2 rounded-xl bg-admin-navy-light border border-white/[0.06] text-xs"
                                                >
                                                    <div className="flex items-center justify-between">
                                                        <span className="font-semibold text-admin-green">{ev.type}</span>
                                                        <span className="text-[10px] text-slate-500 tabular-nums">{ev.time}</span>
                                                    </div>
                                                    <p className="text-slate-300 mt-0.5">{ev.message}</p>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>

                        <div className="lg:col-span-4">
                            <AuctionControlPanel
                                auctionState={auctionState}
                                teams={teams}
                                unsoldCount={playerCounts.unsold}
                                isReadOnly={isEndedOrClosed}
                                rtmPending={rtmPending}
                                retentionBlockingStart={retentionBlockingStart}
                                submittingAction={submittingAction}
                                onStartAuction={() =>
                                    runAction('start', () => startAuction(selectedSeasonId), 'Auction started.')
                                }
                                onStartSet={(setNum) =>
                                    runAction('startSet', () => startSetAuction(setNum, selectedSeasonId), `Started Set ${setNum} automatic auction.`)
                                }
                                onStopAuto={() =>
                                    runAction('stopAuto', () => stopAutoSetAuction(selectedSeasonId), 'Automatic progression stopped.')
                                }
                                onChangeMode={(mode) =>
                                    runAction('mode', () => setAuctionMode(mode, selectedSeasonId), `Switched mode setting (${mode}).`)
                                }
                                onNextPlayer={() =>
                                    runAction('next', () => nextPlayer(selectedSeasonId), 'Brought next player live.')
                                }
                                onResume={() =>
                                    runAction('resume', () => controlTimer('resume', selectedSeasonId))
                                }
                                onPause={() =>
                                    runAction('pause', () => controlTimer('pause', selectedSeasonId))
                                }
                                onResetTimer={() =>
                                    runAction('reset', () => controlTimer('reset', selectedSeasonId))
                                }
                                onRequestMarkUnsold={() => setConfirmUnsold(true)}
                                onRequestForceSell={(teamCode, amountCr) =>
                                    setForceSellConfirm({ teamCode, amountCr })
                                }
                                onOpenUnsoldModal={() => setShowUnsoldModal(true)}
                            />
                        </div>
                    </div>

                    {/* Team Purse & Squad Table */}
                    <div className="space-y-3">
                        <h3 className="text-base font-bold text-white">Team Purse &amp; Squad Availability</h3>
                        <TeamPurseTable teams={teams} maxSquad={maxSquad} maxOverseas={maxOverseas} />
                    </div>
                </>
            )}

            {/* Mark Unsold Confirm Dialog */}
            <ConfirmDialog
                open={confirmUnsold}
                title="Mark Current Player Unsold?"
                description={`Marks "${auctionState?.currentPlayer?.name || 'Current Player'}" as UNSOLD and clears the active round.`}
                confirmLabel="Mark UNSOLD"
                variant="danger"
                loading={submittingAction === 'unsold'}
                onConfirm={async () => {
                    await runAction('unsold', () => endTurn(null, 0, selectedSeasonId), 'Player marked UNSOLD.');
                    setConfirmUnsold(false);
                }}
                onCancel={() => setConfirmUnsold(false)}
            />

            {/* Force Sell Confirm Dialog */}
            <ConfirmDialog
                open={Boolean(forceSellConfirm)}
                title="Confirm Force Sale"
                description={`Force sell "${auctionState?.currentPlayer?.name || 'Current Player'}" to ${forceSellConfirm?.teamCode} for ₹${toCr(forceSellConfirm?.amountCr || 0)} Cr?`}
                confirmLabel="Confirm Force Sell"
                variant="gold"
                loading={submittingAction === 'forcesell'}
                onConfirm={async () => {
                    const target = forceSellConfirm;
                    await runAction(
                        'forcesell',
                        () => endTurn(target.teamCode, target.amountCr, selectedSeasonId),
                        `Sold to ${target.teamCode} for ₹${toCr(target.amountCr)} Cr.`
                    );
                    setForceSellConfirm(null);
                }}
                onCancel={() => setForceSellConfirm(null)}
            />

            {/* Dark-Themed Unsold Players Queue Modal */}
            {showUnsoldModal && (
                <div
                    className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
                    role="dialog"
                    aria-modal="true"
                >
                    <div className="bg-admin-card border border-white/10 rounded-2xl max-w-2xl w-full max-h-[85vh] flex flex-col shadow-2xl overflow-hidden">
                        <div className="p-5 border-b border-white/[0.08] flex items-center justify-between gap-3">
                            <div>
                                <h3 className="text-base font-bold text-white">
                                    Unsold Players Queue ({playerCounts.unsold})
                                </h3>
                                <p className="text-xs text-slate-400">
                                    Requeue unsold players back into the AVAILABLE pool for this season.
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setShowUnsoldModal(false)}
                                className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white"
                            >
                                <XIcon size={16} />
                            </button>
                        </div>

                        <div className="p-4 border-b border-white/[0.06] bg-admin-navy-light/50">
                            <div className="relative">
                                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                                <input
                                    type="text"
                                    value={unsoldSearch}
                                    onChange={(e) => setUnsoldSearch(e.target.value)}
                                    placeholder="Search unsold players..."
                                    className="w-full pl-9 pr-3.5 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-admin-green/60"
                                />
                            </div>
                        </div>

                        <div className="p-4 overflow-y-auto space-y-2.5 flex-1">
                            {unsoldList.length === 0 ? (
                                <p className="text-center text-xs text-slate-500 py-8 italic">
                                    No unsold players match your search in this season.
                                </p>
                            ) : (
                                unsoldList.map((p) => (
                                    <div
                                        key={p._id}
                                        className="p-3.5 rounded-xl bg-admin-navy-light border border-white/[0.07] flex items-center justify-between gap-3"
                                    >
                                        <div className="min-w-0">
                                            <p className="text-sm font-semibold text-white truncate">{p.name}</p>
                                            <p className="text-xs text-slate-400 tabular-nums">
                                                {p.role} · {p.country} · Base ₹{toCr(p.basePrice ?? 0)} Cr
                                            </p>
                                        </div>
                                        <button
                                            type="button"
                                            disabled={isEndedOrClosed || Boolean(submittingAction)}
                                            onClick={() => handleRequeue(p)}
                                            className="px-3 py-1.5 rounded-xl bg-admin-green/15 hover:bg-admin-green/25 border border-admin-green/30 text-admin-green text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-40 shrink-0"
                                        >
                                            <RotateCcw size={12} /> Requeue
                                        </button>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default AuctionManagementPage;
