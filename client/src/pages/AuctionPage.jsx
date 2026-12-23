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
import { applyAuctionStatePatch, applyIncrementalBidUpdate, mergeRtmState } from '../utils/auctionSync';
import { computeRemainingMs, recordServerTimeHint } from '../utils/clockSync';
import { formatAuctionPrice } from '../utils/formatCurrency';

function computeAuctionRemainingMs({ timerEndsAt, status, remainingTime, bidDuration, timer }) {
    const totalMs = Math.max(1000, Number(bidDuration || 30) * 1000);
    if (!timerEndsAt || status !== 'ACTIVE') {
        if (status === 'PAUSED' && remainingTime != null) {
            return Math.max(0, Math.min(totalMs, Number(remainingTime)));
        }
        if (status === 'SOLD' || status === 'UNSOLD') return 0;
        if (status === 'WAITING') return totalMs;
        if (timer != null) return Math.max(0, Number(timer) * 1000);
        return totalMs;
    }
    return computeRemainingMs(timerEndsAt);
}

// Isolated countdown components avoid re-rendering bidHistory & recentSales on every timer tick
const AuctionTimerCard = React.memo(({ timerEndsAt, status, remainingTime, bidDuration, timer, isSold, compact = false }) => {
    const totalMs = Math.max(1000, Number(bidDuration || 30) * 1000);
    const [remainingMs, setRemainingMs] = useState(() =>
        computeAuctionRemainingMs({ timerEndsAt, status, remainingTime, bidDuration, timer })
    );

    useEffect(() => {
        if (!timerEndsAt || status !== 'ACTIVE') {
            const val = computeAuctionRemainingMs({ timerEndsAt, status, remainingTime, bidDuration, timer });
            const tid = setTimeout(() => setRemainingMs(val), 0);
            return () => clearTimeout(tid);
        }
        const updateRemaining = () => {
            const diff = computeRemainingMs(timerEndsAt);
            setRemainingMs(diff);
            return diff;
        };
        const initId = setTimeout(updateRemaining, 0);
        const interval = setInterval(() => {
            if (updateRemaining() <= 0) clearInterval(interval);
        }, 150);
        return () => {
            clearTimeout(initId);
            clearInterval(interval);
        };
    }, [timerEndsAt, status, remainingTime, bidDuration, timer]);

    const val = isSold ? 0 : (remainingMs <= 0 ? 0 : Math.ceil(remainingMs / 1000));
    const pct = isSold ? 0 : Math.max(0, Math.min(100, (remainingMs / totalMs) * 100));
    const isCritical = !isSold && status === 'ACTIVE' && (val <= 5 || pct <= 20);
    const isWarning = !isSold && status === 'ACTIVE' && !isCritical && (val <= 10 || pct <= 45);
    const isPaused = status === 'PAUSED';

    if (compact) {
        return (
            <div
                className={cn(
                    'flex flex-col justify-center gap-1 px-2.5 py-1.5 rounded-xl border w-[72px] h-[48px] shrink-0',
                    isCritical
                        ? 'bg-red-600 border-red-600 text-white'
                        : isWarning
                        ? 'bg-amber-50 border-amber-300 text-amber-800'
                        : isPaused
                        ? 'bg-slate-100 border-slate-300 text-slate-700'
                        : 'bg-slate-900 border-slate-900 text-white'
                )}
            >
                <div className="flex items-center justify-center gap-1 tabular-nums font-black text-base leading-none">
                    <Clock size={13} />
                    <span>{val}s</span>
                </div>
                <div className={cn('h-1.5 w-full rounded-full overflow-hidden', isCritical ? 'bg-red-400/50' : isWarning ? 'bg-amber-200' : isPaused ? 'bg-slate-300' : 'bg-slate-700')}>
                    <div
                        className={cn(
                            'h-full rounded-full transition-[width] duration-150 ease-linear',
                            isCritical ? 'bg-white' : isWarning ? 'bg-amber-500' : isPaused ? 'bg-slate-500' : 'bg-emerald-400'
                        )}
                        style={{ width: `${pct}%` }}
                    />
                </div>
            </div>
        );
    }

    return (
        <div
            className={cn(
                'rounded-2xl p-3 sm:p-3.5 flex flex-col items-center justify-center border transition-colors duration-200 h-[134px]',
                isCritical
                    ? 'bg-red-50 border-red-300 text-red-700'
                    : isWarning
                    ? 'bg-amber-50 border-amber-300 text-amber-800'
                    : isPaused
                    ? 'bg-slate-100 border-slate-300 text-slate-700'
                    : 'bg-slate-900 border-slate-800 text-white'
            )}
        >
            <h3
                className={cn(
                    'text-[10px] font-bold uppercase tracking-widest mb-1',
                    isCritical ? 'text-red-500' : isWarning ? 'text-amber-700' : isPaused ? 'text-slate-500' : 'text-slate-400'
                )}
            >
                {isPaused ? 'Paused' : 'Time Left'}
            </h3>
            <div className="relative inline-flex items-baseline">
                <span className="text-4xl xl:text-5xl font-black tabular-nums leading-none tracking-tight">
                    {val}
                </span>
                <span className="text-base font-bold ml-1 opacity-60">s</span>
            </div>
            <div className={cn('mt-2 h-1.5 w-full rounded-full overflow-hidden', isCritical ? 'bg-red-200' : isWarning ? 'bg-amber-200' : isPaused ? 'bg-slate-300' : 'bg-slate-700')}>
                <div
                    className={cn(
                        'h-full rounded-full transition-[width] duration-150 ease-linear',
                        isCritical ? 'bg-red-600' : isWarning ? 'bg-amber-500' : isPaused ? 'bg-slate-500' : 'bg-emerald-500'
                    )}
                    style={{ width: `${pct}%` }}
                />
            </div>
            {/* Reserved slot prevents vertical layout shift when entering Closing Soon */}
            <div className="h-5 mt-1.5 flex items-center justify-center">
                {isCritical && (
                    <span className="px-2 py-0.5 bg-red-600 text-white text-[10px] font-bold rounded-full uppercase tracking-wider leading-none">
                        Closing Soon
                    </span>
                )}
                {!isCritical && isWarning && (
                    <span className="px-2 py-0.5 bg-amber-500 text-white text-[10px] font-bold rounded-full uppercase tracking-wider leading-none">
                        Ending Soon
                    </span>
                )}
            </div>
        </div>
    );
});

function computeTransitionRemainingMs({ status, transitionEndsAt, remainingTransitionTime }) {
    if (status === 'PAUSED_TRANSITION' && remainingTransitionTime != null) {
        return Math.max(0, Number(remainingTransitionTime));
    }
    if (status === 'TRANSITION' && transitionEndsAt) {
        return computeRemainingMs(transitionEndsAt);
    }
    return 0;
}

const SetTransitionBadge = React.memo(({ status, transitionEndsAt, remainingTransitionTime, durationSeconds = 5 }) => {
    const totalMs = Math.max(1000, Number(durationSeconds || 5) * 1000);
    const [remainingMs, setRemainingMs] = useState(() =>
        computeTransitionRemainingMs({ status, transitionEndsAt, remainingTransitionTime })
    );

    useEffect(() => {
        if (status !== 'TRANSITION' || !transitionEndsAt) {
            const val = computeTransitionRemainingMs({ status, transitionEndsAt, remainingTransitionTime });
            const tid = setTimeout(() => setRemainingMs(val), 0);
            return () => clearTimeout(tid);
        }
        const updateTransition = () => {
            const diff = computeRemainingMs(transitionEndsAt);
            setRemainingMs(diff);
            return diff;
        };
        const initId = setTimeout(updateTransition, 0);
        const interval = setInterval(() => {
            if (updateTransition() <= 0) clearInterval(interval);
        }, 150);
        return () => {
            clearTimeout(initId);
            clearInterval(interval);
        };
    }, [status, transitionEndsAt, remainingTransitionTime]);

    const seconds = remainingMs <= 0 ? 0 : Math.ceil(remainingMs / 1000);
    const pct = Math.max(0, Math.min(100, (remainingMs / totalMs) * 100));

    return (
        <div className="flex flex-col gap-1 min-w-[130px] shrink-0">
            <span className="px-2.5 py-0.5 rounded-full bg-emerald-600 text-white text-[11px] font-bold tabular-nums text-center">
                {status === 'PAUSED_TRANSITION'
                    ? `Next Paused (${seconds}s)`
                    : `Next Player in ${seconds}s`}
            </span>
            <div className="h-1 w-full rounded-full bg-emerald-200 overflow-hidden">
                <div
                    className="h-full rounded-full bg-emerald-600 transition-[width] duration-150 ease-linear"
                    style={{ width: `${pct}%` }}
                />
            </div>
        </div>
    );
});

function decodeSeasonId() {
    const token = localStorage.getItem('token');
    const payload = decodeJwtPayload(token);
    return payload?.seasonId || payload?.tournamentId || null;
}

const AuctionPage = () => {
    const { socket, isConnected, clockCalibrated, syncClock } = useSocket();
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

    const [showSoldPopup, setShowSoldPopup] = useState(false);
    const [soldPopupData, setSoldPopupData] = useState(null);
    const [rtmState, setRtmState] = useState(null);
    const [bidFeedback, setBidFeedback] = useState(null);
    const [outbidNotice, setOutbidNotice] = useState(false);
    const [isBidding, setIsBidding] = useState(false);
    const [timerEndsAt, setTimerEndsAt] = useState(null);

    const bidSubmitLockRef = useRef(false);
    const prevLeaderRef = useRef({ playerId: null, bidderId: null });
    const currentPlayerRef = useRef(null);
    const tournamentId = decodeSeasonId();

    useEffect(() => {
        currentPlayerRef.current = auctionState?.currentPlayer || null;
    }, [auctionState?.currentPlayer]);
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
            for (const tid of timeouts) clearTimeout(tid);
            timeouts.clear();
        };
    }, []);

    const refreshRtmState = useCallback(async () => {
        if (!tournamentId) return;
        try {
            const res = await getRtmState(tournamentId);
            const nextRtm = res?.rtmState;
            if (nextRtm?.serverTime) recordServerTimeHint(nextRtm.serverTime);
            if (nextRtm?.active && !completedRtmTxIdsRef.current.has(nextRtm?.txId)) {
                setRtmState(nextRtm);
            } else {
                setRtmState(null);
            }
        } catch {
            // Season 1 returns 400 cleanly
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
            gain.gain.value = 0.06;
            osc.start();
            scheduleTimeout(() => {
                try {
                    osc.stop();
                } catch {
                    // ignore
                }
            }, 80);
        } catch {
            // ignore WebAudio restrictions
        }
    }, [scheduleTimeout]);

    const addToast = useCallback(
        (msg, type = 'info') => {
            const id = `${Date.now()}-${Math.random()}`;
            setToasts((prev) => [...prev.slice(-2), { id, msg, type }]);
            scheduleTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 3500);
        },
        [scheduleTimeout]
    );

    const formatPrice = useCallback((price) => {
        if (!price && price !== 0) return '-';
        if (Number(price) === -1) return 'Traded';
        if (price < 1) return `₹${Math.round(price * 100)} L`;
        return `₹${Number(price).toLocaleString('en-IN', { maximumFractionDigits: 2 })} Cr`;
    }, []);

    // Live Socket Listening with strict season/round/RTM-tx guards + visibility/online resync
    useEffect(() => {
        if (!socket) return;

        const resyncAll = () => {
            if (socket.connected) {
                socket.emit('auction:request_sync');
                syncClock?.({ samplesCount: 2, spacingMs: 80 });
            }
            refreshRtmState();
        };

        if (socket.connected) {
            socket.emit('auction:request_sync');
        }

        const handleConnect = () => resyncAll();
        const handleVisibility = () => {
            if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
                resyncAll();
            }
        };
        const handleOnline = () => resyncAll();

        socket.on('connect', handleConnect);
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', handleVisibility);
        if (typeof window !== 'undefined') window.addEventListener('online', handleOnline);

        const isMatchingSeason = (payload) =>
            !payload?.seasonId || !tournamentId || String(payload.seasonId) === String(tournamentId);

        const handleStateUpdate = (newState) => {
            if (!isMatchingSeason(newState)) return;
            if (newState?.serverTime) recordServerTimeHint(newState.serverTime);

            let resolvedCurrentPlayer = null;
            setAuctionState((prev) => {
                const merged = applyAuctionStatePatch(prev, newState);
                resolvedCurrentPlayer = merged?.currentPlayer || prev?.currentPlayer || null;
                setTimerEndsAt(merged.timerEndsAt || null);
                return merged;
            });

            if ('rtmState' in (newState || {})) {
                const incomingRtm = newState?.rtmState;
                setRtmState((prevRtm) =>
                    mergeRtmState(
                        prevRtm,
                        incomingRtm,
                        newState?.currentPlayer?.name ? newState.currentPlayer : resolvedCurrentPlayer || currentPlayerRef.current,
                        completedRtmTxIdsRef.current
                    )
                );
            }

            if (user && newState.teams) {
                const updatedMe = newState.teams.find(
                    (t) =>
                        String(t.id || '').toUpperCase() === String(user.id || user.code || '').toUpperCase() ||
                        String(t.code || '').toUpperCase() === String(user.code || user.id || '').toUpperCase()
                );
                if (updatedMe) setMyTeam(updatedMe);
            }
        };

        const handleBidUpdate = (bidUpdate) => {
            if (!isMatchingSeason(bidUpdate)) return;
            if (bidUpdate?.serverTime) recordServerTimeHint(bidUpdate.serverTime);
            let syncNeeded = false;
            setAuctionState((prev) => {
                const res = applyIncrementalBidUpdate(prev, bidUpdate);
                syncNeeded = res.needsFullSync;
                if (res.applied && res.nextState?.timerEndsAt) {
                    setTimerEndsAt(res.nextState.timerEndsAt);
                }
                return res.nextState;
            });
            if (syncNeeded) {
                socket.emit('auction:request_sync');
            }
        };

        const handleAuctionStart = (data) => {
            if (!isMatchingSeason(data)) return;
            if (data?.serverTime) recordServerTimeHint(data.serverTime);
            // Clear any previous player's SOLD/UNSOLD overlay & outbid notice immediately
            setShowSoldPopup(false);
            setSoldPopupData(null);
            setOutbidNotice(false);
            setBidFeedback(null);
            prevLeaderRef.current = { playerId: data?.currentPlayer?._id || null, bidderId: null };
            addToast(`On block: ${data.currentPlayer?.name}`, 'info');
        };

        const handleBidPlaced = (data) => {
            if (!isMatchingSeason(data)) return;
            playBeep();
        };

        const handlePlayerSold = (data) => {
            if (!isMatchingSeason(data)) return;
            if (data?.serverTime) recordServerTimeHint(data.serverTime);
            setTimerEndsAt(null);
            setRtmState(null);
            const { player, soldTo, price } = data;
            if (soldTo) {
                addToast(`SOLD! ${player.name} → ${soldTo.name} (${formatPrice(price)})`, 'success');
                setSoldPopupData({ player, soldTo, price });
                setShowSoldPopup(true);
                scheduleTimeout(() => setShowSoldPopup(false), 2400);

                setRecentSales((prev) => {
                    const filtered = prev.filter((item) => String(item._id) !== String(player._id));
                    return [{ ...player, soldPrice: price, soldToTeam: soldTo.id }, ...filtered];
                });
            } else {
                addToast(`${player.name} — UNSOLD`, 'error');
            }
        };

        const handleError = (msg) => addToast(msg, 'error');

        const handleRtmOpportunity = (data) => {
            if (!isMatchingSeason(data)) return;
            const incoming = data?.rtmState;
            if (incoming?.serverTime) recordServerTimeHint(incoming.serverTime);
            if (!incoming?.active || completedRtmTxIdsRef.current.has(incoming?.txId)) return;
            setTimerEndsAt(null);
            setRtmState((prevRtm) =>
                mergeRtmState(
                    prevRtm,
                    { ...incoming, player: data.player || incoming?.player },
                    data.player || currentPlayerRef.current || null,
                    completedRtmTxIdsRef.current
                )
            );
            addToast(`RTM opened for ${data.player?.name || incoming?.player?.name || currentPlayerRef.current?.name || 'player'}`, 'info');
        };

        const handleRtmTransition = (data) => {
            if (!isMatchingSeason(data)) return;
            const incoming = data?.rtmState;
            if (!incoming) {
                refreshRtmState();
                return;
            }
            if (incoming?.serverTime) recordServerTimeHint(incoming.serverTime);
            if (!incoming.active || completedRtmTxIdsRef.current.has(incoming.txId)) return;
            setRtmState((prev) =>
                mergeRtmState(
                    prev,
                    { ...incoming, player: data.player || incoming?.player },
                    data.player || prev?.player || currentPlayerRef.current || null,
                    completedRtmTxIdsRef.current
                )
            );
        };

        const handleRtmCompleted = (data) => {
            if (!isMatchingSeason(data)) return;
            const txId = data?.txId || data?.auctionState?.rtmState?.txId;
            if (txId) completedRtmTxIdsRef.current.add(txId);
            setRtmState(null);
            setTimerEndsAt(null);
            setAuctionState((prev) =>
                prev ? { ...prev, rtmState: { active: false, phase: 'NONE', txId } } : prev
            );
            const playerName = data?.player?.name || 'Player';
            const teamName = data?.winningTeam?.name || data?.winningTeam?.id || 'Winner';
            if (data?.winningTeam) {
                addToast(
                    data?.timedOut
                        ? `RTM timeout — ${playerName} → ${teamName} (${formatPrice(data.finalPrice)})`
                        : `RTM done — ${playerName} → ${teamName} (${formatPrice(data.finalPrice)})`,
                    'success'
                );
            }
            socket.emit('auction:request_sync');
        };

        const handleRtmTimeout = (data) => {
            if (!isMatchingSeason(data)) return;
            if (data?.txId) completedRtmTxIdsRef.current.add(data.txId);
            setRtmState(null);
            setTimerEndsAt(null);
        };

        const handleSetCompleted = (data) => {
            if (!isMatchingSeason(data)) return;
            const s = data?.setState;
            setTimerEndsAt(null);
            if (s?.currentSetName) {
                addToast(`Set ${s.currentSetNumber} (${s.currentSetName}) completed!`, 'info');
            }
        };

        const handleSeasonReset = (data) => {
            if (!isMatchingSeason(data)) return;
            completedRtmTxIdsRef.current.clear();
            prevLeaderRef.current = { playerId: null, bidderId: null };
            setRtmState(null);
            setTimerEndsAt(null);
            setShowSoldPopup(false);
            setSoldPopupData(null);
            setRecentSales([]);
            setBidFeedback(null);
            setOutbidNotice(false);
            setAuctionState((prev) => ({
                ...prev,
                status: 'WAITING',
                currentPlayer: null,
                currentBid: 0,
                highestBidder: null,
                bidHistory: [],
                bidVersion: 0,
                roundVersion: 0,
                resetGeneration: Number(data?.resetGeneration || ((prev?.resetGeneration || 0) + 1)),
                timerEndsAt: null,
                rtmState: { active: false, phase: 'NONE' },
                setState: { active: false, status: 'IDLE' }
            }));
            addToast('Test season reset — loading fresh state.', 'info');
            socket.emit('auction:request_sync');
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
        socket.on('season:reset', handleSeasonReset);

        return () => {
            socket.off('connect', handleConnect);
            if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', handleVisibility);
            if (typeof window !== 'undefined') window.removeEventListener('online', handleOnline);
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
            socket.off('season:reset', handleSeasonReset);
        };
    }, [socket, user, tournamentId, refreshRtmState, addToast, playBeep, scheduleTimeout, formatPrice, syncClock]);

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
    const myCodeUpper = String(myTeam?.code || myTeam?.id || '').toUpperCase();
    const highestCodeUpper = String(highestBidder?.id || highestBidder?.code || '').toUpperCase();
    const isMyBid = Boolean(myCodeUpper && highestCodeUpper && highestCodeUpper === myCodeUpper);

    // Track subtle "You've been outbid" ONLY when leadership changes away from the current team on the SAME player
    useEffect(() => {
        const currPlayerId = currentPlayer?._id ? String(currentPlayer._id) : null;
        const prev = prevLeaderRef.current;
        if (
            prev.playerId &&
            currPlayerId === prev.playerId &&
            myCodeUpper &&
            prev.bidderId === myCodeUpper &&
            highestCodeUpper &&
            highestCodeUpper !== myCodeUpper &&
            status === 'ACTIVE'
        ) {
            const t = setTimeout(() => setOutbidNotice(true), 0);
            prevLeaderRef.current = { playerId: currPlayerId, bidderId: highestCodeUpper || null };
            return () => clearTimeout(t);
        }
        if (isMyBid || status !== 'ACTIVE' || prev.playerId !== currPlayerId) {
            const t = setTimeout(() => setOutbidNotice(false), 0);
            prevLeaderRef.current = { playerId: currPlayerId, bidderId: highestCodeUpper || null };
            return () => clearTimeout(t);
        }
        prevLeaderRef.current = { playerId: currPlayerId, bidderId: highestCodeUpper || null };
    }, [currentPlayer?._id, highestCodeUpper, myCodeUpper, isMyBid, status]);

    const bidAmount = currentBid || currentPlayer?.basePrice || 0;
    let increment = 0;
    let nextBidValue = 0;
    if (!highestBidder) {
        nextBidValue = currentPlayer?.basePrice || 0;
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

    const myBudget = Number(myTeam?.budget ?? myTeam?.remainingPurse ?? 0);
    const maxSquad = auctionState?.maxSquadSize ?? auctionState?.auctionConfig?.maxSquadSize ?? 25;
    const maxOverseas = auctionState?.maxOverseas ?? auctionState?.auctionConfig?.maxOverseas ?? 8;
    const isSquadFull = Number(myTeam?.squadSize ?? 0) >= maxSquad;
    const isPlayerOverseas = Boolean(
        currentPlayer?.isOverseas ||
            (currentPlayer?.country && currentPlayer.country !== 'India' && currentPlayer.country !== 'IND')
    );
    const isOverseasFull = isPlayerOverseas && Number(myTeam?.overseasCount ?? 0) >= maxOverseas;

    const canBid =
        !isSpectator &&
        !hasActiveRtm &&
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
    if (isSpectator) bidBlockReason = 'Spectator View';
    else if (auctionState?.isReadOnly) bidBlockReason = 'Season Closed';
    else if (hasActiveRtm) bidBlockReason = 'RTM Active';
    else if (isTransition) bidBlockReason = 'Next Player...';
    else if (isPaused) bidBlockReason = 'Paused';
    else if (isSold) bidBlockReason = 'Sold';
    else if (isUnsold) bidBlockReason = 'Unsold';
    else if (isMyBid) bidBlockReason = 'Highest Bidder';
    else if (isSquadFull) bidBlockReason = 'Squad Full';
    else if (isOverseasFull) bidBlockReason = 'OS Limit Full';
    else if (myBudget < nextBidValue) bidBlockReason = 'Low Purse';

    const handleBid = async (amount) => {
        if (!canBid || isBidding || bidSubmitLockRef.current) return;
        bidSubmitLockRef.current = true;
        setIsBidding(true);
        setBidFeedback({ type: 'pending', message: `Bidding ${formatPrice(amount)}...` });
        try {
            const response = await placeBid(amount, {
                expectedPlayerId: currentPlayer?._id || null,
                expectedRoundVersion: auctionState?.roundVersion ?? null,
                expectedResetGeneration: auctionState?.resetGeneration ?? 0,
                seasonId: tournamentId || null
            });
            if (response?.serverTime) recordServerTimeHint(response.serverTime);
            if (response?.bidVersion) {
                const confirmedPatch = {
                    playerId: currentPlayer?._id,
                    status: 'ACTIVE',
                    currentBid: response.bid ?? amount,
                    highestBidder: response.highestBidder,
                    bidVersion: response.bidVersion,
                    roundVersion: response.roundVersion ?? auctionState?.roundVersion ?? 0,
                    timerEndsAt: response.timerEndsAt,
                    serverTime: response.serverTime,
                    bidEntry: response.highestBidder?.id
                        ? { team: response.highestBidder.id, amount: response.bid ?? amount, timestamp: new Date().toISOString() }
                        : null
                };
                setAuctionState((prev) => applyIncrementalBidUpdate(prev, confirmedPatch).nextState);
                if (response.timerEndsAt) setTimerEndsAt(response.timerEndsAt);
            }
            setBidFeedback({ type: 'success', message: `Accepted: ${formatPrice(response?.bid ?? amount)}` });
            scheduleTimeout(() => {
                setBidFeedback((curr) => (curr?.type === 'success' ? null : curr));
            }, 1500);
        } catch (err) {
            const parsed = extractApiError(err, 'Bid failed.');
            const errCode = err?.response?.data?.code;
            if (parsed.isTimeout || parsed.isServerUnavailable) {
                setBidFeedback({ type: 'warning', message: 'Network slow — syncing state...' });
                if (socket) socket.emit('auction:request_sync');
            } else {
                setBidFeedback({ type: 'error', message: parsed.message });
                if ((errCode === 'PLAYER_CHANGED' || errCode === 'TIMER_EXPIRED' || errCode === 'ROUND_CHANGED' || errCode === 'SEASON_RESET') && socket) {
                    socket.emit('auction:request_sync');
                }
                scheduleTimeout(() => {
                    setBidFeedback((curr) => (curr?.type === 'error' ? null : curr));
                }, 3000);
            }
        } finally {
            bidSubmitLockRef.current = false;
            setIsBidding(false);
        }
    };

    const handleRefresh = () => {
        if (socket) {
            socket.emit('auction:request_sync');
            syncClock?.({ samplesCount: 2, spacingMs: 80 });
            addToast('Syncing live auction...', 'info');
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

    if (isSetCompleted || (!currentPlayer && auctionState?.nextEligibleSet)) {
        const nextSet = auctionState?.nextEligibleSet;
        return (
            <div className="flex flex-col items-center justify-center min-h-[65vh] text-center px-2">
                <div className="p-5 sm:p-8 bg-white rounded-2xl shadow-sm border border-slate-200 max-w-xl w-full space-y-4">
                    <div className="w-12 h-12 bg-emerald-50 rounded-full flex items-center justify-center mx-auto text-emerald-600">
                        <Trophy size={24} />
                    </div>
                    <div>
                        <p className="text-[11px] font-bold uppercase tracking-widest text-emerald-600">
                            {isSetCompleted ? 'Set Finished' : 'Auction Ready'}
                        </p>
                        <h2 className="text-xl sm:text-2xl font-black text-slate-900 mt-1">
                            {isSetCompleted
                                ? `Set ${setState.currentSetNumber}: ${setState.currentSetName} Done`
                                : 'Waiting for Next Set'}
                        </h2>
                        <p className="text-slate-500 text-xs sm:text-sm mt-1">
                            Waiting for admin to start {nextSet ? `Set ${nextSet.setNumber} (${nextSet.setName})` : 'the next set'}.
                        </p>
                    </div>
                    {isSetCompleted && (
                        <div className="grid grid-cols-3 gap-2 text-left">
                            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                                <p className="text-[10px] font-bold uppercase text-slate-400">Done</p>
                                <p className="text-lg font-black text-slate-900 tabular-nums">{setState.processedPlayersCount || 0}</p>
                            </div>
                            <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200">
                                <p className="text-[10px] font-bold uppercase text-emerald-700">Sold</p>
                                <p className="text-lg font-black text-emerald-700 tabular-nums">{setState.soldCount || 0}</p>
                            </div>
                            <div className="p-2.5 rounded-xl bg-red-50 border border-red-200">
                                <p className="text-[10px] font-bold uppercase text-red-600">Unsold</p>
                                <p className="text-lg font-black text-red-600 tabular-nums">{setState.unsoldCount || 0}</p>
                            </div>
                        </div>
                    )}
                    {Array.isArray(setState.completedResults) && setState.completedResults.length > 0 && (
                        <div className="text-left max-h-44 overflow-y-auto space-y-1.5 border-t border-slate-100 pt-3">
                            {setState.completedResults.map((res, idx) => (
                                <div key={`${res.playerId}-${idx}`} className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-slate-50 text-xs">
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

    if (!currentPlayer) {
        return (
            <div className="flex flex-col items-center justify-center min-h-[65vh] text-center px-2">
                <div className="p-6 sm:p-8 bg-white rounded-2xl shadow-sm border border-slate-200 max-w-md w-full flex flex-col items-center">
                    <div className="w-16 h-16 bg-emerald-50 rounded-full flex items-center justify-center mb-4 text-emerald-600">
                        <Trophy size={30} />
                    </div>
                    <h2 className="text-xl sm:text-2xl font-black text-slate-900 mb-1">Auction Completed</h2>
                    <p className="text-slate-500 text-xs sm:text-sm mb-5">
                        All scheduled sets have finished. Set up your Playing XI next!
                    </p>
                    <Link
                        to="/select-playing-xi"
                        className="inline-flex items-center justify-center gap-2 px-5 py-3 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm rounded-xl w-full sm:w-auto"
                    >
                        <Users size={18} />
                        <span>Make Playing XI</span>
                    </Link>
                </div>
            </div>
        );
    }

    const renderFeedPanel = () => (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden flex flex-col lg:h-[calc(100vh-118px)] lg:max-h-[760px]">
            <div className="p-1.5 bg-slate-50 border-b border-slate-200 grid grid-cols-3 gap-1 shrink-0">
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
                            'py-1.5 px-1.5 rounded-lg text-[11px] font-semibold transition-colors truncate',
                            activeFeedTab === tab.id
                                ? 'bg-white text-slate-900 shadow-sm border border-slate-200'
                                : 'text-slate-500 hover:text-slate-800'
                        )}
                    >
                        {tab.label}
                    </button>
                ))}
            </div>

            <div className="max-h-[340px] lg:max-h-none lg:flex-1 lg:min-h-0 overflow-y-auto p-2.5 space-y-2">
                {activeFeedTab === 'BIDS' &&
                    (bidHistory.length === 0 ? (
                        <div className="py-8 text-center text-slate-400 space-y-1.5">
                            <Gavel size={22} className="mx-auto opacity-40" />
                            <p className="text-xs font-medium">No bids yet.</p>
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
                                        'flex items-center gap-2.5 p-2 rounded-xl border',
                                        isTop ? 'bg-emerald-50/60 border-emerald-200' : 'bg-slate-50/70 border-slate-100'
                                    )}
                                >
                                    <div className="w-7 h-7 rounded-full flex items-center justify-center shrink-0 bg-white border border-slate-200 p-0.5 overflow-hidden">
                                        <TeamLogo
                                            code={bid.team}
                                            src={teamMeta?.logo}
                                            className="w-full h-full object-contain"
                                            fallbackClassName="w-full h-full text-white text-[8px] font-bold rounded-full"
                                            fallbackStyle={{ backgroundColor: tColor }}
                                        />
                                    </div>
                                    <div className="flex-1 min-w-0 flex items-center justify-between gap-2">
                                        <span className="font-bold text-xs truncate" style={{ color: tColor }}>
                                            {bid.teamName || bid.team}
                                        </span>
                                        <span className="text-xs font-black text-slate-900 tabular-nums shrink-0">
                                            {formatPrice(bid.amount)}
                                        </span>
                                    </div>
                                </div>
                            );
                        })
                    ))}

                {activeFeedTab === 'DEALS' &&
                    (soldRecentSales.length === 0 ? (
                        <div className="py-8 text-center text-slate-400 space-y-1.5">
                            <Users size={22} className="mx-auto opacity-40" />
                            <p className="text-xs font-medium">No players sold yet.</p>
                        </div>
                    ) : (
                        soldRecentSales.map((player, i) => {
                            const teamColor = TEAM_COLORS[player.soldToTeam?.toLowerCase()] || '#475569';
                            const teamName = teamsById.get(player.soldToTeam)?.name || player.soldToTeam;
                            return (
                                <div key={player._id || `${player.name}-${i}`} className="flex items-center gap-2.5 p-2 rounded-xl bg-slate-50 border border-slate-100">
                                    <div className="flex-1 min-w-0">
                                        <p className="font-bold text-slate-900 text-xs truncate">{player.name}</p>
                                        <p className="text-[11px] text-slate-500 truncate">
                                            <span style={{ color: teamColor, fontWeight: 700 }}>{teamName}</span>
                                        </p>
                                    </div>
                                    <span className="bg-emerald-100 text-emerald-700 text-[11px] font-bold px-2 py-0.5 rounded-md tabular-nums shrink-0">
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
                                    'flex items-center justify-between gap-2 p-2 rounded-xl border text-xs',
                                    isMine ? 'bg-emerald-50/70 border-emerald-200' : 'bg-slate-50 border-slate-100'
                                )}
                            >
                                <div className="flex items-center gap-2 min-w-0">
                                    <TeamLogo
                                        code={code}
                                        src={t.logo}
                                        className="w-5 h-5 object-contain shrink-0"
                                        fallbackClassName="w-5 h-5 rounded-full text-[8px] text-white font-bold shrink-0"
                                        fallbackStyle={{ backgroundColor: TEAM_COLORS[String(code).toLowerCase()] || '#475569' }}
                                    />
                                    <div className="min-w-0">
                                        <p className="font-bold text-slate-900 truncate">{t.code || t.name}</p>
                                        <p className="text-[10px] text-slate-500 tabular-nums">
                                            {t.squadSize ?? 0}/{maxSquad} · OS {t.overseasCount ?? 0}/{maxOverseas}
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
        <div className="max-w-7xl mx-auto pb-32 md:pb-6 space-y-2.5 overflow-x-hidden">
            {/* Compact Sold Modal */}
            {showSoldPopup && soldPopupData && (
                <div
                    className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
                    onClick={() => setShowSoldPopup(false)}
                >
                    <div
                        className={cn(
                            'bg-white rounded-2xl p-5 flex flex-col items-center max-w-sm w-full relative overflow-hidden animate-sold-popup',
                            soldPopupData.price >= 10 ? 'border-4 border-yellow-400 shadow-2xl' : 'shadow-2xl'
                        )}
                    >
                        <div className="text-center space-y-2 w-full">
                            <span className="inline-block px-3 py-0.5 rounded-full bg-red-600 text-white text-[10px] font-black uppercase tracking-widest">
                                SOLD!
                            </span>
                            <h3 className="text-xl font-black text-slate-900 truncate">{soldPopupData.player.name}</h3>
                            <p
                                className="text-lg font-black"
                                style={{ color: TEAM_COLORS[soldPopupData.soldTo?.id?.toLowerCase()] || '#059669' }}
                            >
                                {soldPopupData.soldTo.name || soldPopupData.soldTo.id}
                            </p>
                            <div className="bg-emerald-50 border border-emerald-200 text-emerald-700 font-black text-2xl py-2 rounded-xl tabular-nums">
                                {formatPrice(soldPopupData.price)}
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Toasts */}
            <div className="fixed top-16 right-3 z-50 flex flex-col gap-1.5 pointer-events-none max-w-[88vw] sm:max-w-xs">
                {toasts.map((t) => (
                    <div
                        key={t.id}
                        className={cn(
                            'pointer-events-auto px-3 py-2 rounded-xl shadow-lg text-white font-semibold text-xs flex items-center gap-1.5',
                            t.type === 'error' ? 'bg-red-600' : t.type === 'success' ? 'bg-emerald-600' : 'bg-slate-900'
                        )}
                    >
                        {t.type === 'error' && <AlertCircle size={14} className="shrink-0" />}
                        <span className="min-w-0 break-words">{t.msg}</span>
                    </div>
                ))}
            </div>

            {/* Compact Status + Franchise Summary Strip */}
            <div className="bg-white rounded-2xl border border-slate-200 px-3 py-2 shadow-sm flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    {!isConnected ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-bold">
                            <WifiOff size={12} /> Reconnecting
                        </span>
                    ) : (
                        <span
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 text-[11px] font-bold"
                            title={clockCalibrated ? 'Clock calibrated with server' : 'Calibrating clock'}
                        >
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                            Live
                        </span>
                    )}
                    {setState?.currentSetNumber != null && (
                        <span className="px-2 py-0.5 rounded-full bg-slate-900 text-white text-[11px] font-bold truncate max-w-[160px]">
                            Set {setState.currentSetNumber}: {setState.currentSetName}
                        </span>
                    )}
                    {auctionState?.isReadOnly && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-50 text-red-700 text-[11px] font-bold">
                            <ShieldAlert size={12} /> Read-Only
                        </span>
                    )}
                    {isPaused && (
                        <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-bold">
                            PAUSED
                        </span>
                    )}
                </div>

                {!isSpectator && myTeam && (
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <div className="flex items-center gap-1 font-bold text-slate-900">
                            <TeamLogo
                                team={myTeam}
                                className="w-4 h-4 object-contain"
                                fallbackClassName="w-4 h-4 rounded-full text-[8px] text-white"
                                fallbackStyle={{ backgroundColor: myColor }}
                            />
                            <span>{myTeam.code || myTeam.id}</span>
                        </div>
                        <span className="text-slate-600 tabular-nums">
                            <strong className={myBudget < 5 ? 'text-red-600' : 'text-emerald-700'}>{formatPrice(myBudget)}</strong>
                        </span>
                        <span className="text-slate-500 tabular-nums">
                            {myTeam.squadSize ?? 0}/{maxSquad} · OS {myTeam.overseasCount ?? 0}/{maxOverseas}
                        </span>
                        {myTeam.remainingRtmCards != null && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 font-bold tabular-nums">
                                RTM {myTeam.remainingRtmCards}
                            </span>
                        )}
                        <button
                            type="button"
                            onClick={handleRefresh}
                            className="p-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600"
                            title="Sync live auction & clock"
                            aria-label="Sync live auction and clock"
                        >
                            <RefreshCw size={13} />
                        </button>
                    </div>
                )}
            </div>

            {isTransition && (
                <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-bold text-emerald-900 truncate">
                        {setState?.lastResult?.playerName
                            ? `${setState.lastResult.playerName} — ${
                                  setState.lastResult.outcome === 'SOLD'
                                      ? `SOLD → ${setState.lastResult.winningTeamCode} (${formatPrice(setState.lastResult.finalPrice)})`
                                      : 'UNSOLD'
                              }`
                            : 'Preparing next player...'}
                    </div>
                    <SetTransitionBadge
                        status={setState.status}
                        transitionEndsAt={setState.transitionEndsAt}
                        remainingTransitionTime={setState.remainingTransitionTime}
                        durationSeconds={setState.transitionDurationSeconds ?? auctionState?.transitionDurationSeconds ?? 5}
                    />
                </div>
            )}

            {/* Compact Decision-Focused Grid (Fits 1366x768 & 320-440px Mobile Above the Fold) */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
                <div className="lg:col-span-8 space-y-3 min-w-0">
                    {/* Hero Player Card */}
                    <div
                        className={cn(
                            'bg-white rounded-2xl p-3 sm:p-4 lg:p-5 shadow-sm border relative overflow-hidden transition-colors',
                            isSold ? 'border-emerald-300' : isUnsold ? 'border-slate-300' : 'border-slate-200'
                        )}
                    >
                        {/* Clean Non-Blurred Result Header Strip when SOLD or UNSOLD */}
                        {(isSold || isUnsold) && (
                            <div
                                className={cn(
                                    'mb-2.5 px-3 py-1.5 rounded-xl border flex flex-wrap items-center justify-between gap-2 text-xs font-black',
                                    isSold
                                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                        : 'bg-slate-100 border-slate-300 text-slate-700'
                                )}
                            >
                                <span className="uppercase tracking-wider">
                                    {isSold ? 'SOLD' : 'UNSOLD'}
                                </span>
                                {isSold && highestBidder ? (
                                    <span className="inline-flex items-center gap-1.5 tabular-nums">
                                        <TeamLogo
                                            team={highestBidder}
                                            className="w-4 h-4 object-contain"
                                            fallbackClassName="w-4 h-4 rounded-full text-[8px] text-white"
                                        />
                                        <span>{highestBidder.name || highestBidder.id} · {formatPrice(currentBid)}</span>
                                    </span>
                                ) : (
                                    <span className="text-[11px] font-semibold">No winning bid</span>
                                )}
                            </div>
                        )}

                        {/* Compact Horizontal Hero on Mobile, Spacious Prominent Portrait on Desktop */}
                        <div className="flex flex-row gap-3 sm:gap-4 lg:gap-5 items-start">
                            <div className="w-20 h-20 sm:w-28 sm:h-28 lg:w-36 lg:h-36 rounded-2xl bg-slate-100 border border-slate-200 shadow-sm flex items-center justify-center relative shrink-0 overflow-hidden">
                                {currentPlayer.image ? (
                                    <img src={currentPlayer.image} alt={currentPlayer.name} className="w-full h-full object-cover" />
                                ) : (
                                    <User size={40} className="text-slate-400" />
                                )}
                                <div className="absolute bottom-1 inset-x-1 text-center px-1.5 py-0.5 bg-slate-900/90 text-white text-[9px] font-bold rounded-full uppercase truncate">
                                    {currentPlayer.role}
                                </div>
                            </div>

                            <div className="flex-1 min-w-0 space-y-2">
                                <div>
                                    <div className="flex flex-wrap items-center gap-1.5 mb-0.5">
                                        {currentPlayer.srNo != null && (
                                            <span className="text-[11px] font-bold text-slate-400 tabular-nums">#{currentPlayer.srNo}</span>
                                        )}
                                        <span className="px-2 py-0.5 rounded-full bg-purple-100 text-purple-700 text-[10px] font-bold uppercase">
                                            {PLAYER_SETS[currentPlayer.set] || `Set ${currentPlayer.set}`}
                                        </span>
                                        {battingLabel && (
                                            <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-bold uppercase">
                                                {battingLabel}
                                            </span>
                                        )}
                                    </div>
                                    <h1 className="text-lg sm:text-2xl lg:text-3xl font-black text-slate-900 tracking-tight leading-tight break-words">
                                        {currentPlayer.name}
                                    </h1>
                                    <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-semibold text-slate-500">
                                        <span className="inline-flex items-center gap-1">
                                            {currentPlayer.country || 'Unknown'}
                                            {isPlayerOverseas && <Plane size={12} className="text-blue-500" />}
                                        </span>
                                        <span className="text-slate-300">·</span>
                                        <span className="tabular-nums">Base {formatPrice(currentPlayer.basePrice)}</span>
                                    </div>
                                </div>

                                {/* Desktop Bid + Leader strip inside hero for fast scanning */}
                                <div className="hidden sm:flex items-center justify-between gap-3 p-3 bg-slate-50 rounded-xl border border-slate-200">
                                    <div className="min-w-0">
                                        <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                                            {isSold ? 'Final Price' : 'Current Bid'}
                                        </p>
                                        <p className="text-2xl lg:text-3xl font-black text-slate-900 tabular-nums leading-tight">
                                            {formatPrice(currentBid)}
                                        </p>
                                    </div>
                                    <div className="text-right min-w-0">
                                        {highestBidder ? (
                                            <>
                                                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                                                    {isSold ? 'Won By' : 'Leading'}
                                                </p>
                                                <div className="flex items-center justify-end gap-1.5">
                                                    <TeamLogo
                                                        team={highestBidder}
                                                        className="w-6 h-6 object-contain shrink-0"
                                                        fallbackClassName="w-6 h-6 rounded-full text-[8px] text-white font-bold shrink-0"
                                                        fallbackStyle={{
                                                            backgroundColor: TEAM_COLORS[highestBidder.id?.toLowerCase()] || '#475569'
                                                        }}
                                                    />
                                                    <span
                                                        className="text-sm lg:text-lg font-black truncate"
                                                        style={{ color: TEAM_COLORS[highestBidder.id?.toLowerCase()] || '#0f172a' }}
                                                    >
                                                        {highestBidder.name || highestBidder.id}
                                                    </span>
                                                </div>
                                            </>
                                        ) : (
                                            <span className="text-slate-400 font-bold text-xs px-2.5 py-1 bg-slate-200/70 rounded-lg">
                                                No Bids
                                            </span>
                                        )}
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* Mobile Bid + Leader Row (Full Width, Ultra-Readable at 320-440px) */}
                        <div className="sm:hidden mt-2.5 p-2.5 bg-slate-50 rounded-xl border border-slate-200 flex items-center justify-between gap-2">
                            <div className="min-w-0">
                                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider leading-none">
                                    {isSold ? 'Final Price' : 'Current Bid'}
                                </p>
                                <p className="text-2xl font-black text-slate-900 tabular-nums leading-tight mt-0.5">
                                    {formatPrice(currentBid)}
                                </p>
                            </div>
                            <div className="text-right min-w-0">
                                {highestBidder ? (
                                    <>
                                        <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider leading-none">
                                            {isSold ? 'Won By' : 'Leading'}
                                        </p>
                                        <div className="flex items-center justify-end gap-1 mt-0.5">
                                            <TeamLogo
                                                team={highestBidder}
                                                className="w-5 h-5 object-contain shrink-0"
                                                fallbackClassName="w-5 h-5 rounded-full text-[8px] text-white font-bold shrink-0"
                                                fallbackStyle={{
                                                    backgroundColor: TEAM_COLORS[highestBidder.id?.toLowerCase()] || '#475569'
                                                }}
                                            />
                                            <span
                                                className="text-sm font-black truncate max-w-[130px]"
                                                style={{ color: TEAM_COLORS[highestBidder.id?.toLowerCase()] || '#0f172a' }}
                                            >
                                                {highestBidder.code || highestBidder.id}
                                            </span>
                                        </div>
                                    </>
                                ) : (
                                    <span className="text-slate-500 font-bold text-xs px-2 py-1 bg-slate-200/70 rounded-lg">
                                        No Bids
                                    </span>
                                )}
                            </div>
                        </div>

                        <div className="mt-2.5">
                            <PreviousFantasyTeamCard player={currentPlayer} compact />
                        </div>
                    </div>

                    {/* Desktop Bidding & Calibrated Progress Timer Row (Fixed Heights = Zero Layout Shift) */}
                    <div className="hidden lg:grid grid-cols-12 gap-3 items-stretch">
                        <div className="col-span-8 bg-white rounded-2xl px-4 py-3 shadow-sm border border-slate-200 min-h-[134px] flex flex-col justify-center gap-1.5">
                            {isSpectator ? (
                                <div className="text-center py-2 text-xs font-semibold text-slate-500">
                                    Spectator Mode — Live bidding is disabled.
                                </div>
                            ) : isSold || isUnsold ? (
                                <div className="py-2 text-center space-y-1">
                                    <p className="text-sm font-black text-slate-900">
                                        {isSold
                                            ? `Sold to ${highestBidder?.name || highestBidder?.id || 'winner'} for ${formatAuctionPrice(currentBid)}`
                                            : 'Player went UNSOLD'}
                                    </p>
                                    <p className="text-xs text-slate-500">
                                        {isTransition
                                            ? 'Preparing the next player automatically...'
                                            : 'Waiting for the next player.'}
                                    </p>
                                </div>
                            ) : isMyBid ? (
                                <div className="rounded-xl bg-emerald-50 border-2 border-emerald-300 px-4 h-[56px] flex items-center justify-between gap-2">
                                    <div className="min-w-0">
                                        <p className="text-sm font-black text-emerald-800 leading-tight">You&apos;re leading</p>
                                        <p className="text-xs font-medium text-emerald-700 leading-tight">
                                            Highest bid at <strong className="tabular-nums">{formatAuctionPrice(currentBid)}</strong>
                                        </p>
                                    </div>
                                    <span className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-xs font-bold shrink-0">
                                        Highest Bid
                                    </span>
                                </div>
                            ) : (
                                <>
                                    <div className="flex items-center justify-between text-xs gap-2 h-5">
                                        <span className="font-bold text-slate-900 inline-flex items-center gap-2">
                                            Quick Bid
                                            {outbidNotice && (
                                                <span className="px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-800 text-[10px] font-bold leading-none">
                                                    You&apos;ve been outbid
                                                </span>
                                            )}
                                        </span>
                                        <span className="text-slate-500 tabular-nums">
                                            {canBid ? (
                                                <>After bid: <strong className="text-emerald-700">{formatAuctionPrice(Math.max(0, Math.round((myBudget - nextBidValue) * 100) / 100))}</strong></>
                                            ) : (
                                                <>Purse: <strong className={myBudget < 5 ? 'text-red-600' : 'text-emerald-700'}>{formatAuctionPrice(myBudget)}</strong></>
                                            )}
                                        </span>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => handleBid(nextBidValue)}
                                        disabled={!canBid || isBidding}
                                        className={cn(
                                            'w-full h-[56px] rounded-xl flex items-center justify-between px-5 border-2 transition-colors',
                                            !canBid || isBidding
                                                ? 'bg-slate-50 border-slate-200 text-slate-400 cursor-not-allowed'
                                                : 'bg-emerald-600 hover:bg-emerald-700 border-emerald-600 text-white shadow-sm'
                                        )}
                                    >
                                        <span className="text-sm font-bold uppercase tracking-wider">
                                            {isBidding ? 'Placing Bid...' : bidBlockReason || 'Place Bid'}
                                        </span>
                                        {!isTransition && !hasActiveRtm && (
                                            <span className="text-2xl font-black tabular-nums">
                                                ₹{nextBidDetails.value} {nextBidDetails.unit}
                                            </span>
                                        )}
                                    </button>
                                    {/* Reserved feedback slot prevents vertical jump when messages appear/disappear */}
                                    <div className="h-4 flex items-center justify-center">
                                        {bidFeedback && (
                                            <p
                                                role="status"
                                                aria-live="polite"
                                                className={cn(
                                                    'text-xs font-semibold text-center truncate',
                                                    bidFeedback.type === 'pending' && 'text-blue-700',
                                                    bidFeedback.type === 'success' && 'text-emerald-700',
                                                    bidFeedback.type === 'warning' && 'text-amber-700',
                                                    bidFeedback.type === 'error' && 'text-red-600'
                                                )}
                                            >
                                                {bidFeedback.message}
                                            </p>
                                        )}
                                    </div>
                                </>
                            )}
                        </div>

                        <div className="col-span-4 flex">
                            <div className="w-full">
                                {hasActiveRtm ? (
                                    <div className="rounded-2xl p-4 bg-amber-50 border border-amber-300 h-[134px] flex flex-col items-center justify-center text-center gap-1.5">
                                        <p className="text-[10px] font-bold uppercase tracking-widest text-amber-700">
                                            RTM Active
                                        </p>
                                        <span className="text-sm font-black text-amber-900">
                                            Bidding Timer Paused
                                        </span>
                                        <span className="text-[11px] font-medium text-amber-800">
                                            Follow RTM decision window
                                        </span>
                                    </div>
                                ) : isSold || isUnsold ? (
                                    <div className="rounded-2xl p-4 bg-slate-50 border border-slate-200 h-[134px] flex flex-col items-center justify-center text-center gap-2">
                                        <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
                                            {isTransition ? 'Next Player' : 'Round Closed'}
                                        </p>
                                        {isTransition ? (
                                            <SetTransitionBadge
                                                status={setState.status}
                                                transitionEndsAt={setState.transitionEndsAt}
                                                remainingTransitionTime={setState.remainingTransitionTime}
                                                durationSeconds={setState.transitionDurationSeconds ?? auctionState?.transitionDurationSeconds ?? 5}
                                            />
                                        ) : (
                                            <span className="text-sm font-bold text-slate-600">
                                                {isSold ? 'SOLD' : 'UNSOLD'}
                                            </span>
                                        )}
                                    </div>
                                ) : (
                                    <AuctionTimerCard
                                        timerEndsAt={timerEndsAt}
                                        status={status}
                                        remainingTime={auctionState?.remainingTime}
                                        bidDuration={setState?.bidDurationSeconds ?? auctionState?.bidDuration}
                                        timer={timer}
                                        isSold={isSold}
                                    />
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Tablet/Mobile Feed Tabs */}
                    <div className="lg:hidden">{renderFeedPanel()}</div>
                </div>

                {/* Desktop Right Column Feed */}
                <div className="hidden lg:block lg:col-span-4">{renderFeedPanel()}</div>
            </div>

            {/* Compact RTM Modal / Bottom Sheet */}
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

            {/* Mobile & Tablet Sticky Bid Bar (Positioned Above Phase-Aware Bottom Nav on < md) */}
            <div className="lg:hidden fixed left-0 right-0 z-30 bottom-[calc(58px+env(safe-area-inset-bottom))] md:bottom-0 bg-white/95 backdrop-blur-md border-t border-slate-200 px-3 py-2 shadow-lg">
                {outbidNotice && !isMyBid && !isSold && !isUnsold && !hasActiveRtm && (
                    <div className="max-w-2xl mx-auto mb-1.5 flex items-center justify-between px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-300 text-[11px] font-bold text-amber-900">
                        <span>You&apos;ve been outbid</span>
                        <span className="tabular-nums text-amber-800">{formatAuctionPrice(currentBid)}</span>
                    </div>
                )}
                <div className="max-w-2xl mx-auto flex items-center gap-2">
                    {!(isSold || isUnsold || hasActiveRtm) && (
                        <AuctionTimerCard
                            compact
                            timerEndsAt={timerEndsAt}
                            status={status}
                            remainingTime={auctionState?.remainingTime}
                            bidDuration={setState?.bidDurationSeconds ?? auctionState?.bidDuration}
                            timer={timer}
                            isSold={isSold}
                        />
                    )}
                    {isSpectator ? (
                        <div className="flex-1 min-h-[48px] flex items-center justify-center px-3 rounded-xl bg-slate-100 text-slate-600 text-xs font-bold truncate">
                            Spectator · {formatAuctionPrice(currentBid)}
                        </div>
                    ) : hasActiveRtm ? (
                        <div className="flex-1 min-h-[48px] flex items-center justify-center px-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs font-bold truncate">
                            RTM decision in progress...
                        </div>
                    ) : isSold || isUnsold ? (
                        <div className="flex-1 min-h-[48px] flex items-center justify-between gap-2 min-w-0">
                            <span className={cn('text-xs sm:text-sm font-black truncate', isSold ? 'text-emerald-700' : 'text-slate-600')}>
                                {isSold ? `SOLD · ${formatAuctionPrice(currentBid)}` : 'UNSOLD'}
                            </span>
                            {isTransition && (
                                <SetTransitionBadge
                                    status={setState.status}
                                    transitionEndsAt={setState.transitionEndsAt}
                                    remainingTransitionTime={setState.remainingTransitionTime}
                                    durationSeconds={setState.transitionDurationSeconds ?? auctionState?.transitionDurationSeconds ?? 5}
                                />
                            )}
                        </div>
                    ) : isMyBid ? (
                        <div className="flex-1 min-h-[48px] px-3.5 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-800 font-bold text-xs sm:text-sm flex items-center justify-between gap-2">
                            <span className="truncate">You&apos;re leading</span>
                            <span className="font-black text-base tabular-nums shrink-0">{formatAuctionPrice(currentBid)}</span>
                        </div>
                    ) : (
                        <button
                            type="button"
                            onClick={() => handleBid(nextBidValue)}
                            disabled={!canBid || isBidding}
                            className={cn(
                                'flex-1 min-h-[48px] px-3.5 rounded-xl font-bold text-sm flex items-center justify-between gap-2 transition-colors',
                                !canBid || isBidding
                                    ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                                    : 'bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white shadow-sm'
                            )}
                        >
                            <span className="truncate text-left leading-tight">
                                {isBidding ? 'Bidding...' : bidBlockReason || 'Place Bid'}
                                {canBid && (
                                    <span className="block text-[11px] font-medium text-emerald-100 tabular-nums leading-none mt-0.5">
                                        Left: {formatAuctionPrice(Math.max(0, Math.round((myBudget - nextBidValue) * 100) / 100))}
                                    </span>
                                )}
                            </span>
                            {!isTransition && (
                                <span className="text-lg font-black tabular-nums shrink-0">
                                    {formatAuctionPrice(nextBidValue)}
                                </span>
                            )}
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
