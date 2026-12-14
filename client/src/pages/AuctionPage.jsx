import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
    Gavel,
    Clock,
    Trophy,
    User,
    AlertCircle,
    Plane,
    RefreshCw,
    Users,
    WifiOff,
    ShieldAlert
} from 'lucide-react';
import { useSocket } from '../context/SocketContext';
import { useAuth } from '../context/AuthContext';
import { TEAM_COLORS } from '../constants/teamColors';
import { cn } from '../lib/utils';
import { placeBid, getPlayers, getRtmState } from '../services/api';
import { PLAYER_SETS } from '../constants/playerSets';
import RtmAuctionPanel from '../components/RtmAuctionPanel';
import PreviousFantasyTeamCard from '../components/PreviousFantasyTeamCard';
import TeamLogo from '../components/TeamLogo';
import { decodeJwtPayload } from '../utils/jwt';
import { extractApiError } from '../utils/errorHandling';
import { applyAuctionStatePatch, applyIncrementalBidUpdate } from '../utils/auctionSync';

function computeAuctionSeconds({ timerEndsAt, status, remainingTime, bidDuration, timer }) {
    if (!timerEndsAt || status !== 'ACTIVE') {
        if (status === 'PAUSED' && remainingTime != null) {
            return Math.max(0, Math.ceil(Number(remainingTime) / 1000));
        }
        if (status === 'SOLD' || status === 'UNSOLD') return 0;
        if (status === 'WAITING') return Number(bidDuration || 30);
        if (timer != null) return Math.max(0, Number(timer));
        return 30;
    }
    return Math.max(0, Math.ceil((new Date(timerEndsAt) - Date.now()) / 1000));
}

// Isolated countdown components avoid re-rendering bidHistory & recentSales on every timer tick
const AuctionTimerCard = React.memo(({ timerEndsAt, status, remainingTime, bidDuration, timer, isSold, compact = false }) => {
    const [displayTimer, setDisplayTimer] = useState(() =>
        computeAuctionSeconds({ timerEndsAt, status, remainingTime, bidDuration, timer })
    );

    useEffect(() => {
        if (!timerEndsAt || status !== 'ACTIVE') {
            const val = computeAuctionSeconds({ timerEndsAt, status, remainingTime, bidDuration, timer });
            const tid = setTimeout(() => setDisplayTimer(val), 0);
            return () => clearTimeout(tid);
        }
        const updateRemaining = () => {
            const diff = Math.max(0, Math.ceil((new Date(timerEndsAt) - Date.now()) / 1000));
            setDisplayTimer(diff);
            return diff;
        };
        const initId = setTimeout(updateRemaining, 0);
        const interval = setInterval(() => {
            if (updateRemaining() <= 0) clearInterval(interval);
        }, 200);
        return () => {
            clearTimeout(initId);
            clearInterval(interval);
        };
    }, [timerEndsAt, status, remainingTime, bidDuration, timer]);

    const val = isSold ? 0 : displayTimer;
    const isUrgent = val <= 5 && !isSold && status === 'ACTIVE';
    const isLow = val <= 10 && !isSold && status === 'ACTIVE';

    if (compact) {
        return (
            <div
                className={cn(
                    'flex items-center gap-1.5 px-3 py-1.5 rounded-xl border tabular-nums font-bold text-sm shrink-0',
                    isUrgent
                        ? 'bg-red-600 border-red-600 text-white animate-pulse'
                        : isLow
                        ? 'bg-red-50 border-red-200 text-red-600'
                        : 'bg-slate-900 border-slate-900 text-white'
                )}
            >
                <Clock size={14} />
                <span>{val}s</span>
            </div>
        );
    }

    return (
        <div
            className={cn(
                'rounded-2xl p-6 flex flex-col items-center justify-center border transition-colors duration-300',
                isLow
                    ? 'bg-red-50 border-red-200 text-red-600'
                    : 'bg-slate-900 border-slate-800 text-white'
            )}
        >
            <h3
                className={cn(
                    'text-xs font-bold uppercase tracking-widest mb-2',
                    isLow ? 'text-red-500' : 'text-slate-400'
                )}
            >
                Time Remaining
            </h3>
            <div className="relative inline-flex items-baseline">
                <span className="text-6xl sm:text-7xl font-black tabular-nums leading-none tracking-tight">
                    {val}
                </span>
                <span className="text-xl font-bold ml-1 opacity-60">s</span>
            </div>
            {isUrgent && (
                <div className="mt-3 px-3 py-1 bg-red-600 text-white text-[11px] font-bold rounded-full uppercase tracking-wider">
                    Closing Soon
                </div>
            )}
        </div>
    );
});

function computeTransitionSeconds({ status, transitionEndsAt, remainingTransitionTime }) {
    if (status === 'PAUSED_TRANSITION' && remainingTransitionTime != null) {
        return Math.max(0, Math.ceil(Number(remainingTransitionTime) / 1000));
    }
    if (status === 'TRANSITION' && transitionEndsAt) {
        return Math.max(0, Math.ceil((new Date(transitionEndsAt) - Date.now()) / 1000));
    }
    return 0;
}

const SetTransitionBadge = React.memo(({ status, transitionEndsAt, remainingTransitionTime }) => {
    const [seconds, setSeconds] = useState(() =>
        computeTransitionSeconds({ status, transitionEndsAt, remainingTransitionTime })
    );

    useEffect(() => {
        if (status !== 'TRANSITION' || !transitionEndsAt) {
            const val = computeTransitionSeconds({ status, transitionEndsAt, remainingTransitionTime });
            const tid = setTimeout(() => setSeconds(val), 0);
            return () => clearTimeout(tid);
        }
        const updateTransition = () => {
            const diff = Math.max(0, Math.ceil((new Date(transitionEndsAt) - Date.now()) / 1000));
            setSeconds(diff);
            return diff;
        };
        const initId = setTimeout(updateTransition, 0);
        const interval = setInterval(() => {
            if (updateTransition() <= 0) clearInterval(interval);
        }, 200);
        return () => {
            clearTimeout(initId);
            clearInterval(interval);
        };
    }, [status, transitionEndsAt, remainingTransitionTime]);

    return (
        <span className="px-3 py-1 rounded-full bg-emerald-600 text-white text-xs font-bold tabular-nums shrink-0">
            {status === 'PAUSED_TRANSITION'
                ? `Next Paused (${seconds}s)`
                : `Next Player in ${seconds}s`}
        </span>
    );
});

function decodeSeasonId() {
    const token = localStorage.getItem('token');
    const payload = decodeJwtPayload(token);
    return payload?.seasonId || payload?.tournamentId || null;
}

const AuctionPage = () => {
    const { socket, isConnected } = useSocket();
    const { user } = useAuth();
    const [auctionState, setAuctionState] = useState({
        currentPlayer: null,
        currentBid: 0,
        highestBidder: null,
        timer: 30,
        bidDuration: 30,
        isSold: false,
        bidHistory: [],
        teams: []
    });
    const [myTeam, setMyTeam] = useState(user);
    const [toasts, setToasts] = useState([]);
    const [recentSales, setRecentSales] = useState([]);
    const [activeFeedTab, setActiveFeedTab] = useState('BIDS');

    // Sold Popup State
    const [showSoldPopup, setShowSoldPopup] = useState(false);
    const [soldPopupData, setSoldPopupData] = useState(null);
    const [rtmState, setRtmState] = useState(null);
    const [bidFeedback, setBidFeedback] = useState(null);
    const [isBidding, setIsBidding] = useState(false);
    const [timerEndsAt, setTimerEndsAt] = useState(null);

    const bidSubmitLockRef = useRef(false);
    const tournamentId = decodeSeasonId();
    const pendingTimeoutsRef = useRef(new Set());
    const completedRtmTxIdsRef = useRef(new Set());
    const audioContextRef = useRef(null);

    const scheduleTimeout = useCallback((fn, delay) => {
        const id = setTimeout(() => {
            pendingTimeoutsRef.current.delete(id);
            fn();
        }, delay);
        pendingTimeoutsRef.current.add(id);
        return id;
    }, []);

    useEffect(() => {
        const timeouts = pendingTimeoutsRef.current;
        return () => {
            for (const tid of timeouts) {
                clearTimeout(tid);
            }
            timeouts.clear();
        };
    }, []);

    const refreshRtmState = useCallback(async () => {
        if (!tournamentId) return;
        try {
            const res = await getRtmState(tournamentId);
            const nextRtm = res?.rtmState;
            if (nextRtm?.active && !completedRtmTxIdsRef.current.has(nextRtm?.txId)) {
                setRtmState(nextRtm);
            } else {
                setRtmState(null);
            }
        } catch {
            // Season 1 tournaments return 400 ("only available on Season 2+"); ignore cleanly
        }
    }, [tournamentId]);

    useEffect(() => {
        let cancelled = false;
        const fetchRecent = async () => {
            try {
                const soldPlayers = await getPlayers({ status: 'SOLD' }, tournamentId);
                if (!cancelled && Array.isArray(soldPlayers)) {
                    setRecentSales([...soldPlayers].reverse());
                }
            } catch (err) {
                if (!cancelled) console.error('Failed to fetch recent sales', err);
            }
        };
        fetchRecent();
        refreshRtmState();
        return () => {
            cancelled = true;
        };
    }, [tournamentId, refreshRtmState]);

    useEffect(() => {
        if (user) {
            setMyTeam((prev) => prev || user);
        }
    }, [user]);

    const playBeep = useCallback(() => {
        try {
            if (!audioContextRef.current) {
                const AudioCtx = window.AudioContext || window.webkitAudioContext;
                if (!AudioCtx) return;
                audioContextRef.current = new AudioCtx();
            }
            const ctx = audioContextRef.current;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.frequency.value = 800;
            gain.gain.value = 0.08;
            osc.start();
            scheduleTimeout(() => {
                try {
                    osc.stop();
                } catch {
                    // ignore
                }
            }, 90);
        } catch {
            // ignore WebAudio restrictions
        }
    }, [scheduleTimeout]);

    const addToast = useCallback(
        (msg, type = 'info') => {
            const id = `${Date.now()}-${Math.random()}`;
            setToasts((prev) => [...prev.slice(-3), { id, msg, type }]);
            scheduleTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4000);
        },
        [scheduleTimeout]
    );

    const formatPrice = useCallback((price) => {
        if (!price && price !== 0) return '-';
        if (Number(price) === -1) return 'Traded';
        if (price < 1) {
            return `₹${Math.round(price * 100)} L`;
        }
        const formattedCr = Number(price).toLocaleString('en-IN', { maximumFractionDigits: 2 });
        return `₹${formattedCr} Cr`;
    }, []);

    // Live Socket Listening with strict season/round/RTM-tx guards
    useEffect(() => {
        if (!socket) return;

        if (socket.connected) {
            socket.emit('auction:request_sync');
        }

        const handleConnect = () => {
            socket.emit('auction:request_sync');
            refreshRtmState();
        };
        socket.on('connect', handleConnect);

        const isMatchingSeason = (payload) =>
            !payload?.seasonId || !tournamentId || String(payload.seasonId) === String(tournamentId);

        const handleStateUpdate = (newState) => {
            if (!isMatchingSeason(newState)) return;
            setAuctionState((prev) => applyAuctionStatePatch(prev, newState));
            if ('rtmState' in (newState || {})) {
                const incomingRtm = newState?.rtmState;
                if (incomingRtm?.active && !completedRtmTxIdsRef.current.has(incomingRtm?.txId)) {
                    setRtmState(incomingRtm);
                } else {
                    setRtmState(null);
                }
            }
            setTimerEndsAt(newState.timerEndsAt || null);

            if (user && newState.teams) {
                const updatedMe = newState.teams.find((t) => t.id === user.id || t.id === user.code);
                if (updatedMe) setMyTeam(updatedMe);
            }
        };

        const handleBidUpdate = (bidUpdate) => {
            if (!isMatchingSeason(bidUpdate)) return;
            let syncNeeded = false;
            setAuctionState((prev) => {
                const res = applyIncrementalBidUpdate(prev, bidUpdate);
                syncNeeded = res.needsFullSync;
                return res.nextState;
            });
            if (bidUpdate?.timerEndsAt) {
                setTimerEndsAt(bidUpdate.timerEndsAt);
            }
            if (syncNeeded) {
                socket.emit('auction:request_sync');
            }
        };

        const handleAuctionStart = (data) => {
            if (!isMatchingSeason(data)) return;
            addToast(`On the block: ${data.currentPlayer?.name}`, 'info');
        };

        const handleBidPlaced = (data) => {
            if (!isMatchingSeason(data)) return;
            playBeep();
        };

        const handlePlayerSold = (data) => {
            if (!isMatchingSeason(data)) return;
            const { player, soldTo, price } = data;
            if (soldTo) {
                addToast(`SOLD! ${player.name} to ${soldTo.name} (${formatPrice(price)})`, 'success');
                setSoldPopupData({ player, soldTo, price });
                setShowSoldPopup(true);
                scheduleTimeout(() => setShowSoldPopup(false), 2800);

                setRecentSales((prev) => {
                    const filtered = prev.filter((item) => String(item._id) !== String(player._id));
                    return [
                        {
                            ...player,
                            soldPrice: price,
                            soldToTeam: soldTo.id
                        },
                        ...filtered
                    ];
                });
            } else {
                addToast(`${player.name} remains UNSOLD`, 'error');
            }
        };

        const handleError = (msg) => addToast(msg, 'error');

        const handleRtmOpportunity = (data) => {
            if (!isMatchingSeason(data)) return;
            const incoming = data?.rtmState;
            if (!incoming?.active || completedRtmTxIdsRef.current.has(incoming?.txId)) return;
            setRtmState({ ...incoming, player: data.player || incoming?.player });
            addToast(`RTM Opportunity opened for ${data.player?.name || 'player'}!`, 'info');
        };

        const handleRtmTransition = (data) => {
            if (!isMatchingSeason(data)) return;
            const incoming = data?.rtmState;
            if (!incoming) {
                refreshRtmState();
                return;
            }
            if (!incoming.active || completedRtmTxIdsRef.current.has(incoming.txId)) return;
            setRtmState((prev) => {
                if (prev?.txId && incoming?.txId && prev.txId === incoming.txId) {
                    if (Number(incoming.roundVersion || 0) < Number(prev.roundVersion || 0)) return prev;
                }
                return { ...prev, ...incoming, player: data.player || incoming?.player || prev?.player };
            });
        };

        const handleRtmCompleted = (data) => {
            if (!isMatchingSeason(data)) return;
            const txId = data?.txId || data?.auctionState?.rtmState?.txId;
            if (txId) completedRtmTxIdsRef.current.add(txId);
            setRtmState(null);
            setAuctionState((prev) =>
                prev ? { ...prev, rtmState: { active: false, phase: 'NONE', txId } } : prev
            );
            const playerName = data?.player?.name || 'Player';
            const teamName = data?.winningTeam?.name || data?.winningTeam?.id || 'Winner';
            if (data?.winningTeam) {
                addToast(
                    data?.timedOut
                        ? `RTM timed out — ${playerName} sold to ${teamName} (${formatPrice(data.finalPrice)})`
                        : `RTM finalized — ${playerName} to ${teamName} (${formatPrice(data.finalPrice)})`,
                    'success'
                );
            }
            socket.emit('auction:request_sync');
        };

        const handleRtmTimeout = (data) => {
            if (!isMatchingSeason(data)) return;
            if (data?.txId) completedRtmTxIdsRef.current.add(data.txId);
            setRtmState(null);
        };

        const handleSetCompleted = (data) => {
            if (!isMatchingSeason(data)) return;
            const s = data?.setState;
            if (s?.currentSetName) {
                addToast(`Set ${s.currentSetNumber} (${s.currentSetName}) completed!`, 'info');
            }
        };

        socket.on('auction:sync', handleStateUpdate);
        socket.on('auction:state', handleStateUpdate);
        socket.on('auction:bid_update', handleBidUpdate);
        socket.on('auctionStart', handleAuctionStart);
        socket.on('bidPlaced', handleBidPlaced);
        socket.on('playerSold', handlePlayerSold);
        socket.on('error', handleError);
        socket.on('rtm:opportunity', handleRtmOpportunity);
        socket.on('rtm:former_decision_1', handleRtmTransition);
        socket.on('rtm:counter_opportunity', handleRtmTransition);
        socket.on('rtm:counter_submitted', handleRtmTransition);
        socket.on('rtm:former_final_decision', handleRtmTransition);
        socket.on('rtm:completed', handleRtmCompleted);
        socket.on('rtm:timeout', handleRtmTimeout);
        socket.on('rtm:cards_updated', refreshRtmState);
        socket.on('auction:set_completed', handleSetCompleted);

        return () => {
            socket.off('connect', handleConnect);
            socket.off('auction:sync', handleStateUpdate);
            socket.off('auction:state', handleStateUpdate);
            socket.off('auction:bid_update', handleBidUpdate);
            socket.off('auctionStart', handleAuctionStart);
            socket.off('bidPlaced', handleBidPlaced);
            socket.off('playerSold', handlePlayerSold);
            socket.off('error', handleError);
            socket.off('rtm:opportunity', handleRtmOpportunity);
            socket.off('rtm:former_decision_1', handleRtmTransition);
            socket.off('rtm:counter_opportunity', handleRtmTransition);
            socket.off('rtm:counter_submitted', handleRtmTransition);
            socket.off('rtm:former_final_decision', handleRtmTransition);
            socket.off('rtm:completed', handleRtmCompleted);
            socket.off('rtm:timeout', handleRtmTimeout);
            socket.off('rtm:cards_updated', refreshRtmState);
            socket.off('auction:set_completed', handleSetCompleted);
        };
    }, [socket, user, tournamentId, refreshRtmState, addToast, playBeep, scheduleTimeout, formatPrice]);

    const teamsById = useMemo(() => {
        const m = new Map();
        for (const t of auctionState.teams || []) {
            if (t?.id) m.set(t.id, t);
            if (t?.code) m.set(t.code, t);
        }
        return m;
    }, [auctionState.teams]);

    const soldRecentSales = useMemo(() => recentSales.filter((p) => p.soldToTeam), [recentSales]);

    const { currentPlayer, currentBid, highestBidder, timer, bidHistory, status } = auctionState;
    const isSold = status === 'SOLD';
    const isUnsold = status === 'UNSOLD';
    const isMyBid = Boolean(myTeam?.id && highestBidder?.id === myTeam.id);

    const bidAmount = currentBid || currentPlayer?.basePrice || 0;
    let increment = 0;
    let nextBidValue = 0;

    if (!highestBidder) {
        nextBidValue = currentPlayer?.basePrice || 0;
        increment = 0;
    } else {
        if (bidAmount < 1) increment = 0.05;
        else if (bidAmount < 2) increment = 0.1;
        else if (bidAmount < 5) increment = 0.2;
        else increment = 0.25;
        nextBidValue = Math.round((bidAmount + increment) * 100) / 100;
    }

    const setState = auctionState?.setState || {};
    const isPaused =
        status === 'PAUSED' ||
        setState?.status === 'PAUSED_BIDDING' ||
        setState?.status === 'PAUSED_TRANSITION';
    const isTransition = setState?.status === 'TRANSITION' || setState?.status === 'PAUSED_TRANSITION';
    const isSetCompleted = setState?.status === 'SET_COMPLETED';

    const isSpectator = myTeam?.role === 'spectator';
    const hasActiveRtm = Boolean(rtmState?.active && rtmState?.phase && rtmState.phase !== 'COMPLETED' && rtmState.phase !== 'NONE');
    const isRtmPending = hasActiveRtm;

    const myBudget = Number(myTeam?.budget ?? 0);
    const maxSquad = auctionState?.maxSquadSize ?? 25;
    const maxOverseas = auctionState?.maxOverseas ?? 8;
    const isSquadFull = Number(myTeam?.squadSize ?? 0) >= maxSquad;
    const isPlayerOverseas = Boolean(
        currentPlayer?.isOverseas ||
            (currentPlayer?.country && currentPlayer.country !== 'India' && currentPlayer.country !== 'IND')
    );
    const isOverseasFull = isPlayerOverseas && Number(myTeam?.overseasCount ?? 0) >= maxOverseas;

    const canBid =
        !isSpectator &&
        !isRtmPending &&
        !isPaused &&
        !isTransition &&
        !auctionState?.isReadOnly &&
        !isSold &&
        !isUnsold &&
        !isMyBid &&
        !isSquadFull &&
        !isOverseasFull &&
        Boolean(currentPlayer) &&
        myBudget >= nextBidValue;

    const myColor = myTeam ? TEAM_COLORS[myTeam.id?.toLowerCase()] || '#059669' : '#059669';

    let bidBlockReason = null;
    if (isSpectator) bidBlockReason = 'Spectator View Only';
    else if (auctionState?.isReadOnly) bidBlockReason = 'Season Closed (Read Only)';
    else if (isRtmPending) bidBlockReason = 'RTM Decision In Progress';
    else if (isTransition) bidBlockReason = 'Moving to Next Player';
    else if (isPaused) bidBlockReason = 'Auction Paused by Admin';
    else if (isSold) bidBlockReason = 'Player Sold';
    else if (isUnsold) bidBlockReason = 'Player Unsold';
    else if (isMyBid) bidBlockReason = 'You Hold the Highest Bid';
    else if (isSquadFull) bidBlockReason = 'Squad Limit Reached';
    else if (isOverseasFull) bidBlockReason = 'Overseas Limit Reached';
    else if (myBudget < nextBidValue) bidBlockReason = 'Insufficient Purse';

    const handleBid = async (amount) => {
        if (!canBid || isBidding || bidSubmitLockRef.current) return;
        bidSubmitLockRef.current = true;
        setIsBidding(true);
        setBidFeedback({ type: 'pending', message: `Placing ${formatPrice(amount)} bid...` });
        try {
            const response = await placeBid(amount, {
                expectedPlayerId: currentPlayer?._id || null,
                expectedRoundVersion: auctionState?.roundVersion ?? null,
                seasonId: tournamentId || null
            });
            if (response?.bidVersion) {
                const confirmedPatch = {
                    playerId: currentPlayer?._id,
                    status: 'ACTIVE',
                    currentBid: response.bid ?? amount,
                    highestBidder: response.highestBidder,
                    bidVersion: response.bidVersion,
                    roundVersion: response.roundVersion ?? auctionState?.roundVersion ?? 0,
                    timerEndsAt: response.timerEndsAt,
                    bidEntry: response.highestBidder?.id
                        ? { team: response.highestBidder.id, amount: response.bid ?? amount, timestamp: new Date().toISOString() }
                        : null
                };
                setAuctionState((prev) => applyIncrementalBidUpdate(prev, confirmedPatch).nextState);
                if (response.timerEndsAt) setTimerEndsAt(response.timerEndsAt);
            }
            setBidFeedback({ type: 'success', message: `Bid placed: ${formatPrice(response?.bid ?? amount)}` });
            scheduleTimeout(() => {
                setBidFeedback((curr) => (curr?.type === 'success' ? null : curr));
            }, 1800);
        } catch (err) {
            const parsed = extractApiError(err, 'Bid failed.');
            const errCode = err?.response?.data?.code;
            if (parsed.isTimeout || parsed.isServerUnavailable) {
                setBidFeedback({
                    type: 'warning',
                    message: 'Connection slow — syncing live auction state.'
                });
                if (socket) socket.emit('auction:request_sync');
            } else {
                setBidFeedback({ type: 'error', message: parsed.message });
                if ((errCode === 'PLAYER_CHANGED' || errCode === 'TIMER_EXPIRED' || errCode === 'ROUND_CHANGED') && socket) {
                    socket.emit('auction:request_sync');
                }
                scheduleTimeout(() => {
                    setBidFeedback((curr) => (curr?.type === 'error' ? null : curr));
                }, 3500);
            }
        } finally {
            bidSubmitLockRef.current = false;
            setIsBidding(false);
        }
    };

    const handleRefresh = () => {
        if (socket) {
            socket.emit('auction:request_sync');
            addToast('Refreshing live auction state...', 'info');
        }
    };

    const formatBidAmount = (amount) => {
        if (!amount && amount !== 0) return { value: '-', unit: '' };
        if (amount < 1) return { value: Math.round(amount * 100), unit: 'L' };
        return { value: amount, unit: 'Cr' };
    };

    const nextBidDetails = formatBidAmount(nextBidValue);
    const battingLabel =
        currentPlayer?.battingPositionGroup != null
            ? [null, 'Opener', 'Middle Order', 'Lower Middle', 'Tail'][currentPlayer.battingPositionGroup] ||
              `Grp ${currentPlayer.battingPositionGroup}`
            : null;

    // Set Completed / Waiting Before Next Set
    if (isSetCompleted || (!currentPlayer && auctionState?.nextEligibleSet)) {
        const nextSet = auctionState?.nextEligibleSet;
        return (
            <div className="flex flex-col items-center justify-center min-h-[75vh] text-center space-y-6 px-4">
                <div className="p-6 sm:p-10 bg-white rounded-3xl shadow-sm border border-slate-200 max-w-2xl w-full space-y-6">
                    <div className="w-16 h-16 bg-emerald-50 rounded-full flex items-center justify-center mx-auto text-emerald-600">
                        <Trophy size={32} strokeWidth={1.75} />
                    </div>
                    <div>
                        <p className="text-xs font-bold uppercase tracking-widest text-emerald-600 mb-1">
                            {isSetCompleted ? 'Set Finished' : 'Auction Ready'}
                        </p>
                        <h2 className="text-2xl sm:text-3xl font-black text-slate-900">
                            {isSetCompleted
                                ? `Set ${setState.currentSetNumber}: ${setState.currentSetName} Completed`
                                : 'Waiting for Next Set'}
                        </h2>
                        <p className="text-slate-500 text-sm mt-2">
                            Waiting for the administrator to configure and start{' '}
                            {nextSet ? `Set ${nextSet.setNumber} (${nextSet.setName})` : 'the next set'}.
                        </p>
                    </div>

                    {isSetCompleted && (
                        <div className="grid grid-cols-3 gap-2.5 text-left">
                            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                                <p className="text-[10px] font-bold uppercase text-slate-400">Processed</p>
                                <p className="text-xl font-black text-slate-900 tabular-nums">{setState.processedPlayersCount || 0}</p>
                            </div>
                            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                                <p className="text-[10px] font-bold uppercase text-emerald-700">Sold</p>
                                <p className="text-xl font-black text-emerald-700 tabular-nums">{setState.soldCount || 0}</p>
                            </div>
                            <div className="p-3 rounded-xl bg-red-50 border border-red-200">
                                <p className="text-[10px] font-bold uppercase text-red-600">Unsold</p>
                                <p className="text-xl font-black text-red-600 tabular-nums">{setState.unsoldCount || 0}</p>
                            </div>
                        </div>
                    )}

                    {Array.isArray(setState.completedResults) && setState.completedResults.length > 0 && (
                        <div className="text-left max-h-52 overflow-y-auto space-y-2 border-t border-slate-100 pt-4">
                            {setState.completedResults.map((res, idx) => (
                                <div key={`${res.playerId}-${idx}`} className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50 text-xs">
                                    <span className="font-bold text-slate-800 truncate pr-2">{res.playerName}</span>
                                    <span className={res.outcome === 'SOLD' ? 'font-bold text-emerald-700 tabular-nums shrink-0' : 'font-semibold text-slate-400 shrink-0'}>
                                        {res.outcome === 'SOLD' ? `${res.winningTeamCode} · ${formatPrice(res.finalPrice)}` : 'UNSOLD'}
                                    </span>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </div>
        );
    }

    // Completed / No Active Set
    if (!currentPlayer) {
        return (
            <div className="flex flex-col items-center justify-center min-h-[75vh] text-center px-4">
                <div className="p-8 sm:p-10 bg-white rounded-3xl shadow-sm border border-slate-200 max-w-lg w-full flex flex-col items-center">
                    <div className="w-20 h-20 bg-emerald-50 rounded-full flex items-center justify-center mb-5 text-emerald-600">
                        <Trophy size={36} strokeWidth={1.6} />
                    </div>
                    <h2 className="text-2xl sm:text-3xl font-black text-slate-900 mb-2">Auction Completed</h2>
                    <p className="text-slate-500 text-sm sm:text-base mb-6">
                        All scheduled auction sets have concluded. Review your squad or select your Playing XI.
                    </p>
                    <Link
                        to="/select-playing-xi"
                        className="inline-flex items-center justify-center gap-2.5 px-6 py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl transition-colors w-full sm:w-auto"
                    >
                        <Users size={20} />
                        <span>Make Playing XI</span>
                    </Link>
                </div>
            </div>
        );
    }

    const renderFeedPanel = () => (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden flex flex-col">
            <div className="p-2 bg-slate-50 border-b border-slate-200 grid grid-cols-3 gap-1">
                {[
                    { id: 'BIDS', label: `Bids (${bidHistory.length})` },
                    { id: 'DEALS', label: `Sales (${soldRecentSales.length})` },
                    { id: 'TEAMS', label: `Teams (${auctionState.teams?.length || 0})` }
                ].map((tab) => (
                    <button
                        key={tab.id}
                        type="button"
                        onClick={() => setActiveFeedTab(tab.id)}
                        className={cn(
                            'py-2 px-2 rounded-lg text-xs font-semibold transition-colors truncate',
                            activeFeedTab === tab.id
                                ? 'bg-white text-slate-900 shadow-sm border border-slate-200'
                                : 'text-slate-500 hover:text-slate-800'
                        )}
                    >
                        {tab.label}
                    </button>
                ))}
            </div>

            <div className="max-h-[420px] lg:max-h-[540px] overflow-y-auto p-3 sm:p-4 space-y-2.5 custom-scrollbar">
                {activeFeedTab === 'BIDS' &&
                    (bidHistory.length === 0 ? (
                        <div className="py-12 text-center text-slate-400 space-y-2">
                            <Gavel size={28} className="mx-auto opacity-40" />
                            <p className="text-xs font-medium">No bids placed for this player yet.</p>
                        </div>
                    ) : (
                        bidHistory.map((bid, i) => {
                            const isTop = i === 0;
                            const tColor = TEAM_COLORS[bid.team?.toLowerCase()] || '#475569';
                            const teamMeta = teamsById.get(bid.team);
                            return (
                                <div
                                    key={`${bid.team}-${bid.amount}-${i}`}
                                    className={cn(
                                        'flex items-center gap-3 p-3 rounded-xl border transition-all',
                                        isTop ? 'bg-emerald-50/50 border-emerald-200' : 'bg-slate-50/70 border-slate-100'
                                    )}
                                >
                                    <div className="w-9 h-9 rounded-full flex items-center justify-center shrink-0 bg-white border border-slate-200 p-1 overflow-hidden">
                                        <TeamLogo
                                            code={bid.team}
                                            src={teamMeta?.logo}
                                            className="w-full h-full object-contain"
                                            fallbackClassName="w-full h-full text-white text-[9px] font-bold rounded-full"
                                            fallbackStyle={{ backgroundColor: tColor }}
                                        />
                                    </div>
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="font-bold text-xs truncate" style={{ color: tColor }}>
                                                {bid.teamName || bid.team}
                                                {teamMeta?.ownerUsername ? ` (@${teamMeta.ownerUsername})` : ''}
                                            </span>
                                            <span className="text-[10px] text-slate-400 shrink-0">{bid.time}</span>
                                        </div>
                                        <p className="text-sm font-black text-slate-900 tabular-nums">{formatPrice(bid.amount)}</p>
                                    </div>
                                </div>
                            );
                        })
                    ))}

                {activeFeedTab === 'DEALS' &&
                    (soldRecentSales.length === 0 ? (
                        <div className="py-12 text-center text-slate-400 space-y-2">
                            <Users size={28} className="mx-auto opacity-40" />
                            <p className="text-xs font-medium">No players sold yet.</p>
                        </div>
                    ) : (
                        soldRecentSales.map((player, i) => {
                            const teamColor = TEAM_COLORS[player.soldToTeam?.toLowerCase()] || '#475569';
                            const teamName = teamsById.get(player.soldToTeam)?.name || player.soldToTeam;
                            return (
                                <div key={player._id || `${player.name}-${i}`} className="flex items-center gap-3 p-3 rounded-xl bg-slate-50 border border-slate-100">
                                    <div className="w-9 h-9 rounded-full bg-white border border-slate-200 overflow-hidden shrink-0 flex items-center justify-center">
                                        {player.image ? (
                                            <img src={player.image} alt={player.name} className="w-full h-full object-cover" />
                                        ) : (
                                            <User size={18} className="text-slate-300" />
                                        )}
                                    </div>
                                    <div className="flex-1 min-w-0">
                                        <p className="font-bold text-slate-900 text-xs truncate">{player.name}</p>
                                        <p className="text-[11px] text-slate-500 truncate">
                                            Sold to <span style={{ color: teamColor, fontWeight: 700 }}>{teamName}</span>
                                        </p>
                                    </div>
                                    <span className="bg-emerald-100 text-emerald-700 text-xs font-bold px-2 py-1 rounded-md tabular-nums shrink-0">
                                        {formatPrice(player.soldPrice)}
                                    </span>
                                </div>
                            );
                        })
                    ))}

                {activeFeedTab === 'TEAMS' &&
                    (auctionState.teams || []).map((t) => {
                        const code = t.code || t.id;
                        const isMine = myTeam?.id && (t.id === myTeam.id || code === myTeam.code);
                        return (
                            <div
                                key={code}
                                className={cn(
                                    'flex items-center justify-between gap-2 p-2.5 rounded-xl border text-xs',
                                    isMine ? 'bg-emerald-50/70 border-emerald-200' : 'bg-slate-50 border-slate-100'
                                )}
                            >
                                <div className="flex items-center gap-2 min-w-0">
                                    <TeamLogo
                                        code={code}
                                        src={t.logo}
                                        className="w-6 h-6 object-contain shrink-0"
                                        fallbackClassName="w-6 h-6 rounded-full text-[9px] text-white font-bold shrink-0"
                                        fallbackStyle={{ backgroundColor: TEAM_COLORS[String(code).toLowerCase()] || '#475569' }}
                                    />
                                    <div className="min-w-0">
                                        <p className="font-bold text-slate-900 truncate">{t.name || code}</p>
                                        <p className="text-[11px] text-slate-500 tabular-nums">
                                            Squad {t.squadSize ?? 0}/{maxSquad} · OS {t.overseasCount ?? 0}/{maxOverseas}
                                            {t.remainingRtmCards != null ? ` · RTM ${t.remainingRtmCards}` : ''}
                                        </p>
                                    </div>
                                </div>
                                <span className="font-bold text-emerald-700 tabular-nums shrink-0">
                                    {formatPrice(t.budget ?? t.remainingPurse ?? 0)}
                                </span>
                            </div>
                        );
                    })}
            </div>
        </div>
    );

    return (
        <div className="max-w-7xl mx-auto px-3 sm:px-6 pb-36 lg:pb-8 space-y-4 overflow-x-hidden">
            {/* Sold Celebration Modal */}
            {showSoldPopup && soldPopupData && (
                <div
                    className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
                    onClick={() => setShowSoldPopup(false)}
                >
                    <div
                        className={cn(
                            'bg-white rounded-3xl p-6 sm:p-8 flex flex-col items-center justify-center max-w-md w-full relative overflow-hidden animate-sold-popup',
                            soldPopupData.price >= 10 ? 'border-4 border-yellow-400 shadow-2xl' : 'shadow-2xl'
                        )}
                    >
                        <div
                            className="absolute inset-0 opacity-10"
                            style={{ backgroundColor: TEAM_COLORS[soldPopupData.soldTo?.id?.toLowerCase()] || '#059669' }}
                        />
                        <div className="relative z-10 flex flex-col items-center text-center w-full">
                            {soldPopupData.player.set === 0 ? (
                                <div className="bg-gradient-to-r from-yellow-400 to-yellow-600 text-yellow-950 font-black text-[10px] px-4 py-1.5 rounded-full uppercase tracking-[0.2em] mb-3">
                                    Marquee Signing
                                </div>
                            ) : (
                                <Trophy className="w-14 h-14 mb-3 text-yellow-500" />
                            )}
                            <h2 className="text-4xl font-black text-slate-900 mb-2 uppercase tracking-wide">SOLD!</h2>
                            <div className="w-28 h-28 rounded-2xl bg-slate-100 mt-2 mb-3 overflow-hidden border-4 border-white shadow-md">
                                {soldPopupData.player.image ? (
                                    <img src={soldPopupData.player.image} alt={soldPopupData.player.name} className="w-full h-full object-cover" />
                                ) : (
                                    <User className="w-full h-full text-slate-400 p-4" />
                                )}
                            </div>
                            <h3 className="text-2xl font-black text-slate-900">{soldPopupData.player.name}</h3>
                            <p className="text-slate-500 uppercase font-bold tracking-widest text-xs mt-1 mb-5">
                                {soldPopupData.player.role}
                            </p>
                            <div
                                className="w-full bg-white rounded-2xl p-4 border-2 flex flex-col items-center"
                                style={{ borderColor: TEAM_COLORS[soldPopupData.soldTo?.id?.toLowerCase()] || '#059669' }}
                            >
                                <p className="text-[11px] text-slate-400 font-bold uppercase tracking-wider">Sold To</p>
                                <span
                                    className="text-xl font-black mb-2"
                                    style={{ color: TEAM_COLORS[soldPopupData.soldTo?.id?.toLowerCase()] || '#059669' }}
                                >
                                    {soldPopupData.soldTo.name || soldPopupData.soldTo.id}
                                </span>
                                <div className="bg-emerald-50 border border-emerald-200 text-emerald-700 font-black text-3xl px-6 py-2.5 rounded-xl w-full text-center tabular-nums">
                                    {formatPrice(soldPopupData.price)}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Toast Notifications */}
            <div className="fixed top-20 right-4 z-50 flex flex-col gap-2 pointer-events-none max-w-[90vw] sm:max-w-sm">
                {toasts.map((t) => (
                    <div
                        key={t.id}
                        className={cn(
                            'pointer-events-auto px-4 py-2.5 rounded-xl shadow-lg text-white font-semibold text-xs sm:text-sm flex items-center gap-2',
                            t.type === 'error' ? 'bg-red-600' : t.type === 'success' ? 'bg-emerald-600' : 'bg-slate-900'
                        )}
                    >
                        {t.type === 'error' && <AlertCircle size={16} className="shrink-0" />}
                        <span className="min-w-0 break-words">{t.msg}</span>
                    </div>
                ))}
            </div>

            {/* Franchise Summary & Live Status Strip */}
            <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                    {!isConnected ? (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 text-xs font-bold">
                            <WifiOff size={13} /> Reconnecting...
                        </span>
                    ) : (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-700 text-xs font-bold">
                            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                            Live
                        </span>
                    )}
                    {setState?.currentSetNumber != null && (
                        <span className="px-2.5 py-1 rounded-full bg-slate-900 text-white text-xs font-bold">
                            Set {setState.currentSetNumber}: {setState.currentSetName}
                        </span>
                    )}
                    {auctionState?.isReadOnly && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-red-50 text-red-700 text-xs font-bold">
                            <ShieldAlert size={13} /> Historical Read-Only
                        </span>
                    )}
                    {isPaused && (
                        <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 text-xs font-bold">
                            AUCTION PAUSED
                        </span>
                    )}
                </div>

                {!isSpectator && myTeam && (
                    <div className="flex flex-wrap items-center gap-3 text-xs">
                        <div className="flex items-center gap-1.5 font-bold text-slate-900">
                            <TeamLogo
                                team={myTeam}
                                className="w-5 h-5 object-contain"
                                fallbackClassName="w-5 h-5 rounded-full text-[9px] text-white"
                                fallbackStyle={{ backgroundColor: myColor }}
                            />
                            <span>{myTeam.code || myTeam.id}</span>
                        </div>
                        <span className="text-slate-600 tabular-nums">
                            Purse <strong className={myBudget < 5 ? 'text-red-600' : 'text-emerald-700'}>{formatPrice(myBudget)}</strong>
                        </span>
                        <span className="text-slate-600 tabular-nums">
                            Squad <strong>{myTeam.squadSize ?? 0}/{maxSquad}</strong>
                        </span>
                        <span className="text-slate-600 tabular-nums">
                            OS <strong>{myTeam.overseasCount ?? 0}/{maxOverseas}</strong>
                        </span>
                        {myTeam.remainingRtmCards != null && (
                            <span className="px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-800 font-bold tabular-nums">
                                RTM: {myTeam.remainingRtmCards}
                            </span>
                        )}
                        <button
                            type="button"
                            onClick={handleRefresh}
                            className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 transition-colors"
                            title="Sync live auction state"
                        >
                            <RefreshCw size={14} />
                        </button>
                    </div>
                )}
            </div>

            {/* Transition Banner */}
            {(isTransition || (setState?.totalPlayersInSet > 0 && isTransition)) && (
                <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs sm:text-sm font-bold text-emerald-900">
                        {setState?.lastResult?.playerName
                            ? `${setState.lastResult.playerName} — ${
                                  setState.lastResult.outcome === 'SOLD'
                                      ? `SOLD to ${setState.lastResult.winningTeamName || setState.lastResult.winningTeamCode} (${formatPrice(
                                            setState.lastResult.finalPrice
                                        )})`
                                      : 'UNSOLD'
                              }`
                            : 'Preparing next player...'}
                    </div>
                    <SetTransitionBadge
                        status={setState.status}
                        transitionEndsAt={setState.transitionEndsAt}
                        remainingTransitionTime={setState.remainingTransitionTime}
                    />
                </div>
            )}

            {/* Main Responsive Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                {/* Left Column: Current Player + Active RTM + Bidding Deck */}
                <div className="lg:col-span-8 space-y-5 min-w-0">
                    {/* Hero Player Showcase Card */}
                    <div className="bg-white rounded-3xl p-5 sm:p-7 shadow-sm border border-slate-200 relative overflow-hidden">
                        <div className="flex flex-col sm:flex-row gap-5 sm:gap-7 items-center sm:items-start relative z-10">
                            <div className="w-32 h-32 sm:w-40 sm:h-40 rounded-2xl bg-slate-100 border-4 border-white shadow-md flex items-center justify-center relative shrink-0 overflow-hidden">
                                {currentPlayer.image ? (
                                    <img src={currentPlayer.image} alt={currentPlayer.name} className="w-full h-full object-cover" />
                                ) : (
                                    <User size={60} className="text-slate-400" />
                                )}
                                <div className="absolute bottom-2 px-2.5 py-0.5 bg-slate-900/90 text-white text-[10px] font-bold rounded-full uppercase tracking-wider">
                                    {currentPlayer.role}
                                </div>
                            </div>

                            <div className="flex-1 min-w-0 w-full text-center sm:text-left space-y-4">
                                <div>
                                    <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 mb-1.5">
                                        {currentPlayer.srNo != null && (
                                            <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                                                #{currentPlayer.srNo}
                                            </span>
                                        )}
                                        <span className="px-2.5 py-0.5 rounded-full bg-purple-100 text-purple-700 text-[11px] font-bold uppercase">
                                            {PLAYER_SETS[currentPlayer.set] || `Set ${currentPlayer.set}`}
                                        </span>
                                        {battingLabel && (
                                            <span className="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-bold uppercase">
                                                {battingLabel}
                                            </span>
                                        )}
                                    </div>
                                    <h1 className="text-2xl sm:text-4xl font-black text-slate-900 tracking-tight break-words">
                                        {currentPlayer.name}
                                    </h1>
                                    <div className="mt-1.5 flex flex-wrap items-center justify-center sm:justify-start gap-2 text-xs sm:text-sm font-semibold text-slate-500">
                                        <span className="inline-flex items-center gap-1">
                                            {currentPlayer.country || 'Unknown'}
                                            {isPlayerOverseas && <Plane size={15} className="text-blue-500" />}
                                        </span>
                                        <span className="text-slate-300">·</span>
                                        <span>Base {formatPrice(currentPlayer.basePrice)}</span>
                                    </div>
                                </div>

                                {/* Current Bid & Highest Bidder */}
                                <div className="p-4 sm:p-5 bg-slate-50 rounded-2xl border border-slate-200 flex flex-wrap items-center justify-between gap-3">
                                    <div>
                                        <p className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                                            Current Highest Bid
                                        </p>
                                        <p className="text-3xl sm:text-4xl font-black text-slate-900 tabular-nums tracking-tight">
                                            {formatPrice(currentBid)}
                                        </p>
                                    </div>
                                    <div className="text-right ml-auto">
                                        {highestBidder ? (
                                            <>
                                                <p className="text-[11px] font-bold text-slate-400 uppercase tracking-wider mb-0.5">
                                                    Held By
                                                </p>
                                                <div className="flex items-center justify-end gap-2">
                                                    <TeamLogo
                                                        team={highestBidder}
                                                        className="w-7 h-7 object-contain"
                                                        fallbackClassName="w-7 h-7 rounded-full text-[9px] text-white font-bold"
                                                        fallbackStyle={{
                                                            backgroundColor: TEAM_COLORS[highestBidder.id?.toLowerCase()] || '#475569'
                                                        }}
                                                    />
                                                    <span
                                                        className="text-lg sm:text-xl font-black"
                                                        style={{ color: TEAM_COLORS[highestBidder.id?.toLowerCase()] || '#0f172a' }}
                                                    >
                                                        {highestBidder.name || highestBidder.id}
                                                    </span>
                                                </div>
                                            </>
                                        ) : (
                                            <span className="text-slate-400 font-bold text-sm px-3 py-1.5 bg-slate-200/70 rounded-lg">
                                                No Bids Yet
                                            </span>
                                        )}
                                    </div>
                                </div>

                                {/* Season 2+ Previous Fantasy Franchise Card */}
                                <PreviousFantasyTeamCard player={currentPlayer} />
                            </div>
                        </div>

                        {isSold && (
                            <div className="pointer-events-none absolute inset-0 z-20 bg-white/60 backdrop-blur-[2px] flex items-center justify-center">
                                <div className="transform -rotate-12 border-[6px] sm:border-[8px] border-red-600 text-red-600 text-5xl sm:text-7xl font-black px-10 py-3 rounded-2xl shadow-xl bg-white/80">
                                    SOLD
                                </div>
                            </div>
                        )}
                        {isUnsold && (
                            <div className="pointer-events-none absolute inset-0 z-20 bg-slate-900/10 backdrop-blur-[2px] flex items-center justify-center">
                                <div className="transform rotate-12 border-[6px] sm:border-[8px] border-slate-600 text-slate-700 text-5xl sm:text-7xl font-black px-10 py-3 rounded-2xl shadow-xl bg-white/85">
                                    UNSOLD
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Active RTM Decision Panel (Rendered strictly while active) */}
                    {tournamentId && hasActiveRtm && (
                        <RtmAuctionPanel
                            tournamentId={tournamentId}
                            rtmState={rtmState}
                            currentPlayer={currentPlayer}
                            teams={auctionState.teams}
                            myTeamCode={myTeam?.code || myTeam?.id}
                            onCompletedRefresh={() => {
                                refreshRtmState();
                                if (socket) socket.emit('auction:request_sync');
                            }}
                        />
                    )}

                    {/* Desktop Bidding & Countdown Deck */}
                    <div className="hidden lg:grid grid-cols-1 md:grid-cols-2 gap-5">
                        <div className="bg-white rounded-2xl p-6 shadow-sm border border-slate-200 flex flex-col justify-between">
                            {isSpectator ? (
                                <div className="flex-1 flex flex-col items-center justify-center text-center p-4">
                                    <div className="w-12 h-12 bg-slate-100 rounded-full flex items-center justify-center mb-3 text-slate-400">
                                        <User size={24} />
                                    </div>
                                    <h3 className="text-base font-bold text-slate-900 mb-1">Spectator Mode</h3>
                                    <p className="text-xs text-slate-500 max-w-xs">
                                        Watching live auction. Bidding is disabled for spectators.
                                    </p>
                                </div>
                            ) : (
                                <>
                                    <div className="flex justify-between items-center mb-4">
                                        <h3 className="font-bold text-slate-900">Place Your Bid</h3>
                                        <span className="text-xs font-semibold text-slate-500 tabular-nums">
                                            Budget: <strong className={myBudget < 5 ? 'text-red-600' : 'text-emerald-700'}>{formatPrice(myBudget)}</strong>
                                        </span>
                                    </div>

                                    <button
                                        type="button"
                                        onClick={() => handleBid(nextBidValue)}
                                        disabled={!canBid || isBidding}
                                        className={cn(
                                            'w-full rounded-2xl flex flex-col items-center justify-center py-5 border-2 transition-all active:scale-[0.98]',
                                            !canBid || isBidding
                                                ? 'bg-slate-50 border-slate-200 text-slate-400 cursor-not-allowed'
                                                : 'bg-emerald-50/60 border-emerald-500 hover:bg-emerald-600 hover:text-white text-slate-900 shadow-sm'
                                        )}
                                    >
                                        <span className="text-xs font-bold uppercase tracking-wider opacity-80 mb-1">
                                            {isBidding ? 'Placing Bid...' : bidBlockReason || 'Place Bid'}
                                        </span>
                                        <div className="flex items-baseline gap-1.5 tabular-nums">
                                            <span className="text-4xl font-black">₹{nextBidDetails.value}</span>
                                            <span className="text-base font-bold opacity-75">{nextBidDetails.unit}</span>
                                        </div>
                                    </button>

                                    {bidFeedback && (
                                        <div
                                            role="status"
                                            aria-live="polite"
                                            className={cn(
                                                'mt-3 px-3 py-2 rounded-xl text-center font-semibold text-xs border',
                                                bidFeedback.type === 'pending' && 'bg-blue-50 text-blue-700 border-blue-200',
                                                bidFeedback.type === 'success' && 'bg-emerald-50 text-emerald-700 border-emerald-200',
                                                bidFeedback.type === 'warning' && 'bg-amber-50 text-amber-700 border-amber-200',
                                                bidFeedback.type === 'error' && 'bg-red-50 text-red-700 border-red-200'
                                            )}
                                        >
                                            {bidFeedback.message}
                                        </div>
                                    )}
                                </>
                            )}
                        </div>

                        <AuctionTimerCard
                            timerEndsAt={timerEndsAt}
                            status={status}
                            remainingTime={auctionState?.remainingTime}
                            bidDuration={auctionState?.bidDuration}
                            timer={timer}
                            isSold={isSold}
                        />
                    </div>

                    {/* Mobile/Tablet Feed Panel */}
                    <div className="lg:hidden">{renderFeedPanel()}</div>
                </div>

                {/* Desktop Right Column Feed */}
                <div className="hidden lg:block lg:col-span-4 sticky top-4">{renderFeedPanel()}</div>
            </div>

            {/* Mobile & Tablet Sticky Bid & Timer Bar */}
            <div
                className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 px-3 py-2.5 shadow-lg"
                style={{ paddingBottom: 'max(0.625rem, env(safe-area-inset-bottom))' }}
            >
                <div className="max-w-2xl mx-auto flex items-center gap-2.5">
                    <AuctionTimerCard
                        compact
                        timerEndsAt={timerEndsAt}
                        status={status}
                        remainingTime={auctionState?.remainingTime}
                        bidDuration={auctionState?.bidDuration}
                        timer={timer}
                        isSold={isSold}
                    />

                    {isSpectator ? (
                        <div className="flex-1 py-2.5 px-3 rounded-xl bg-slate-100 text-slate-600 text-xs font-bold text-center">
                            Spectator View · Current {formatPrice(currentBid)}
                        </div>
                    ) : (
                        <button
                            type="button"
                            onClick={() => handleBid(nextBidValue)}
                            disabled={!canBid || isBidding}
                            className={cn(
                                'flex-1 py-2.5 px-4 rounded-xl font-bold text-sm flex items-center justify-between gap-2 transition-colors',
                                !canBid || isBidding
                                    ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                                    : 'bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white shadow-sm'
                            )}
                        >
                            <span className="truncate text-left">
                                {isBidding ? 'Placing Bid...' : bidBlockReason || 'Place Bid'}
                            </span>
                            <span className="font-black tabular-nums shrink-0">
                                ₹{nextBidDetails.value} {nextBidDetails.unit}
                            </span>
                        </button>
                    )}
                </div>
                {bidFeedback && (
                    <p
                        className={cn(
                            'text-center text-[11px] font-semibold mt-1 truncate',
                            bidFeedback.type === 'error'
                                ? 'text-red-600'
                                : bidFeedback.type === 'success'
                                ? 'text-emerald-700'
                                : 'text-amber-700'
                        )}
                    >
                        {bidFeedback.message}
                    </p>
                )}
            </div>
        </div>
    );
};

export default AuctionPage;
