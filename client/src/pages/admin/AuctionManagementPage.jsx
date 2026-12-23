import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
    Gavel,
    RefreshCw,
    AlertTriangle,
    CheckCircle2,
    ArrowLeft,
    RotateCcw,
    Search,
    SlidersHorizontal,
    X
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
import PageHeader from '../../components/admin/PageHeader';
import StatusBadge from '../../components/admin/StatusBadge';
import Tabs from '../../components/admin/Tabs';
import DetailDrawer from '../../components/admin/DetailDrawer';
import ConfirmDialog from '../../components/admin/ConfirmDialog';
import EmptyState from '../../components/admin/EmptyState';
import LoadingState from '../../components/admin/LoadingState';
import AuctionPlayerPanel from '../../components/admin/AuctionPlayerPanel';
import AuctionControlPanel from '../../components/admin/AuctionControlPanel';
import TeamPurseTable from '../../components/admin/TeamPurseTable';
import RtmAuctionPanel from '../../components/RtmAuctionPanel';
import { applyAuctionStatePatch, applyIncrementalBidUpdate, mergeRtmState } from '../../utils/auctionSync';
import { recordServerTimeHint } from '../../utils/clockSync';
import { toCr } from '../../utils/formatCurrency';

const AuctionManagementPage = () => {
    const { selectedSeason, selectedSeasonId } = useAdminContext();
    const { socket, isConnected, syncClock } = useSocket();

    const [auctionState, setAuctionState] = useState(null);
    const [players, setPlayers] = useState([]);
    const [seasonDetail, setSeasonDetail] = useState(null);
    const [rtmState, setRtmState] = useState(null);

    const [loading, setLoading] = useState(false);
    const [submittingAction, setSubmittingAction] = useState(null);
    const [error, setError] = useState('');
    const [successMsg, setSuccessMsg] = useState('');
    const [activeSecondaryTab, setActiveSecondaryTab] = useState('BIDS');

    const [activityLog, setActivityLog] = useState([]);
    const [confirmUnsold, setConfirmUnsold] = useState(false);
    const [forceSellConfirm, setForceSellConfirm] = useState(null);
    const [showUnsoldDrawer, setShowUnsoldDrawer] = useState(false);
    const [unsoldSearch, setUnsoldSearch] = useState('');
    const [upcomingSearch, setUpcomingSearch] = useState('');
    const [upcomingSetFilter, setUpcomingSetFilter] = useState('ALL');
    const [startSetConfigTarget, setStartSetConfigTarget] = useState(null);
    const [timingDraft, setTimingDraft] = useState({
        bidDurationSeconds: '15',
        transitionDurationSeconds: '3',
        rtmDurationSeconds: '30'
    });
    const [timingError, setTimingError] = useState('');
    const completedRtmTxIdsRef = useRef(new Set());
    const currentPlayerRef = useRef(null);

    useEffect(() => {
        currentPlayerRef.current = auctionState?.currentPlayer || null;
    }, [auctionState?.currentPlayer]);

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
            if (statusRes?.serverTime) recordServerTimeHint(statusRes.serverTime);
            setAuctionState(statusRes);
            setPlayers(Array.isArray(playersRes) ? playersRes : []);
            const sDoc = detailRes?.season || detailRes?.tournament || null;
            setSeasonDetail(sDoc);
            const nextRtm = statusRes?.rtmState;
            setRtmState(nextRtm?.active && !completedRtmTxIdsRef.current.has(nextRtm?.txId) ? nextRtm : null);

            if (Number(sDoc?.seasonNumber ?? sDoc?.season ?? 1) >= 2) {
                getRtmState(selectedSeasonId)
                    .then((r) => {
                        const fetched = r?.rtmState;
                        setRtmState(fetched?.active && !completedRtmTxIdsRef.current.has(fetched?.txId) ? fetched : null);
                    })
                    .catch(() => {});
            }
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Failed to load season auction state.');
        } finally {
            setLoading(false);
        }
    }, [selectedSeasonId]);

    useEffect(() => {
        const t = setTimeout(() => {
            setActivityLog([]);
            setSuccessMsg('');
        }, 0);
        loadAuctionWorkspace();
        return () => clearTimeout(t);
    }, [loadAuctionWorkspace]);

    useEffect(() => {
        if (!socket || !selectedSeasonId) return;

        const joinRoomAndSync = () => {
            socket.emit('season:join_admin_room', selectedSeasonId);
            socket.emit('auction:request_sync', selectedSeasonId);
            syncClock?.(2);
        };

        const handleVisibilityChange = () => {
            if (document.visibilityState === 'visible') {
                syncClock?.(2);
                socket.emit('auction:request_sync', selectedSeasonId);
            }
        };

        const handleOnline = () => {
            syncClock?.(2);
            socket.emit('auction:request_sync', selectedSeasonId);
        };

        const handleStatePayload = (data) => {
            if (data?.seasonId && String(data.seasonId) !== String(selectedSeasonId)) return;
            if (data?.serverTime) recordServerTimeHint(data.serverTime);
            let nextFallbackPlayer = null;
            setAuctionState((prev) => {
                const merged = applyAuctionStatePatch(prev, data);
                nextFallbackPlayer = merged?.currentPlayer || prev?.currentPlayer || null;
                return merged;
            });
            if ('rtmState' in (data || {})) {
                const incomingRtm = data?.rtmState;
                setRtmState((prevRtm) =>
                    mergeRtmState(
                        prevRtm,
                        incomingRtm,
                        data?.currentPlayer?.name ? data.currentPlayer : nextFallbackPlayer,
                        completedRtmTxIdsRef.current
                    )
                );
            }
        };

        const handleBidUpdatePayload = (data) => {
            if (data?.seasonId && String(data.seasonId) !== String(selectedSeasonId)) return;
            if (data?.serverTime) recordServerTimeHint(data.serverTime);
            let syncNeeded = false;
            setAuctionState((prev) => {
                const res = applyIncrementalBidUpdate(prev, data);
                syncNeeded = res.needsFullSync;
                return res.nextState;
            });
            if (syncNeeded) {
                socket.emit('auction:request_sync', selectedSeasonId);
            }
        };

        const handleAuctionStart = (data) => {
            if (data?.seasonId && String(data.seasonId) !== String(selectedSeasonId)) return;
            if (data?.serverTime) recordServerTimeHint(data.serverTime);
            appendEventLog('NOMINATED', `${data?.currentPlayer?.name || 'Player'} at ₹${toCr(data?.currentBid || 0)} Cr`);
        };

        const handleBidPlaced = (data) => {
            if (data?.seasonId && String(data.seasonId) !== String(selectedSeasonId)) return;
            if (data?.serverTime) recordServerTimeHint(data.serverTime);
            appendEventLog('BID', `Bid placed: ₹${toCr(data?.amount || 0)} Cr`);
        };

        const handlePlayerSold = (data) => {
            if (data?.seasonId && String(data.seasonId) !== String(selectedSeasonId)) return;
            if (data?.serverTime) recordServerTimeHint(data.serverTime);
            setRtmState(null);
            setAuctionState((prev) =>
                prev
                    ? {
                          ...prev,
                          status: data?.isSold ? 'SOLD' : 'UNSOLD',
                          timerEndsAt: null,
                          rtmState: { active: false, phase: 'NONE' }
                      }
                    : prev
            );
            if (data?.isSold && data?.soldTo) {
                appendEventLog('SOLD', `${data.player?.name || 'Player'} sold to ${data.soldTo.name || data.soldTo.id} for ₹${toCr(data.price)} Cr`);
            } else {
                appendEventLog('UNSOLD', `${data?.player?.name || 'Player'} went UNSOLD`);
            }
            getPlayers({}, selectedSeasonId).then((res) => Array.isArray(res) && setPlayers(res)).catch(() => {});
        };

        const handleRtmOpportunity = (data) => {
            if (data?.seasonId && String(data.seasonId) !== String(selectedSeasonId)) return;
            if (data?.serverTime) recordServerTimeHint(data.serverTime);
            const incoming = data?.rtmState;
            if (!incoming?.active || completedRtmTxIdsRef.current.has(incoming?.txId)) return;
            setRtmState((prevRtm) =>
                mergeRtmState(
                    prevRtm,
                    { ...incoming, player: data?.player || incoming?.player },
                    data?.player || currentPlayerRef.current || null,
                    completedRtmTxIdsRef.current
                )
            );
            appendEventLog('RTM', `RTM opportunity opened for ${data?.player?.name || incoming?.player?.name || 'Player'}`);
        };

        const handleRtmTransition = (data) => {
            if (data?.seasonId && String(data.seasonId) !== String(selectedSeasonId)) return;
            if (data?.serverTime) recordServerTimeHint(data.serverTime);
            const incoming = data?.rtmState;
            if (!incoming?.active || completedRtmTxIdsRef.current.has(incoming?.txId)) return;
            setRtmState((prev) =>
                mergeRtmState(
                    prev,
                    { ...incoming, player: data?.player || incoming?.player },
                    data?.player || prev?.player || currentPlayerRef.current || null,
                    completedRtmTxIdsRef.current
                )
            );
        };

        const handleRtmCompleted = (data) => {
            if (data?.seasonId && String(data.seasonId) !== String(selectedSeasonId)) return;
            if (data?.serverTime) recordServerTimeHint(data.serverTime);
            const txId = data?.txId || data?.auctionState?.rtmState?.txId;
            if (txId) completedRtmTxIdsRef.current.add(txId);
            setRtmState(null);
            setAuctionState((prev) =>
                prev
                    ? {
                          ...prev,
                          timerEndsAt: null,
                          rtmState: { active: false, phase: 'NONE', txId }
                      }
                    : prev
            );
            const outcomeMsg =
                data?.outcome === 'RTM_TIMEOUT' || data?.timedOut
                    ? `RTM stage timed out — ${data?.player?.name || 'Player'} sold to ${data?.winningTeam?.id || 'winner'} at ₹${toCr(data?.finalPrice || 0)} Cr`
                    : `RTM completed for ${data?.player?.name || 'Player'} (${data?.winningTeam?.id || 'winner'} · ₹${toCr(data?.finalPrice || 0)} Cr)`;
            appendEventLog('RTM_DONE', outcomeMsg);
            setSuccessMsg(outcomeMsg);
            getPlayers({}, selectedSeasonId).then((res) => Array.isArray(res) && setPlayers(res)).catch(() => {});
            socket.emit('auction:request_sync', selectedSeasonId);
        };

        const handleRtmTimeout = (data) => {
            if (data?.seasonId && String(data.seasonId) !== String(selectedSeasonId)) return;
            if (data?.serverTime) recordServerTimeHint(data.serverTime);
            if (data?.txId) completedRtmTxIdsRef.current.add(data.txId);
            setRtmState(null);
            setAuctionState((prev) =>
                prev ? { ...prev, timerEndsAt: null, rtmState: { active: false, phase: 'NONE', txId: data?.txId } } : prev
            );
            appendEventLog('RTM_TIMEOUT', `RTM deadline expired for ${data?.player?.name || 'Player'}`);
        };

        const handleSetCompleted = (data) => {
            if (data?.seasonId && String(data.seasonId) !== String(selectedSeasonId)) return;
            const s = data?.setState;
            appendEventLog('SET_DONE', `Set ${s?.currentSetNumber} completed — Sold ${s?.soldCount || 0}, Unsold ${s?.unsoldCount || 0}`);
        };

        const handleSeasonReset = (data) => {
            if (data?.seasonId && String(data.seasonId) !== String(selectedSeasonId)) return;
            completedRtmTxIdsRef.current.clear();
            setRtmState(null);
            setActivityLog([]);
            setSuccessMsg(`Season reset completed (Generation #${data?.resetGeneration ?? ''}). Reloaded fresh state.`);
            loadAuctionWorkspace();
        };

        joinRoomAndSync();
        socket.on('connect', joinRoomAndSync);
        document.addEventListener('visibilitychange', handleVisibilityChange);
        window.addEventListener('online', handleOnline);
        socket.on('auction:sync', handleStatePayload);
        socket.on('auction:state', handleStatePayload);
        socket.on('auction:bid_update', handleBidUpdatePayload);
        socket.on('auctionStart', handleAuctionStart);
        socket.on('bidPlaced', handleBidPlaced);
        socket.on('playerSold', handlePlayerSold);
        socket.on('rtm:opportunity', handleRtmOpportunity);
        socket.on('rtm:former_decision_1', handleRtmTransition);
        socket.on('rtm:counter_opportunity', handleRtmTransition);
        socket.on('rtm:counter_submitted', handleRtmTransition);
        socket.on('rtm:former_final_decision', handleRtmTransition);
        socket.on('rtm:completed', handleRtmCompleted);
        socket.on('rtm:timeout', handleRtmTimeout);
        socket.on('auction:set_completed', handleSetCompleted);
        socket.on('season:reset', handleSeasonReset);

        return () => {
            socket.off('connect', joinRoomAndSync);
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            window.removeEventListener('online', handleOnline);
            socket.off('auction:sync', handleStatePayload);
            socket.off('auction:state', handleStatePayload);
            socket.off('auction:bid_update', handleBidUpdatePayload);
            socket.off('auctionStart', handleAuctionStart);
            socket.off('bidPlaced', handleBidPlaced);
            socket.off('playerSold', handlePlayerSold);
            socket.off('rtm:opportunity', handleRtmOpportunity);
            socket.off('rtm:former_decision_1', handleRtmTransition);
            socket.off('rtm:counter_opportunity', handleRtmTransition);
            socket.off('rtm:counter_submitted', handleRtmTransition);
            socket.off('rtm:former_final_decision', handleRtmTransition);
            socket.off('rtm:completed', handleRtmCompleted);
            socket.off('rtm:timeout', handleRtmTimeout);
            socket.off('auction:set_completed', handleSetCompleted);
            socket.off('season:reset', handleSeasonReset);
        };
    }, [socket, selectedSeasonId, appendEventLog, syncClock, loadAuctionWorkspace]);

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

    const recentSales = useMemo(
        () => players.filter((p) => p.status === 'SOLD').slice(0, 20),
        [players]
    );

    const upcomingPlayers = useMemo(() => {
        const list = players
            .filter((p) => p.status === 'AVAILABLE')
            .sort((a, b) => {
                const sa = Number(a.setNumber ?? a.auctionSet ?? 999);
                const sb = Number(b.setNumber ?? b.auctionSet ?? 999);
                if (sa !== sb) return sa - sb;
                return Number(b.basePrice || 0) - Number(a.basePrice || 0);
            });
        const q = upcomingSearch.trim().toLowerCase();
        return list.filter((p) => {
            if (upcomingSetFilter !== 'ALL' && String(p.setNumber ?? p.auctionSet ?? '') !== String(upcomingSetFilter)) {
                return false;
            }
            if (!q) return true;
            return (
                String(p.name || '').toLowerCase().includes(q) ||
                String(p.role || '').toLowerCase().includes(q) ||
                String(p.country || '').toLowerCase().includes(q)
            );
        });
    }, [players, upcomingSearch, upcomingSetFilter]);

    const openConfigureStartSet = useCallback(
        (setObj) => {
            if (!setObj || setObj.setNumber == null) return;
            const last = auctionState?.lastSetTimingConfig || {};
            const cfg = activeSeason?.auctionConfig || {};
            setTimingDraft({
                bidDurationSeconds: String(last.bidDurationSeconds ?? cfg.bidDuration ?? auctionState?.bidDuration ?? 15),
                transitionDurationSeconds: String(
                    last.transitionDurationSeconds ?? cfg.transitionTimer ?? auctionState?.transitionDurationSeconds ?? 3
                ),
                rtmDurationSeconds: String(last.rtmDurationSeconds ?? cfg.rtmDecisionDuration ?? auctionState?.rtmDurationSeconds ?? 30)
            });
            setTimingError('');
            setStartSetConfigTarget(setObj);
        },
        [auctionState, activeSeason]
    );

    const handleConfirmConfigureStartSet = async (e) => {
        e.preventDefault();
        if (!startSetConfigTarget) return;
        const bidSec = Number(timingDraft.bidDurationSeconds);
        const transSec = Number(timingDraft.transitionDurationSeconds);
        const rtmSec = Number(timingDraft.rtmDurationSeconds);
        if (!Number.isInteger(bidSec) || bidSec < 5 || bidSec > 300) {
            setTimingError('Bid duration must be a whole number between 5 and 300 seconds.');
            return;
        }
        if (!Number.isInteger(transSec) || transSec < 0 || transSec > 120) {
            setTimingError('Next player delay must be a whole number between 0 and 120 seconds.');
            return;
        }
        if (!Number.isInteger(rtmSec) || rtmSec < 5 || rtmSec > 300) {
            setTimingError('RTM decision duration must be a whole number between 5 and 300 seconds.');
            return;
        }
        const targetSet = startSetConfigTarget;
        setTimingError('');
        await runAction(
            'startSet',
            () =>
                startSetAuction(targetSet.setNumber, selectedSeasonId, {
                    bidDurationSeconds: bidSec,
                    transitionDurationSeconds: transSec,
                    rtmDurationSeconds: rtmSec
                }),
            `Started Set ${targetSet.setNumber} (${bidSec}s bid · ${transSec}s delay · ${rtmSec}s RTM).`
        );
        setStartSetConfigTarget(null);
    };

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
                title="No Season Selected"
                description="Select a tournament and season from the top header to run the live auction."
                action={
                    <Link
                        to="/admin/tournaments"
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#059669] text-white text-sm font-medium"
                    >
                        <ArrowLeft size={14} /> Open Tournaments
                    </Link>
                }
            />
        );
    }

    const teams = auctionState?.teams || [];
    const maxSquad = activeSeason?.auctionConfig?.maxSquadSize ?? 25;
    const maxOverseas = activeSeason?.auctionConfig?.maxOverseas ?? 8;
    const bidHistory = auctionState?.bidHistory || [];

    const secondaryTabs = [
        { id: 'BIDS', label: 'Current Bids', count: bidHistory.length },
        { id: 'TEAMS', label: 'Team Purses', count: teams.length },
        { id: 'UPCOMING', label: 'Upcoming Eligible', count: playerCounts.available },
        { id: 'SALES', label: 'Recent Sales', count: recentSales.length },
        { id: 'ACTIVITY', label: 'Live Events', count: activityLog.length }
    ];

    return (
        <div className="space-y-4">
            <PageHeader
                title="Live Auction Console"
                description={`Pool: ${playerCounts.available} available · ${playerCounts.sold} sold · ${playerCounts.unsold} unsold (${playerCounts.total} total)`}
                badge={
                    <StatusBadge
                        label={isConnected ? 'Live Connected' : 'Disconnected'}
                        variant={isConnected ? 'green' : 'gold'}
                        pulse={isConnected}
                    />
                }
                actions={
                    <button
                        type="button"
                        onClick={() => {
                            syncClock?.(2);
                            loadAuctionWorkspace();
                        }}
                        disabled={loading}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-xs sm:text-sm font-medium text-[#111827] disabled:opacity-50"
                    >
                        <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                        <span>Sync</span>
                    </button>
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

            {loading && !auctionState ? (
                <LoadingState label="Syncing auction console..." />
            ) : (
                <>
                    {/* Main Stage + Right Control Deck */}
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                        <div className="lg:col-span-8 space-y-4 min-w-0">
                            <AuctionPlayerPanel
                                auctionState={auctionState}
                                currentPlayer={auctionState?.currentPlayer}
                                currentBid={auctionState?.currentBid || 0}
                                highestBidder={auctionState?.highestBidder}
                            />

                            {seasonNumber >= 2 && rtmState?.active && rtmState?.phase !== 'COMPLETED' && rtmState?.phase !== 'NONE' && (
                                <RtmAuctionPanel
                                    tournamentId={selectedSeasonId}
                                    rtmState={rtmState}
                                    currentPlayer={auctionState?.currentPlayer}
                                    teams={teams}
                                    myTeamCode={null}
                                    onCompletedRefresh={loadAuctionWorkspace}
                                />
                            )}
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
                                onRequestConfigureStartSet={openConfigureStartSet}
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
                                onOpenUnsoldModal={() => setShowUnsoldDrawer(true)}
                            />
                        </div>
                    </div>

                    {/* Progressive Disclosure Tabs for Secondary Auction Info */}
                    <div className="space-y-4">
                        <Tabs tabs={secondaryTabs} activeTab={activeSecondaryTab} onChange={setActiveSecondaryTab} />

                        {activeSecondaryTab === 'BIDS' && (
                            <div className="bg-white border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
                                {bidHistory.length === 0 ? (
                                    <p className="p-6 text-center text-xs text-[#64748B]">
                                        No bids recorded for the active player yet.
                                    </p>
                                ) : (
                                    bidHistory.map((b, idx) => (
                                        <div key={idx} className="px-4 py-3 flex items-center justify-between text-sm">
                                            <span className="font-medium text-[#111827]">{b.team}</span>
                                            <span className="font-semibold text-[#059669] tabular-nums">
                                                ₹{toCr(b.amount)} Cr
                                            </span>
                                        </div>
                                    ))
                                )}
                            </div>
                        )}

                        {activeSecondaryTab === 'TEAMS' && (
                            <TeamPurseTable teams={teams} maxSquad={maxSquad} maxOverseas={maxOverseas} />
                        )}

                        {activeSecondaryTab === 'UPCOMING' && (
                            <div className="bg-white border border-[#E2E8F0] rounded-lg p-4 space-y-3">
                                <div className="flex flex-col sm:flex-row gap-2.5">
                                    <div className="relative flex-1">
                                        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#64748B]" />
                                        <input
                                            type="text"
                                            value={upcomingSearch}
                                            onChange={(e) => setUpcomingSearch(e.target.value)}
                                            placeholder="Filter eligible players by name, role, country..."
                                            className="w-full h-9 pl-9 pr-3 rounded-lg bg-white border border-[#E2E8F0] text-sm text-[#111827] placeholder-[#94A3B8] focus:outline-none focus:border-[#059669]"
                                        />
                                    </div>
                                    <select
                                        value={upcomingSetFilter}
                                        onChange={(e) => setUpcomingSetFilter(e.target.value)}
                                        className="h-9 px-3 rounded-lg bg-white border border-[#E2E8F0] text-xs text-[#111827]"
                                    >
                                        <option value="ALL">All Sets ({playerCounts.available})</option>
                                        {(auctionState?.setsSummary || []).map((s) => (
                                            <option key={s.setNumber} value={String(s.setNumber)}>
                                                Set {s.setNumber}: {s.setName} ({s.availableCount})
                                            </option>
                                        ))}
                                    </select>
                                </div>

                                {upcomingPlayers.length === 0 ? (
                                    <p className="py-8 text-center text-xs text-[#64748B]">
                                        No eligible players match your filter.
                                    </p>
                                ) : (
                                    <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-lg max-h-96 overflow-y-auto">
                                        {upcomingPlayers.slice(0, 60).map((p) => (
                                            <div key={p._id} className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
                                                <div className="min-w-0">
                                                    <p className="font-medium text-[#111827] truncate">{p.name}</p>
                                                    <p className="text-[#64748B]">
                                                        Set {p.setNumber ?? p.auctionSet ?? '—'} · {p.role} · {p.country}
                                                        {p.formerTeamCode ? ` · Prev: ${p.formerTeamCode}` : ''}
                                                    </p>
                                                </div>
                                                <span className="font-semibold text-[#059669] tabular-nums shrink-0">
                                                    ₹{toCr(p.basePrice ?? 0)} Cr
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}

                        {activeSecondaryTab === 'SALES' && (
                            <div className="bg-white border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
                                {recentSales.length === 0 ? (
                                    <p className="p-6 text-center text-xs text-[#64748B]">
                                        No players sold in this season yet.
                                    </p>
                                ) : (
                                    recentSales.map((p) => (
                                        <div key={p._id} className="px-4 py-3 flex items-center justify-between text-sm">
                                            <div>
                                                <span className="font-medium text-[#111827]">{p.name}</span>
                                                <span className="text-xs text-[#64748B] ml-2">{p.role}</span>
                                            </div>
                                            <div className="flex items-center gap-3">
                                                <StatusBadge label={p.soldToTeam || 'SOLD'} variant="blue" />
                                                <span className="font-semibold text-[#059669] tabular-nums">
                                                    ₹{toCr(p.soldPrice ?? 0)} Cr
                                                </span>
                                            </div>
                                        </div>
                                    ))
                                )}
                            </div>
                        )}

                        {activeSecondaryTab === 'ACTIVITY' && (
                            <div className="bg-white border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
                                {activityLog.length === 0 ? (
                                    <p className="p-6 text-center text-xs text-[#64748B]">
                                        Listening for Socket.IO auction events in this season...
                                    </p>
                                ) : (
                                    activityLog.map((ev) => (
                                        <div key={ev.id} className="px-4 py-3 flex items-center justify-between gap-4 text-xs">
                                            <div>
                                                <span className="font-semibold text-[#059669] mr-2">{ev.type}</span>
                                                <span className="text-[#111827]">{ev.message}</span>
                                            </div>
                                            <span className="text-[#64748B] tabular-nums shrink-0">{ev.time}</span>
                                        </div>
                                    ))
                                )}
                            </div>
                        )}
                    </div>
                </>
            )}

            <ConfirmDialog
                open={confirmUnsold}
                title="Mark Current Player Unsold?"
                description={`Marks "${auctionState?.currentPlayer?.name || 'Current Player'}" as UNSOLD and closes the active round.`}
                confirmLabel="Mark UNSOLD"
                variant="danger"
                loading={submittingAction === 'unsold'}
                onConfirm={async () => {
                    await runAction('unsold', () => endTurn(null, 0, selectedSeasonId), 'Player marked UNSOLD.');
                    setConfirmUnsold(false);
                }}
                onCancel={() => setConfirmUnsold(false)}
            />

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

            <DetailDrawer
                open={showUnsoldDrawer}
                title={`Unsold Players Queue (${playerCounts.unsold})`}
                subtitle="Requeue unsold players back into the AVAILABLE pool for this season."
                onClose={() => setShowUnsoldDrawer(false)}
            >
                <div className="space-y-4">
                    <div className="relative">
                        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#64748B]" />
                        <input
                            type="text"
                            value={unsoldSearch}
                            onChange={(e) => setUnsoldSearch(e.target.value)}
                            placeholder="Search unsold players..."
                            className="w-full h-9 pl-9 pr-3 rounded-lg bg-white border border-[#E2E8F0] text-sm text-[#111827] placeholder-[#94A3B8] focus:outline-none focus:border-[#059669]"
                        />
                    </div>

                    {unsoldList.length === 0 ? (
                        <p className="text-center text-xs text-[#64748B] py-8">
                            No unsold players match your filter.
                        </p>
                    ) : (
                        <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-lg">
                            {unsoldList.map((p) => (
                                <div key={p._id} className="p-3.5 flex items-center justify-between gap-3">
                                    <div className="min-w-0">
                                        <p className="text-sm font-medium text-[#111827] truncate">{p.name}</p>
                                        <p className="text-xs text-[#64748B] tabular-nums">
                                            {p.role} · {p.country} · Base ₹{toCr(p.basePrice ?? 0)} Cr
                                        </p>
                                    </div>
                                    <button
                                        type="button"
                                        disabled={isEndedOrClosed || Boolean(submittingAction)}
                                        onClick={() => handleRequeue(p)}
                                        className="px-3 py-1.5 rounded-lg bg-white hover:bg-emerald-50 border border-[#E2E8F0] text-[#059669] text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40 shrink-0"
                                    >
                                        <RotateCcw size={12} /> Requeue
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </DetailDrawer>

            {startSetConfigTarget && (
                <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4">
                    <form
                        onSubmit={handleConfirmConfigureStartSet}
                        className="w-full max-w-md max-h-[90dvh] flex flex-col bg-white border border-[#E2E8F0] rounded-t-2xl sm:rounded-xl shadow-xl overflow-hidden pb-safe"
                    >
                        <div className="px-4 sm:px-5 py-3.5 border-b border-[#E2E8F0] flex items-center justify-between shrink-0">
                            <div className="flex items-center gap-2">
                                <SlidersHorizontal size={16} className="text-[#059669]" />
                                <h3 className="text-sm font-semibold text-[#111827]">
                                    Configure &amp; Start Set {startSetConfigTarget.setNumber}
                                </h3>
                            </div>
                            <button
                                type="button"
                                onClick={() => setStartSetConfigTarget(null)}
                                className="p-1 rounded-md text-[#64748B] hover:text-[#111827] hover:bg-slate-100"
                            >
                                <X size={16} />
                            </button>
                        </div>

                        <div className="p-4 sm:p-5 space-y-3.5 overflow-y-auto flex-1">
                            {startSetConfigTarget.setName && (
                                <p className="text-xs text-[#64748B]">
                                    Starting <span className="font-semibold text-[#111827]">{startSetConfigTarget.setName}</span>
                                    {startSetConfigTarget.availableCount != null
                                        ? ` (${startSetConfigTarget.availableCount} eligible players)`
                                        : ''}
                                    . Timers lock for this set until completed.
                                </p>
                            )}

                            <div>
                                <label className="block text-xs font-medium text-[#111827] mb-1">
                                    Bid Countdown Duration (seconds)
                                </label>
                                <input
                                    type="number"
                                    min={5}
                                    max={300}
                                    step={1}
                                    required
                                    value={timingDraft.bidDurationSeconds}
                                    onChange={(e) => setTimingDraft((prev) => ({ ...prev, bidDurationSeconds: e.target.value }))}
                                    className="w-full h-9 px-3 rounded-lg border border-[#E2E8F0] text-sm text-[#111827] tabular-nums focus:outline-none focus:border-[#059669]"
                                />
                                <p className="text-[11px] text-[#64748B] mt-1">Allowed range: 5–300s per player bid turn.</p>
                            </div>

                            <div>
                                <label className="block text-xs font-medium text-[#111827] mb-1">
                                    Next Player Transition Delay (seconds)
                                </label>
                                <input
                                    type="number"
                                    min={0}
                                    max={120}
                                    step={1}
                                    required
                                    value={timingDraft.transitionDurationSeconds}
                                    onChange={(e) => setTimingDraft((prev) => ({ ...prev, transitionDurationSeconds: e.target.value }))}
                                    className="w-full h-9 px-3 rounded-lg border border-[#E2E8F0] text-sm text-[#111827] tabular-nums focus:outline-none focus:border-[#059669]"
                                />
                                <p className="text-[11px] text-[#64748B] mt-1">Allowed range: 0–120s (0s skips the post-player pause).</p>
                            </div>

                            <div>
                                <label className="block text-xs font-medium text-[#111827] mb-1">
                                    RTM Decision Countdown (seconds)
                                </label>
                                <input
                                    type="number"
                                    min={5}
                                    max={300}
                                    step={1}
                                    required
                                    value={timingDraft.rtmDurationSeconds}
                                    onChange={(e) => setTimingDraft((prev) => ({ ...prev, rtmDurationSeconds: e.target.value }))}
                                    className="w-full h-9 px-3 rounded-lg border border-[#E2E8F0] text-sm text-[#111827] tabular-nums focus:outline-none focus:border-[#059669]"
                                />
                                <p className="text-[11px] text-[#64748B] mt-1">Allowed range: 5–300s per active RTM decision stage.</p>
                            </div>

                            {timingError && (
                                <p className="text-xs font-medium text-[#DC2626] bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                                    {timingError}
                                </p>
                            )}
                        </div>

                        <div className="px-5 py-3.5 bg-[#F8FAFC] border-t border-[#E2E8F0] flex items-center justify-end gap-2">
                            <button
                                type="button"
                                onClick={() => setStartSetConfigTarget(null)}
                                className="px-3.5 py-2 rounded-lg border border-[#E2E8F0] bg-white text-xs font-medium text-[#475569] hover:text-[#111827]"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                disabled={submittingAction === 'startSet'}
                                className="px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-50 text-white text-xs font-semibold"
                            >
                                {submittingAction === 'startSet'
                                    ? 'Starting Set...'
                                    : `Start Set ${startSetConfigTarget.setNumber}`}
                            </button>
                        </div>
                    </form>
                </div>
            )}
        </div>
    );
};

export default AuctionManagementPage;
