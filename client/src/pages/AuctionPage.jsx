import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { Gavel, Clock, Trophy, User, Play, AlertCircle, Plane, RefreshCw, Users, ArrowRight } from 'lucide-react';
import { useSocket } from '../context/SocketContext';
import { useAuth } from '../context/AuthContext';
import { TEAM_COLORS } from '../constants/teamColors';
import { cn } from '../lib/utils';
import { placeBid, getPlayers, getRtmState } from '../services/api';
import { toCr } from '../utils/formatCurrency';
import { PLAYER_SETS } from '../constants/playerSets';
import RtmAuctionPanel from '../components/RtmAuctionPanel';
import TeamLogo from '../components/TeamLogo';
import { decodeJwtPayload } from '../utils/jwt';
import { extractApiError } from '../utils/errorHandling';
import { applyAuctionStatePatch, applyIncrementalBidUpdate } from '../utils/auctionSync';

// Isolated countdown components avoid re-rendering bidHistory & recentSales on every timer tick
const AuctionTimerCard = React.memo(({ timerEndsAt, status, remainingTime, bidDuration, timer, isSold }) => {
    const computeInitial = () => {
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
    };

    const [displayTimer, setDisplayTimer] = useState(computeInitial);

    useEffect(() => {
        if (!timerEndsAt || status !== 'ACTIVE') {
            setDisplayTimer(computeInitial());
            return;
        }
        const updateRemaining = () => {
            const diff = Math.max(0, Math.ceil((new Date(timerEndsAt) - Date.now()) / 1000));
            setDisplayTimer(diff);
            return diff;
        };
        const initialDiff = updateRemaining();
        if (initialDiff <= 0) return;

        const interval = setInterval(() => {
            if (updateRemaining() <= 0) clearInterval(interval);
        }, 200);
        return () => clearInterval(interval);
    }, [timerEndsAt, status, remainingTime, bidDuration, timer]);

    return (
        <div className={cn(
            "rounded-3xl p-6 flex flex-col items-center justify-center transition-colors duration-500",
            displayTimer <= 10 && !isSold ? "bg-red-50 border-2 border-red-100" : "bg-gray-900 text-white"
        )}>
            <h3 className={cn("text-sm font-bold uppercase tracking-widest mb-2", displayTimer <= 10 && !isSold ? "text-red-500" : "text-white/50")}>
                Time Remaining
            </h3>
            <div className="relative">
                <span className={cn(
                    "text-8xl font-black tabular-nums leading-none tracking-tighter",
                    displayTimer <= 10 && !isSold ? "text-red-500" : "text-white"
                )}>
                    {isSold ? 0 : displayTimer}
                </span>
                <span className="text-2xl font-bold absolute top-2 -right-8 opacity-50">s</span>
            </div>
            {displayTimer <= 5 && !isSold && (
                <div className="mt-4 px-4 py-1 bg-red-600 text-white text-xs font-bold rounded-full animate-bounce">
                    CLOSING SOON
                </div>
            )}
        </div>
    );
});

const SetTransitionBadge = React.memo(({ status, transitionEndsAt, remainingTransitionTime }) => {
    const computeRemaining = () => {
        if (status === 'PAUSED_TRANSITION' && remainingTransitionTime != null) {
            return Math.max(0, Math.ceil(Number(remainingTransitionTime) / 1000));
        }
        if (status === 'TRANSITION' && transitionEndsAt) {
            return Math.max(0, Math.ceil((new Date(transitionEndsAt) - Date.now()) / 1000));
        }
        return 0;
    };

    const [seconds, setSeconds] = useState(computeRemaining);

    useEffect(() => {
        if (status === 'PAUSED_TRANSITION' && remainingTransitionTime != null) {
            setSeconds(Math.max(0, Math.ceil(Number(remainingTransitionTime) / 1000)));
            return;
        }
        if (status !== 'TRANSITION' || !transitionEndsAt) {
            setSeconds(0);
            return;
        }
        const updateTransition = () => {
            const diff = Math.max(0, Math.ceil((new Date(transitionEndsAt) - Date.now()) / 1000));
            setSeconds(diff);
            return diff;
        };
        if (updateTransition() <= 0) return;
        const interval = setInterval(() => {
            if (updateTransition() <= 0) clearInterval(interval);
        }, 200);
        return () => clearInterval(interval);
    }, [status, transitionEndsAt, remainingTransitionTime]);

    return (
        <span className="px-3 py-1 rounded-full bg-emerald-600 text-white text-xs font-black tabular-nums">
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
    const { socket } = useSocket();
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

    // Sold Popup State
    const [showSoldPopup, setShowSoldPopup] = useState(false);
    const [soldPopupData, setSoldPopupData] = useState(null);
    const [rtmState, setRtmState] = useState(null);
    const [bidFeedback, setBidFeedback] = useState(null);
    const bidSubmitLockRef = useRef(false);
    const tournamentId = decodeSeasonId();
    const pendingTimeoutsRef = useRef(new Set());

    const scheduleTimeout = useCallback((fn, delay) => {
        const id = setTimeout(() => {
            pendingTimeoutsRef.current.delete(id);
            fn();
        }, delay);
        pendingTimeoutsRef.current.add(id);
        return id;
    }, []);

    useEffect(() => {
        return () => {
            for (const tid of pendingTimeoutsRef.current) {
                clearTimeout(tid);
            }
            pendingTimeoutsRef.current.clear();
        };
    }, []);

    const refreshRtmState = useCallback(async () => {
        if (!tournamentId) return;
        try {
            const res = await getRtmState(tournamentId);
            if (res?.rtmState) setRtmState(res.rtmState);
        } catch {
            // Season 1 tournaments return 400 ("only available on Season 2+"); ignore cleanly
        }
    }, [tournamentId]);

    // Initial Fetch for Recent Deals & Pending RTM
    useEffect(() => {
        let cancelled = false;
        const fetchRecent = async () => {
            try {
                const soldPlayers = await getPlayers({ status: 'SOLD' }, tournamentId);
                if (!cancelled && Array.isArray(soldPlayers)) {
                    setRecentSales([...soldPlayers].reverse());
                }
            } catch (err) {
                if (!cancelled) console.error("Failed to fetch recent sales", err);
            }
        };
        fetchRecent();
        refreshRtmState();
        return () => { cancelled = true; };
    }, [tournamentId, refreshRtmState]);

    useEffect(() => {
        if (user) {
            setMyTeam(prev => prev || user);
        }
    }, [user]);

    // ... (Audio Context remains same)
    const audioContextRef = useRef(null);
    const playBeep = useCallback(() => {
        // ... (Audio Logic)
        try {
            if (!audioContextRef.current) audioContextRef.current = new (window.AudioContext || window.webkitAudioContext)();
            const ctx = audioContextRef.current;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.frequency.value = 800;
            gain.gain.value = 0.1;
            osc.start();
            scheduleTimeout(() => osc.stop(), 100);
        } catch (e) {
            console.error(e);
        }
    }, [scheduleTimeout]);

    const addToast = useCallback((msg, type = 'info') => {
        const id = `${Date.now()}-${Math.random()}`;
        setToasts(prev => [...prev, { id, msg, type }]);
        scheduleTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), 4000);
    }, [scheduleTimeout]);

    const [timerEndsAt, setTimerEndsAt] = useState(null);

    // Phase 4: Perfect Sync (Socket Listening)
    useEffect(() => {
        if (socket) {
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
                setAuctionState(prev => applyAuctionStatePatch(prev, newState));
                if (newState.rtmState) {
                    setRtmState(newState.rtmState);
                }
                setTimerEndsAt(newState.timerEndsAt || null);

                // Update My Team Stats from the 'teams' array in state
                if (user && newState.teams) {
                    const updatedMe = newState.teams.find(t => t.id === user.id || t.id === user.code);
                    if (updatedMe) setMyTeam(updatedMe);
                }
            };

            const handleBidUpdate = (bidUpdate) => {
                if (!isMatchingSeason(bidUpdate)) return;
                let syncNeeded = false;
                setAuctionState(prev => {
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

            // 1. Initial Sync & Lightweight / Full State Updates
            socket.on('auction:sync', handleStateUpdate);
            socket.on('auction:state', handleStateUpdate);
            socket.on('auction:bid_update', handleBidUpdate);

            // 2. New Player (Animation Trigger but use State for Data)
            const handleAuctionStart = (data) => {
                if (!isMatchingSeason(data)) return;
                addToast(`New Player on Block: ${data.currentPlayer?.name}`, 'info');
            };
            socket.on('auctionStart', handleAuctionStart);

            // 3. Bid Placed (Sound Only)
            const handleBidPlaced = (data) => {
                if (!isMatchingSeason(data)) return;
                playBeep();
            };
            socket.on('bidPlaced', handleBidPlaced);

            // 4. Sold (Toast & Update Feed)
            const handlePlayerSold = (data) => {
                if (!isMatchingSeason(data)) return;
                const { player, soldTo, price } = data;
                if (soldTo) {
                    addToast(`SOLD! ${player.name} to ${soldTo.name} for ₹${price} Cr`, 'success');

                    // Trigger Full-Screen 3s Popup
                    setSoldPopupData({ player, soldTo, price });
                    setShowSoldPopup(true);
                    scheduleTimeout(() => {
                        setShowSoldPopup(false);
                    }, 3000);

                    // Add to recent sales feed
                    setRecentSales(prev => [{
                        ...player,
                        soldPrice: price,
                        soldToTeam: soldTo.id
                    }, ...prev]);
                } else {
                    addToast(`${player.name} remains UNSOLD`, 'error');
                }
            };
            socket.on('playerSold', handlePlayerSold);

            const handleError = (msg) => addToast(msg, 'error');
            socket.on('error', handleError);

            const handleRtmOpportunity = (data) => {
                if (!isMatchingSeason(data)) return;
                setRtmState({ ...data.rtmState, player: data.player });
                addToast(`RTM Opportunity opened for ${data.player?.name || 'player'}!`, 'info');
            };
            const handleRtmTransition = (data) => {
                if (!isMatchingSeason(data)) return;
                if (data?.rtmState) setRtmState(prev => ({ ...prev, ...data.rtmState }));
                else refreshRtmState();
            };
            const handleRtmCompleted = (data) => {
                if (!isMatchingSeason(data)) return;
                setRtmState(data?.auctionState?.rtmState || {
                    active: false,
                    phase: 'COMPLETED',
                    winnerTeamCode: data?.winningTeam?.id,
                    finalPrice: data?.finalPrice,
                    rtmCardConsumed: data?.rtmCardConsumed,
                    player: data?.player
                });
                socket.emit('auction:request_sync');
            };

            const handleSetCompleted = (data) => {
                if (!isMatchingSeason(data)) return;
                const s = data?.setState;
                if (s?.currentSetName) {
                    addToast(`Set ${s.currentSetNumber} (${s.currentSetName}) completed!`, 'info');
                }
            };

            socket.on('rtm:opportunity', handleRtmOpportunity);
            socket.on('rtm:former_decision_1', handleRtmTransition);
            socket.on('rtm:counter_opportunity', handleRtmTransition);
            socket.on('rtm:counter_submitted', handleRtmTransition);
            socket.on('rtm:former_final_decision', handleRtmTransition);
            socket.on('rtm:completed', handleRtmCompleted);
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
                socket.off('rtm:cards_updated', refreshRtmState);
                socket.off('auction:set_completed', handleSetCompleted);
            };
        }
    }, [socket, user, tournamentId, refreshRtmState, addToast, playBeep, scheduleTimeout]);

    const teamsById = useMemo(() => {
        const m = new Map();
        for (const t of auctionState.teams || []) {
            if (t?.id) m.set(t.id, t);
            if (t?.code) m.set(t.code, t);
        }
        return m;
    }, [auctionState.teams]);

    const soldRecentSales = useMemo(
        () => recentSales.filter(p => p.soldToTeam),
        [recentSales]
    );

    const [isBidding, setIsBidding] = useState(false);

    // Derived Logic
    const { currentPlayer, currentBid, highestBidder, timer, bidHistory, status } = auctionState;
    const isSold = status === 'SOLD';
    const isUnsold = status === 'UNSOLD';

    // Bid Validation
    const isMyBid = highestBidder?.id === myTeam?.id;
    // Rule: Min Increment 0.2 Cr
    // Check if we can afford the NEXT minimum bid (current + 0.2)
    // Logic: If < 2 Cr, increment 0.10 Cr (1000000), else 0.25 Cr (2500000)
    const bidAmount = currentBid || currentPlayer?.basePrice || 0;

    // Logic Phase 1: Opening Bid
    let increment = 0;
    let nextBidValue = 0;

    if (!highestBidder) {
        // First bid is exactly the base price
        nextBidValue = currentPlayer?.basePrice || 0;
        increment = 0;
    } else {
        // Subsequent bids - Dynamic Increments in Crores
        if (bidAmount < 1) {
            increment = 0.05; // 5 Lakhs
        } else if (bidAmount < 2) {
            increment = 0.10; // 10 Lakhs
        } else if (bidAmount < 5) {
            increment = 0.20; // 20 Lakhs
        } else {
            increment = 0.25; // 25 Lakhs
        }

        // Fix floating point errors (e.g., 0.3 + 0.05 = 0.3500000000004)
        nextBidValue = Math.round((bidAmount + increment) * 100) / 100;
    }

    const setState = auctionState?.setState || {};
    const isPaused =
        status === 'PAUSED' ||
        setState?.status === 'PAUSED_BIDDING' ||
        setState?.status === 'PAUSED_TRANSITION';
    const isTransition = setState?.status === 'TRANSITION' || setState?.status === 'PAUSED_TRANSITION';
    const isSetCompleted = setState?.status === 'SET_COMPLETED';

    // Rule: Min Increment Dynamic
    const isSpectator = myTeam?.role === 'spectator';
    const isRtmPending = Boolean(rtmState?.active);
    const canBid = !isSpectator && !isRtmPending && !isPaused && !isTransition && !auctionState?.isReadOnly && !isSold && !isUnsold && !isMyBid && currentPlayer && myTeam?.budget >= nextBidValue;
    const myColor = myTeam ? (TEAM_COLORS[myTeam.id?.toLowerCase()] || '#2563eb') : '#2563eb';

    const handleBid = async (amount) => {
        if (!canBid || isBidding || bidSubmitLockRef.current) return;
        bidSubmitLockRef.current = true;
        setIsBidding(true);
        setBidFeedback({ type: 'pending', message: `Placing ₹${amount} Cr bid...` });
        try {
            // We pass the TOTAL amount + expectedPlayerId/expectedRoundVersion race guards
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
                setAuctionState(prev => applyIncrementalBidUpdate(prev, confirmedPatch).nextState);
                if (response.timerEndsAt) {
                    setTimerEndsAt(response.timerEndsAt);
                }
            }
            setBidFeedback({ type: 'success', message: `Bid placed: ₹${response?.bid ?? amount} Cr` });
            scheduleTimeout(() => {
                setBidFeedback(curr => (curr?.type === 'success' ? null : curr));
            }, 1800);
        } catch (err) {
            const parsed = extractApiError(err, 'Bid failed.');
            const errCode = err?.response?.data?.code;
            if (parsed.isTimeout || parsed.isServerUnavailable) {
                setBidFeedback({
                    type: 'warning',
                    message: 'Connection slow — syncing live auction state before placing another bid.'
                });
                if (socket) socket.emit('auction:request_sync');
            } else {
                setBidFeedback({ type: 'error', message: parsed.message });
                if ((errCode === 'PLAYER_CHANGED' || errCode === 'TIMER_EXPIRED' || errCode === 'ROUND_CHANGED') && socket) {
                    socket.emit('auction:request_sync');
                }
                scheduleTimeout(() => {
                    setBidFeedback(curr => (curr?.type === 'error' ? null : curr));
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
            addToast('Refreshing auction state...', 'info');
        }
    };

    // Helper for specialized formatting (Lakhs vs Crores)
    const formatPrice = (price) => {
        if (!price && price !== 0) return '-';
        if (price < 1) {
            return `₹${Math.round(price * 100)} L`;
        }
        // Limit to max 2 decimal places for Crores
        const formattedCr = Number(price).toLocaleString('en-IN', { maximumFractionDigits: 2 });
        return `₹${formattedCr} Cr`;
    };

    const formatBidAmount = (amount) => {
        if (!amount && amount !== 0) return '-';
        if (amount < 1) {
            return { value: Math.round(amount * 100), unit: 'L' };
        }
        return { value: amount, unit: 'Cr' };
    };

    const nextBidDetails = formatBidAmount(nextBidValue);


    if (isSetCompleted || (!currentPlayer && auctionState?.nextEligibleSet)) {
        const nextSet = auctionState?.nextEligibleSet;
        return (
            <div className="flex flex-col items-center justify-center min-h-[75vh] text-center space-y-6 animate-in fade-in zoom-in duration-500 px-4">
                <div className="p-8 sm:p-10 bg-white rounded-3xl shadow-xl border border-gray-100 max-w-2xl w-full space-y-6">
                    <div className="w-20 h-20 bg-emerald-50 rounded-full flex items-center justify-center mx-auto text-emerald-600">
                        <Trophy size={36} strokeWidth={1.75} />
                    </div>
                    <div>
                        <p className="text-xs font-bold uppercase tracking-widest text-emerald-600 mb-1">
                            {isSetCompleted ? 'Set Finished' : 'Set Progression Ready'}
                        </p>
                        <h2 className="text-2xl sm:text-3xl font-black text-gray-900">
                            {isSetCompleted
                                ? `Set ${setState.currentSetNumber}: ${setState.currentSetName} Completed`
                                : 'Waiting for Next Set'}
                        </h2>
                        <p className="text-gray-500 text-sm mt-2">
                            Waiting for the administrator to start{' '}
                            {nextSet ? `Set ${nextSet.setNumber} (${nextSet.setName})` : 'the next set'}.
                        </p>
                    </div>

                    {isSetCompleted && (
                        <div className="grid grid-cols-3 gap-3 text-left">
                            <div className="p-3.5 rounded-2xl bg-gray-50 border border-gray-100">
                                <p className="text-[10px] font-bold uppercase text-gray-400">Processed</p>
                                <p className="text-xl font-black text-gray-900 tabular-nums">{setState.processedPlayersCount || 0}</p>
                            </div>
                            <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-100">
                                <p className="text-[10px] font-bold uppercase text-emerald-600">Sold</p>
                                <p className="text-xl font-black text-emerald-700 tabular-nums">{setState.soldCount || 0}</p>
                            </div>
                            <div className="p-3.5 rounded-2xl bg-red-50 border border-red-100">
                                <p className="text-[10px] font-bold uppercase text-red-500">Unsold</p>
                                <p className="text-xl font-black text-red-600 tabular-nums">{setState.unsoldCount || 0}</p>
                            </div>
                        </div>
                    )}

                    {Array.isArray(setState.completedResults) && setState.completedResults.length > 0 && (
                        <div className="text-left max-h-48 overflow-y-auto space-y-2 border-t border-gray-100 pt-4">
                            {setState.completedResults.map((res, idx) => (
                                <div key={`${res.playerId}-${idx}`} className="flex items-center justify-between px-3 py-2 rounded-xl bg-gray-50 text-xs">
                                    <span className="font-bold text-gray-800">{res.playerName}</span>
                                    <span className={res.outcome === 'SOLD' ? 'font-black text-emerald-600 tabular-nums' : 'font-bold text-gray-400'}>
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
            <div className="flex flex-col items-center justify-center h-[80vh] text-center space-y-6 animate-in fade-in zoom-in duration-500">
                <div className="p-10 bg-white rounded-3xl shadow-xl border border-gray-100 max-w-lg w-full flex flex-col items-center">
                    <div className="w-24 h-24 bg-blue-50 rounded-full flex items-center justify-center mx-auto mb-6 text-blue-600 animate-pulse">
                        <Trophy size={40} strokeWidth={1.5} />
                    </div>
                    <h2 className="text-3xl font-black text-gray-900 mb-3">Auction Completed</h2>
                    <p className="text-gray-500 text-lg mb-8">It's time to assemble your Playing 11 for the tournament!</p>
                    <Link to="/select-playing-xi" className="inline-flex items-center justify-center gap-3 px-8 py-4 bg-gradient-to-r from-blue-600 to-blue-700 text-white font-bold rounded-2xl shadow-xl hover:shadow-blue-500/30 hover:scale-105 transition-all w-full sm:w-auto">
                        <Users size={24} /> 
                        <span className="text-lg">Make Playing 11</span>
                    </Link>
                </div>
            </div>
        );
    }

    return (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 h-[calc(100vh-140px)] relative">

            {/* Sold Popup Overlay */}
            {showSoldPopup && soldPopupData && (
                <div
                    className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 backdrop-blur-md transition-opacity duration-300"
                    onClick={() => setShowSoldPopup(false)}
                >
                    <div
                        className={cn(
                            "bg-white rounded-3xl p-8 flex flex-col items-center justify-center max-w-md w-full mx-4 overflow-hidden relative animate-sold-popup",
                            soldPopupData.price >= 10 ? "shadow-[0_0_80px_rgba(234,179,8,0.4)] border-4 border-yellow-400" : "shadow-2xl"
                        )}
                    >
                        {/* Dramatic Team Color Background FX */}
                        <div
                            className="absolute inset-0 opacity-10"
                            style={{ backgroundColor: TEAM_COLORS[soldPopupData.soldTo?.id?.toLowerCase()] || '#2563eb' }}
                        />

                        {soldPopupData.price >= 10 && (
                            <div className="absolute inset-0 bg-gradient-to-tr from-yellow-300/10 via-transparent to-yellow-500/10 pointer-events-none mix-blend-overlay"></div>
                        )}

                        <div className="relative z-10 flex flex-col items-center text-center">
                            {soldPopupData.player.set === 0 && (
                                <div className="bg-gradient-to-r from-yellow-400 to-yellow-600 text-yellow-950 font-black text-[10px] px-4 py-1.5 rounded-full uppercase tracking-[0.2em] shadow-lg mb-4 -mt-2 animate-pulse">
                                    ⭐ Marquee Signing ⭐
                                </div>
                            )}
                            {soldPopupData.player.set !== 0 && (
                                <Trophy className={cn("w-16 h-16 mb-4 animate-bounce drop-shadow-lg", soldPopupData.price >= 10 ? "text-yellow-400" : "text-yellow-500")} />
                            )}

                            <h2 className="text-5xl font-black text-gray-900 mb-2 uppercase tracking-wider">SOLD!</h2>

                            <div className={cn(
                                "w-32 h-32 rounded-2xl bg-gray-100 mt-4 mb-2 overflow-hidden border-4 shadow-lg",
                                soldPopupData.price >= 10 ? "border-yellow-400" : "border-white"
                            )}>
                                {soldPopupData.player.image ? (
                                    <img src={soldPopupData.player.image} alt={soldPopupData.player.name} className="w-full h-full object-cover" />
                                ) : (
                                    <User className="w-full h-full text-gray-400 p-4" />
                                )}
                            </div>

                            <h3 className="text-3xl font-black text-gray-800 mt-2">{soldPopupData.player.name}</h3>
                            <p className="text-gray-500 uppercase font-black tracking-widest text-sm mt-1 mb-6">{soldPopupData.player.role}</p>

                            <div
                                className="w-full bg-white rounded-2xl p-5 border-2 flex flex-col items-center shadow-inner"
                                style={{ borderColor: TEAM_COLORS[soldPopupData.soldTo?.id?.toLowerCase()] || '#2563eb' }}
                            >
                                <p className="text-xs text-gray-400 font-bold uppercase mb-1 tracking-widest">To Team</p>
                                <span
                                    className="text-2xl font-black mb-3"
                                    style={{ color: TEAM_COLORS[soldPopupData.soldTo?.id?.toLowerCase()] || '#2563eb' }}
                                >
                                    {soldPopupData.soldTo.name || soldPopupData.soldTo.id}
                                </span>

                                <div className="bg-green-50 border border-green-200 text-green-700 font-black text-4xl px-8 py-3 rounded-xl w-full text-center shadow-sm">
                                    {formatPrice(soldPopupData.price)}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* TOASTS */}
            <div className="fixed top-24 right-6 z-50 flex flex-col gap-3 pointer-events-none">
                {toasts.map(t => (
                    <div key={t.id} className={cn(
                        "pointer-events-auto px-6 py-3 rounded-xl shadow-2xl text-white font-bold text-sm tracking-wide animate-in slide-in-from-right-10 fade-in duration-300 flex items-center gap-3",
                        t.type === 'error' ? "bg-red-600" : t.type === 'success' ? "bg-green-600" : "bg-gray-900"
                    )}>
                        {t.type === 'error' && <AlertCircle size={18} />}
                        {t.msg}
                    </div>
                ))}
            </div>




            {/* LEFT: PLAYER & BIDDING (8 Cols) */}
            <div className="lg:col-span-8 flex flex-col gap-6 h-full overflow-y-auto pr-2 custom-scrollbar">

                {/* Set Progress, Pause & Result Transition Banners */}
                {(setState?.currentSetNumber != null || isPaused || isTransition) && (
                    <div className="bg-white rounded-2xl p-4 shadow-sm border border-gray-100 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                                {setState?.currentSetNumber != null && (
                                    <span className="px-3 py-1 rounded-full bg-gray-900 text-white text-xs font-bold">
                                        Set {setState.currentSetNumber}: {setState.currentSetName}
                                    </span>
                                )}
                                <span className={cn(
                                    "px-2.5 py-1 rounded-full text-[11px] font-bold uppercase",
                                    auctionState?.automationMode === 'AUTO_SET' ? "bg-emerald-100 text-emerald-700" : "bg-blue-100 text-blue-700"
                                )}>
                                    {auctionState?.automationMode === 'AUTO_SET' ? 'Automatic Set' : 'Manual Mode'}
                                </span>
                                {isPaused && (
                                    <span className="px-3 py-1 rounded-full bg-amber-100 text-amber-800 text-xs font-bold animate-pulse">
                                        AUCTION PAUSED
                                    </span>
                                )}
                            </div>

                            {setState?.totalPlayersInSet > 0 && (
                                <span className="text-xs font-bold text-gray-500 tabular-nums">
                                    {setState.processedPlayersCount || 0}/{setState.totalPlayersInSet} Done · Sold {setState.soldCount || 0} · Unsold {setState.unsoldCount || 0} · Left {setState.remainingPlayersCount || 0}
                                </span>
                            )}
                        </div>

                        {setState?.totalPlayersInSet > 0 && (
                            <div className="h-2 rounded-full bg-gray-100 overflow-hidden">
                                <div
                                    className="h-full bg-emerald-500 transition-all duration-300"
                                    style={{
                                        width: `${Math.min(100, Math.round(((setState.processedPlayersCount || 0) / setState.totalPlayersInSet) * 100))}%`
                                    }}
                                />
                            </div>
                        )}

                        {isTransition && setState?.lastResult?.playerName && (
                            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 flex flex-wrap items-center justify-between gap-2">
                                <div className="text-xs font-bold text-emerald-900">
                                    {setState.lastResult.playerName} —{' '}
                                    {setState.lastResult.outcome === 'SOLD'
                                        ? `SOLD to ${setState.lastResult.winningTeamName || setState.lastResult.winningTeamCode} for ${formatPrice(setState.lastResult.finalPrice)}`
                                        : 'UNSOLD'}
                                </div>
                                <SetTransitionBadge
                                    status={setState.status}
                                    transitionEndsAt={setState.transitionEndsAt}
                                    remainingTransitionTime={setState.remainingTransitionTime}
                                />
                            </div>
                        )}
                    </div>
                )}

                {/* Main Card */}
                <div className="bg-white rounded-[2rem] p-8 shadow-sm border border-gray-100 relative overflow-hidden flex-shrink-0">
                    {/* Background Ambience */}
                    <div className="absolute top-0 right-0 w-96 h-96 bg-gray-50 rounded-full -translate-y-1/2 translate-x-1/2 -z-0"></div>

                    <div className="flex flex-col md:flex-row gap-8 items-center md:items-start relative z-10">
                        {/* Player Avatar */}
                        <div className="w-48 h-48 rounded-full bg-gradient-to-br from-slate-100 to-slate-200 border-8 border-white shadow-2xl flex items-center justify-center relative shrink-0 overflow-hidden">
                            {currentPlayer.image ? (
                                <img src={currentPlayer.image} alt={currentPlayer.name} className="w-full h-full object-cover" />
                            ) : (
                                <User size={80} className="text-slate-400" />
                            )}
                            <div className="absolute bottom-2 px-3 py-1 bg-black text-white text-[10px] font-bold rounded-full uppercase tracking-wider shadow-lg">
                                {currentPlayer.role}
                            </div>
                        </div>

                        {/* Player Info */}
                        <div className="flex-1 text-center md:text-left space-y-4">
                            <div>
                                <h1 className="text-5xl font-black text-gray-900 tracking-tight leading-none mb-2">
                                    <span className="text-gray-300 mr-3 text-3xl font-bold">#{currentPlayer.srNo}</span>
                                    {currentPlayer.name}
                                </h1>
                                <div className="flex items-center justify-center md:justify-start gap-3">
                                    <span className="text-xl font-bold text-gray-400 uppercase tracking-widest flex items-center gap-2">
                                        {currentPlayer.country}
                                        {currentPlayer.isOverseas && <Plane size={20} className="text-blue-500" />}
                                    </span>
                                    <span className="w-1.5 h-1.5 rounded-full bg-gray-300"></span>
                                    <span className="text-xl font-bold text-gray-500">Base: {formatPrice(currentPlayer.basePrice)}</span>
                                    <span className="w-1.5 h-1.5 rounded-full bg-gray-300"></span>
                                    <span className="px-3 py-1 rounded-full bg-purple-100 text-purple-700 text-sm font-bold uppercase tracking-wide">
                                        {PLAYER_SETS[currentPlayer.set] || `Set ${currentPlayer.set}`}
                                    </span>
                                    {currentPlayer.battingPositionGroup != null && (
                                        <span className="px-3 py-1 rounded-full bg-amber-100 text-amber-700 text-sm font-bold uppercase tracking-wide">
                                            {[null,'Opener','Middle Order','Lower Middle','Tail'][currentPlayer.battingPositionGroup] || `Grp ${currentPlayer.battingPositionGroup}`}
                                        </span>
                                    )}
                                </div>
                            </div>

                            {/* Current Bid Display */}
                            <div className="p-6 bg-gray-50 rounded-2xl border border-gray-200 flex items-center justify-between">
                                <div>
                                    <p className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-1">Current Highest Bid</p>
                                    <p className="text-5xl font-black text-gray-900 tabular-nums tracking-tighter">
                                        {formatPrice(currentBid)}
                                    </p>
                                </div>
                                <div className="text-right">
                                    {highestBidder ? (
                                        <>
                                            <p className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-1">Held By</p>
                                            <div className="flex items-center justify-end gap-2">
                                                <TeamLogo
                                                    team={highestBidder}
                                                    className="w-8 h-8 object-contain"
                                                    fallbackClassName="w-4 h-4 rounded-full shadow-sm text-[8px] text-white"
                                                    fallbackStyle={{ backgroundColor: TEAM_COLORS[highestBidder.id?.toLowerCase()] || '#666' }}
                                                />
                                                <span
                                                    className="text-2xl font-black"
                                                    style={{ color: TEAM_COLORS[highestBidder.id?.toLowerCase()] || '#000' }}
                                                >
                                                    {highestBidder.name}
                                                </span>
                                            </div>
                                        </>
                                    ) : (
                                        <span className="text-gray-400 font-bold text-xl px-4 py-2 bg-gray-200/50 rounded-lg">No Bids Yet</span>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Sold Overlay */}
                    {isSold && (
                        <div className="absolute inset-0 z-20 bg-white/60 backdrop-blur-sm flex items-center justify-center">
                            <div className="transform -rotate-12 border-[8px] border-red-600 text-red-600 text-8xl font-black px-16 py-6 rounded-3xl opacity-90 shadow-2xl animate-in zoom-in duration-300">
                                SOLD
                            </div>
                        </div>
                    )}
                    {isUnsold && (
                        <div className="absolute inset-0 z-20 bg-gray-900/10 backdrop-blur-sm flex items-center justify-center">
                            <div className="transform rotate-12 border-[8px] border-gray-600 text-gray-600 text-8xl font-black px-16 py-6 rounded-3xl opacity-90 shadow-2xl bg-white/80 animate-in zoom-in duration-300">
                                UNSOLD
                            </div>
                        </div>
                    )}
                </div>

                {/* RTM Panel (Season 2+ when RTM is active or just completed) */}
                {tournamentId && (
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

                {/* Controls & Timer */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 flex-1 min-h-[200px]">
                    {/* Bidding Controls */}
                    <div className="bg-white rounded-3xl p-6 shadow-sm border border-gray-100 flex flex-col justify-between">
                        {isSpectator ? (
                            <div className="flex-1 flex flex-col items-center justify-center text-center p-4">
                                <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mb-4 text-gray-400">
                                    <User size={32} />
                                </div>
                                <h3 className="text-xl font-black text-gray-800 mb-2">Spectator Mode</h3>
                                <p className="text-sm font-bold text-gray-500 max-w-xs mx-auto">
                                    You are watching the auction live. Bidding features are disabled for spectators.
                                </p>
                            </div>
                        ) : (
                            <>
                                <div className="flex justify-between items-center mb-4">
                                    <h3 className="font-bold text-gray-800">Place Your Bid</h3>

                                    {/* Middle Refresh Button */}
                                    <button
                                        onClick={handleRefresh}
                                        className="p-2 bg-gray-50 rounded-full hover:bg-blue-50 text-gray-400 hover:text-blue-600 transition-colors mx-2"
                                        title="Sync State"
                                    >
                                        <RefreshCw size={16} />
                                    </button>

                                    <div className="text-right flex flex-col items-end">
                                        <span className="text-[10px] font-bold text-gray-400 uppercase">My Budget</span>
                                        <p className={cn("text-lg font-bold tabular-nums leading-none", myTeam?.budget < 5 ? 'text-red-500' : 'text-green-600')}>
                                            {formatPrice(myTeam?.budget || 0)}
                                        </p>
                                    </div>
                                </div>

                                <div className="flex-1 flex flex-col justify-end">
                                    <button
                                        onClick={() => handleBid(nextBidValue)}
                                        disabled={!canBid || isBidding}
                                        className={cn(
                                            "w-full relative overflow-hidden rounded-2xl flex flex-col items-center justify-center py-6 border-2 transition-all duration-150 group active:scale-95 shadow-md",
                                            (!canBid || isBidding)
                                                ? "bg-gray-50 border-gray-100 text-gray-300 cursor-not-allowed"
                                                : "bg-gradient-to-b from-blue-50 to-white border-blue-200 hover:border-blue-500 hover:shadow-xl hover:shadow-blue-500/20"
                                        )}
                                    >
                                        <span className={cn("text-sm font-bold uppercase mb-1 tracking-wider", (!canBid || isBidding) ? "text-gray-300" : "text-gray-500 group-hover:text-blue-600")}>
                                            {isBidding ? 'Placing Bid...' : 'Place Bid'}
                                        </span>
                                        <div className="flex items-baseline gap-2">
                                            <span className={cn("text-4xl font-black", (!canBid || isBidding) ? "text-gray-300" : "text-gray-900")}>
                                                ₹{nextBidDetails.value}
                                            </span>
                                            <span className={cn("text-lg font-bold", (!canBid || isBidding) ? "text-gray-300" : "text-gray-400")}>
                                                {nextBidDetails.unit}
                                            </span>
                                        </div>

                                        {!(!canBid || isBidding) && (
                                            <div
                                                className="absolute bottom-0 left-0 h-1.5 bg-blue-500 transition-all duration-300 w-0 group-hover:w-full"
                                                style={{ backgroundColor: myColor }}
                                            ></div>
                                        )}
                                    </button>
                                </div>
                                {bidFeedback && (
                                    <div
                                        role="status"
                                        aria-live="polite"
                                        className={cn(
                                            "mt-3 px-3 py-1.5 rounded-xl text-center font-semibold text-xs border",
                                            bidFeedback.type === 'pending' && "bg-blue-50 text-blue-700 border-blue-100",
                                            bidFeedback.type === 'success' && "bg-emerald-50 text-emerald-700 border-emerald-200",
                                            bidFeedback.type === 'warning' && "bg-amber-50 text-amber-700 border-amber-200",
                                            bidFeedback.type === 'error' && "bg-red-50 text-red-700 border-red-200"
                                        )}
                                    >
                                        {bidFeedback.message}
                                    </div>
                                )}
                                {isMyBid && !isSold && (
                                    <div className="mt-4 bg-green-50 text-green-700 text-center py-2 rounded-xl font-bold text-sm animate-pulse">
                                        You are the highest bidder!
                                    </div>
                                )}
                            </>
                        )}
                    </div>


                    {/* Timer */}
                    <AuctionTimerCard
                        timerEndsAt={timerEndsAt}
                        status={status}
                        remainingTime={auctionState?.remainingTime}
                        bidDuration={auctionState?.bidDuration}
                        timer={timer}
                        isSold={isSold}
                    />
                </div>
            </div>

            <div className="lg:col-span-4 flex flex-col gap-6 h-full overflow-hidden">
                {/* 1. Bid History (Top Half) */}
                <div className="bg-white rounded-[2rem] shadow-sm border border-gray-100 flex flex-col overflow-hidden h-1/2">
                    <div className="p-4 border-b border-gray-100 bg-gray-50/50 flex items-center justify-between">
                        <h3 className="font-bold text-gray-800 flex items-center gap-2">
                            <Clock size={16} /> Bid History
                        </h3>
                        <span className="text-xs font-bold bg-white border border-gray-200 px-2 py-1 rounded-md text-gray-500">{bidHistory.length} Bids</span>
                    </div>

                    <div className="flex-1 overflow-y-auto p-4 custom-scrollbar space-y-3">
                        {bidHistory.length === 0 ? (
                            <div className="h-full flex flex-col items-center justify-center text-gray-300 space-y-2">
                                <Trophy size={40} />
                                <p className="font-medium">No bids placed yet</p>
                            </div>
                        ) : (
                            bidHistory.map((bid, i) => {
                                const isTop = i === 0;
                                const tColor = TEAM_COLORS[bid.team?.toLowerCase()] || '#666';
                                const teamMeta = teamsById.get(bid.team);
                                return (
                                    <div
                                        key={`${bid.team}-${bid.amount}-${i}`}
                                        className={cn(
                                            "flex items-center gap-3 p-3 rounded-2xl border transition-all duration-300",
                                            isTop ? "bg-white border-blue-100 shadow-md scale-100 z-10" : "bg-gray-50/50 border-transparent opacity-80"
                                        )}
                                    >
                                        <div
                                            className="w-10 h-10 rounded-full flex items-center justify-center text-white font-black text-[10px] shadow-sm shrink-0 bg-white overflow-hidden border border-gray-100 p-1"
                                        >
                                            <TeamLogo
                                                code={bid.team}
                                                src={teamMeta?.logo}
                                                className="w-full h-full object-contain"
                                                fallbackClassName="w-full h-full text-white text-[10px] font-black rounded-full"
                                                fallbackStyle={{ backgroundColor: tColor }}
                                            />
                                        </div>
                                        <div className="flex-1">
                                            <div className="flex items-center justify-between mb-0.5">
                                                <div className="flex items-center gap-1">
                                                    <span
                                                        className="font-bold text-xs"
                                                        style={{ color: tColor }}
                                                    >
                                                        {bid.teamName || bid.team}
                                                    </span>
                                                    {teamMeta?.ownerUsername && (
                                                        <span className="text-[10px] bg-gray-100 text-gray-600 px-1.5 py-0.5 rounded font-bold uppercase tracking-wider">
                                                            @{teamMeta.ownerUsername}
                                                        </span>
                                                    )}
                                                </div>
                                                <span className="text-[10px] font-medium text-gray-400">{bid.time}</span>
                                            </div>
                                            <p className="text-lg font-black text-gray-900 tabular-nums">{formatPrice(bid.amount)}</p>
                                        </div>
                                    </div>
                                );
                            })
                        )}
                    </div>
                </div>

                {/* 2. Recent Deals (Bottom Half) - News Feed */}
                <div className="bg-white rounded-[2rem] shadow-sm border border-gray-100 flex flex-col overflow-hidden h-1/2">
                    <div className="p-4 border-b border-gray-100 bg-gray-50/50 flex items-center justify-between">
                        <h3 className="font-bold text-gray-800 flex items-center gap-2">
                            <Trophy size={16} /> Recent Deals
                        </h3>
                    </div>

                    <div className="flex-1 overflow-y-auto p-4 custom-scrollbar space-y-3">
                        {soldRecentSales.length === 0 ? (
                            <div className="h-full flex flex-col items-center justify-center text-gray-300 space-y-2">
                                <Users size={40} />
                                <p className="font-medium">No players sold yet</p>
                            </div>
                        ) : (
                            soldRecentSales.map((player, i) => {
                                const teamColor = TEAM_COLORS[player.soldToTeam?.toLowerCase()] || '#666';
                                const teamName = teamsById.get(player.soldToTeam)?.name || player.soldToTeam;

                                return (
                                    <div key={player._id || `${player.name}-${i}`} className="flex gap-3 items-center p-3 rounded-xl bg-gray-50 border border-gray-100">
                                        <div className="w-10 h-10 rounded-full bg-white border border-gray-200 overflow-hidden shrink-0">
                                            {player.image ? (
                                                <img src={player.image} alt={player.name} className="w-full h-full object-cover" />
                                            ) : (
                                                <User size={24} className="text-gray-300 m-auto mt-2" />
                                            )}
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            <p className="font-bold text-gray-900 text-sm truncate">{player.name}</p>
                                            <p className="text-xs text-gray-500">
                                                Sold to <span style={{ color: teamColor, fontWeight: 'bold' }}>{teamName}</span>
                                            </p>
                                        </div>
                                        <div className="text-right">
                                            <span className="inline-block bg-green-100 text-green-700 text-xs font-black px-2 py-1 rounded-md">
                                                {formatPrice(player.soldPrice)}
                                            </span>
                                        </div>
                                    </div>
                                );
                            })
                        )}
                    </div>
                </div>
            </div>
        </div >
    );
};

export default AuctionPage;
