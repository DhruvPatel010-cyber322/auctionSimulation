import React, { useState, useEffect, useCallback } from 'react';
import { useSocket } from '../context/SocketContext';
import { useAuth } from '../context/AuthContext';
import {
    Users,
    Wallet,
    Trophy,
    Gavel,
    ArrowRight,
    Plane,
    Check,
    ArrowLeftRight,
    Shield,
    TrendingDown,
    ChevronDown
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { getTeams } from '../services/api';
import { toCr, formatAuctionPrice } from '../utils/formatCurrency';
import { PageErrorState } from '../components/FormFeedback';
import { extractApiError, retryReadOperation } from '../utils/errorHandling';

const DashboardPage = () => {
    const { socket } = useSocket();
    const { user } = useAuth();
    const [stats, setStats] = useState({
        budget: 120,
        totalPurse: 120,
        squadCount: 0,
        overseasCount: 0,
        totalSpent: 0
    });
    const [auctionMeta, setAuctionMeta] = useState({
        currentPlayer: null,
        currentBid: 0,
        highestBidder: null,
        isSold: false,
        status: 'WAITING',
        seasonPhase: 'NOT_STARTED',
        isReadOnly: false,
        nextEligibleSet: null,
        setState: null,
        auctionConfig: {
            defaultPurse: 120,
            maxSquadSize: 25,
            maxOverseas: 8,
            minSquadSize: null
        }
    });
    const [loadError, setLoadError] = useState('');
    const [retrying, setRetrying] = useState(false);

    const teamId = user?.code || user?.teamCode || user?.id;
    const activeSeasonId = user?.seasonId || user?.tournamentId || null;

    const fetchTeamData = useCallback(async () => {
        if (!teamId || user?.role === 'spectator') return;
        setRetrying(true);
        setLoadError('');
        try {
            const teams = await retryReadOperation(() => getTeams(activeSeasonId));
            const myData = (Array.isArray(teams) ? teams : []).find(
                t => String(t.code || t.id || '').toLowerCase() === String(teamId).toLowerCase()
            );
            if (myData) {
                const initialPurse = Number(myData.totalPurse ?? 120);
                const remaining = Number(myData.remainingPurse ?? initialPurse);
                const spent = myData.totalSpent != null ? Number(myData.totalSpent) : Math.max(0, initialPurse - remaining);
                setStats({
                    budget: remaining,
                    totalPurse: initialPurse,
                    squadCount: Number(myData.squadSize ?? 0),
                    overseasCount: Number(myData.overseasCount ?? 0),
                    totalSpent: spent
                });
            }
        } catch (err) {
            console.error('Failed to fetch team data via API', err);
            setLoadError(extractApiError(err, 'Failed to refresh team stats.').message);
        } finally {
            setRetrying(false);
        }
    }, [teamId, user?.role, activeSeasonId]);

    // Fetch authoritative franchise stats via REST immediately without waiting for WebSocket handshake
    useEffect(() => {
        fetchTeamData();
    }, [fetchTeamData]);

    useEffect(() => {
        if (!socket) return;

        if (socket.connected) {
            socket.emit('auction:request_sync');
        }

        const handleUpdate = (state) => {
            if (state?.seasonId && activeSeasonId && String(state.seasonId) !== String(activeSeasonId)) {
                return;
            }
            setAuctionMeta(prev => ({
                ...prev,
                currentPlayer: state.currentPlayer ?? null,
                currentBid: Number(state.currentBid ?? 0),
                highestBidder: state.highestBidder ?? null,
                isSold: Boolean(state.isSold),
                status: state.status || prev.status,
                seasonPhase: state.seasonPhase || prev.seasonPhase,
                isReadOnly: Boolean(state.isReadOnly),
                nextEligibleSet: state.nextEligibleSet !== undefined ? state.nextEligibleSet : prev.nextEligibleSet,
                setState: state.setState || prev.setState,
                auctionConfig: state.auctionConfig ? { ...prev.auctionConfig, ...state.auctionConfig } : prev.auctionConfig
            }));

            if (Array.isArray(state.teams) && teamId) {
                const myData = state.teams.find(
                    t => String(t.code || t.id || '').toLowerCase() === String(teamId).toLowerCase()
                );
                if (myData) {
                    const initialPurse = Number(myData.totalPurse ?? state.auctionConfig?.defaultPurse ?? 120);
                    const remaining = Number(myData.remainingPurse ?? myData.budget ?? initialPurse);
                    const spent = myData.totalSpent != null ? Number(myData.totalSpent) : Math.max(0, initialPurse - remaining);
                    setStats({
                        budget: remaining,
                        totalPurse: initialPurse,
                        squadCount: Number(myData.squadSize ?? myData.squadCount ?? 0),
                        overseasCount: Number(myData.overseasCount ?? 0),
                        totalSpent: spent
                    });
                }
            }
        };

        const handleBidUpdate = (bidUpdate) => {
            if (bidUpdate?.seasonId && activeSeasonId && String(bidUpdate.seasonId) !== String(activeSeasonId)) {
                return;
            }
            setAuctionMeta(prev => ({
                ...prev,
                currentBid: bidUpdate?.currentBid ?? prev.currentBid,
                highestBidder: bidUpdate?.highestBidder !== undefined ? bidUpdate.highestBidder : prev.highestBidder
            }));
        };

        const handleTeamUpdate = (update) => {
            if (update?.seasonId && activeSeasonId && String(update.seasonId) !== String(activeSeasonId)) {
                return;
            }
            if (update.teamCode?.toLowerCase() === String(teamId || '').toLowerCase()) {
                setStats(prev => {
                    const remaining = Number(update.remainingPurse ?? prev.budget);
                    const spent = update.totalSpent != null ? Number(update.totalSpent) : Math.max(0, prev.totalPurse - remaining);
                    return {
                        ...prev,
                        budget: remaining,
                        totalSpent: spent,
                        squadCount: Number(update.squadSize ?? prev.squadCount),
                        overseasCount: Number(update.overseasCount ?? prev.overseasCount)
                    };
                });
            }
        };

        const handleAuctionStart = (data) => {
            if (data?.seasonId && activeSeasonId && String(data.seasonId) !== String(activeSeasonId)) {
                return;
            }
            setAuctionMeta(prev => ({
                ...prev,
                currentPlayer: data.currentPlayer ?? null,
                currentBid: Number(data.currentBid ?? 0),
                isSold: false,
                status: 'ACTIVE'
            }));
        };

        socket.on('auction:sync', handleUpdate);
        socket.on('auction:state', handleUpdate);
        socket.on('auction:bid_update', handleBidUpdate);
        socket.on('team:update', handleTeamUpdate);
        socket.on('auctionStart', handleAuctionStart);

        return () => {
            socket.off('auction:sync', handleUpdate);
            socket.off('auction:state', handleUpdate);
            socket.off('auction:bid_update', handleBidUpdate);
            socket.off('team:update', handleTeamUpdate);
            socket.off('auctionStart', handleAuctionStart);
        };
    }, [socket, teamId, activeSeasonId, fetchTeamData]);

    const maxSquadSize = Number(auctionMeta.auctionConfig?.maxSquadSize || 25);
    const maxOverseas = Number(auctionMeta.auctionConfig?.maxOverseas || 8);
    const minSquadSize =
        auctionMeta.auctionConfig?.minSquadSize != null && auctionMeta.auctionConfig.minSquadSize > 0
            ? Number(auctionMeta.auctionConfig.minSquadSize)
            : null;
    const totalPurse = Number(stats.totalPurse || auctionMeta.auctionConfig?.defaultPurse || 120);
    const pursePercentage = totalPurse > 0 ? Math.max(0, Math.min(100, (stats.budget / totalPurse) * 100)) : 0;

    const isAuctionPhase =
        !auctionMeta.isReadOnly &&
        (auctionMeta.seasonPhase === 'AUCTION_STARTED' ||
            Boolean(auctionMeta.currentPlayer && ['ACTIVE', 'PAUSED'].includes(auctionMeta.status)));
    const isRetentionPhase = !auctionMeta.isReadOnly && auctionMeta.seasonPhase === 'RETENTION_STARTED';

    const shortcuts = isRetentionPhase
        ? [
              { to: '/retention', label: 'Retention', icon: Shield, tone: 'bg-blue-50 text-blue-600' },
              { to: '/teams', label: 'Teams', icon: Users, tone: 'bg-emerald-50 text-emerald-600' },
              { to: '/players', label: 'Players', icon: Gavel, tone: 'bg-indigo-50 text-indigo-600' },
              { to: '/points-table', label: 'Points', icon: Trophy, tone: 'bg-amber-50 text-amber-600' }
          ]
        : isAuctionPhase
        ? [
              { to: '/players', label: 'Players', icon: Users, tone: 'bg-indigo-50 text-indigo-600' },
              { to: '/teams', label: 'Teams', icon: Shield, tone: 'bg-emerald-50 text-emerald-600' },
              { to: '/trade', label: 'Trade', icon: ArrowLeftRight, tone: 'bg-blue-50 text-blue-600' },
              { to: '/select-playing-xi', label: 'Playing XI', icon: Check, tone: 'bg-amber-50 text-amber-600' }
          ]
        : [
              { to: '/select-playing-xi', label: 'Playing XI', icon: Check, tone: 'bg-blue-50 text-blue-600' },
              { to: '/points-table', label: 'Points Table', icon: Trophy, tone: 'bg-amber-50 text-amber-600' },
              { to: '/trade', label: 'Trade', icon: ArrowLeftRight, tone: 'bg-emerald-50 text-emerald-600' },
              { to: '/teams', label: 'Teams', icon: Users, tone: 'bg-indigo-50 text-indigo-600' }
          ];

    const liveAuctionCard = (
        <div className="bg-gray-900 text-white p-4 sm:p-6 rounded-2xl sm:rounded-3xl shadow-lg relative overflow-hidden">
            <div className="absolute top-0 right-0 w-48 h-48 bg-white/5 rounded-full blur-3xl -translate-y-1/2 translate-x-1/2 pointer-events-none" />
            <div className="relative z-10 flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 mb-1">
                        <span className={`w-2 h-2 rounded-full ${isAuctionPhase ? 'bg-red-500 animate-pulse' : 'bg-gray-500'}`} />
                        <span className="text-[10px] font-bold uppercase tracking-widest text-gray-400">
                            {auctionMeta.isReadOnly ? 'Season Ended' : isAuctionPhase ? 'Live Auction' : 'Auction Room'}
                        </span>
                    </div>
                    <h3 className="text-base sm:text-xl font-black leading-snug break-words">
                        {auctionMeta.currentPlayer ? (
                            <span className="inline-flex items-center gap-1.5 flex-wrap">
                                <span className="text-blue-400">{auctionMeta.currentPlayer.name}</span>
                                {auctionMeta.currentPlayer.isOverseas && <Plane size={15} className="text-blue-300 shrink-0" />}
                            </span>
                        ) : auctionMeta.nextEligibleSet ? (
                            <span className="text-gray-200">Next Set: {auctionMeta.nextEligibleSet.setName}</span>
                        ) : (
                            <span className="text-gray-300">Waiting for next player...</span>
                        )}
                    </h3>
                    {auctionMeta.highestBidder?.name && (
                        <p className="text-xs text-emerald-300 font-semibold mt-1 truncate">
                            Leading: {auctionMeta.highestBidder.id || auctionMeta.highestBidder.name}
                        </p>
                    )}
                </div>

                {auctionMeta.currentPlayer && (
                    <div className="text-right shrink-0">
                        <p className="text-[10px] font-bold text-gray-400 uppercase">Current Bid</p>
                        <p className="text-lg sm:text-2xl font-black tabular-nums whitespace-nowrap">
                            {formatAuctionPrice(auctionMeta.currentBid)}
                        </p>
                    </div>
                )}
            </div>

            <div className="relative z-10 mt-3.5 flex items-center justify-between gap-2 flex-wrap">
                {auctionMeta.nextEligibleSet && auctionMeta.currentPlayer && (
                    <span className="text-[11px] text-gray-400 font-medium truncate">
                        {auctionMeta.nextEligibleSet.setName} · {auctionMeta.nextEligibleSet.availableCount} left
                    </span>
                )}
                <Link
                    to="/auction"
                    className="ml-auto px-4 py-2 bg-white text-gray-900 rounded-xl font-bold text-xs sm:text-sm hover:bg-gray-100 transition-colors inline-flex items-center gap-1.5 shadow"
                >
                    {isAuctionPhase ? 'Join Auction' : 'Open Auction'} <ArrowRight size={15} />
                </Link>
            </div>
        </div>
    );

    return (
        <div className="space-y-4 sm:space-y-5 animate-in fade-in duration-300">
            {/* Compact Header */}
            <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                    <h1 className="text-xl sm:text-3xl font-black text-gray-900 tracking-tight leading-tight">Dashboard</h1>
                    <p className="text-xs sm:text-sm text-gray-500 truncate">
                        {auctionMeta.isReadOnly ? 'Historical read-only season summary.' : 'Live overview of your franchise.'}
                    </p>
                </div>
                {user?.role === 'admin' && (
                    <Link
                        to="/admin"
                        className="shrink-0 px-3 py-1.5 sm:px-4 sm:py-2 bg-red-600 text-white rounded-xl font-bold text-xs sm:text-sm shadow hover:bg-red-700 transition inline-flex items-center gap-1.5"
                    >
                        <Gavel size={14} />
                        Admin
                    </Link>
                )}
            </div>

            {loadError && (
                <PageErrorState
                    title="Could not sync latest team stats"
                    message={loadError}
                    onRetry={fetchTeamData}
                    retrying={retrying}
                />
            )}

            {/* Prioritize Live Auction card during auction phase */}
            {isAuctionPhase && liveAuctionCard}

            {/* Stats Grid: compact 2x2 on mobile */}
            {user?.role === 'spectator' ? (
                <div className="bg-gradient-to-r from-blue-600 to-indigo-700 rounded-2xl sm:rounded-3xl p-5 sm:p-7 text-white shadow-lg flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div>
                        <h2 className="text-xl sm:text-2xl font-black mb-1 flex items-center gap-2">
                            Spectator Mode <Trophy className="text-yellow-400" size={22} />
                        </h2>
                        <p className="text-xs sm:text-sm text-blue-100 max-w-lg">
                            Follow live bidding, franchise squads, and season standings in real time.
                        </p>
                    </div>
                    <Link
                        to="/auction"
                        className="shrink-0 px-5 py-2.5 bg-white text-blue-700 font-bold text-sm rounded-xl shadow inline-flex items-center justify-center gap-2"
                    >
                        Live Auction <ArrowRight size={16} />
                    </Link>
                </div>
            ) : (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
                    {/* Remaining Purse */}
                    <div className="bg-white p-3.5 sm:p-5 rounded-2xl shadow-sm border border-gray-100 flex flex-col justify-between">
                        <div className="flex items-center justify-between gap-1 mb-1">
                            <p className="text-[10px] sm:text-xs font-bold text-gray-400 uppercase tracking-wider truncate">Purse Left</p>
                            <Wallet size={15} className="text-emerald-600 shrink-0" />
                        </div>
                        <p className="text-lg sm:text-2xl lg:text-3xl font-black text-gray-900 tabular-nums whitespace-nowrap">
                            ₹{toCr(stats.budget)} <span className="text-xs sm:text-sm text-gray-400 font-bold">Cr</span>
                        </p>
                        <div className="mt-2">
                            <div className="w-full h-1.5 bg-gray-100 rounded-full overflow-hidden">
                                <div
                                    className="h-full bg-gradient-to-r from-green-500 to-emerald-400 transition-all duration-700"
                                    style={{ width: `${pursePercentage}%` }}
                                />
                            </div>
                        </div>
                    </div>

                    {/* Total Spent */}
                    <div className="bg-white p-3.5 sm:p-5 rounded-2xl shadow-sm border border-gray-100 flex flex-col justify-between">
                        <div className="flex items-center justify-between gap-1 mb-1">
                            <p className="text-[10px] sm:text-xs font-bold text-gray-400 uppercase tracking-wider truncate">Total Spent</p>
                            <TrendingDown size={15} className="text-rose-500 shrink-0" />
                        </div>
                        <p className="text-lg sm:text-2xl lg:text-3xl font-black text-gray-900 tabular-nums whitespace-nowrap">
                            ₹{toCr(stats.totalSpent)} <span className="text-xs sm:text-sm text-gray-400 font-bold">Cr</span>
                        </p>
                        <p className="text-[10px] sm:text-xs font-semibold text-gray-400 mt-1 tabular-nums">
                            of ₹{toCr(totalPurse)} Cr
                        </p>
                    </div>

                    {/* Squad Size */}
                    <div className="bg-white p-3.5 sm:p-5 rounded-2xl shadow-sm border border-gray-100 flex flex-col justify-between">
                        <div className="flex items-center justify-between gap-1 mb-1">
                            <p className="text-[10px] sm:text-xs font-bold text-gray-400 uppercase tracking-wider truncate">Squad Size</p>
                            <Users size={15} className="text-blue-600 shrink-0" />
                        </div>
                        <p className="text-lg sm:text-2xl lg:text-3xl font-black text-gray-900 tabular-nums">
                            {stats.squadCount}<span className="text-xs sm:text-sm text-gray-400 font-bold">/{maxSquadSize}</span>
                        </p>
                        <p className="text-[10px] sm:text-xs font-semibold text-gray-400 mt-1">
                            {minSquadSize ? `Min ${minSquadSize} required` : `${Math.max(0, maxSquadSize - stats.squadCount)} slots open`}
                        </p>
                    </div>

                    {/* Overseas Slots */}
                    <div className="bg-white p-3.5 sm:p-5 rounded-2xl shadow-sm border border-gray-100 flex flex-col justify-between">
                        <div className="flex items-center justify-between gap-1 mb-1">
                            <p className="text-[10px] sm:text-xs font-bold text-gray-400 uppercase tracking-wider truncate">Overseas</p>
                            <Plane size={15} className="text-purple-600 shrink-0" />
                        </div>
                        <p className="text-lg sm:text-2xl lg:text-3xl font-black text-gray-900 tabular-nums">
                            {stats.overseasCount}<span className="text-xs sm:text-sm text-gray-400 font-bold">/{maxOverseas}</span>
                        </p>
                        <p className="text-[10px] sm:text-xs font-semibold text-gray-400 mt-1">
                            {Math.max(0, maxOverseas - stats.overseasCount)} slots left
                        </p>
                    </div>
                </div>
            )}

            {/* Auction card below stats when not currently in active auction phase */}
            {!isAuctionPhase && liveAuctionCard}

            {/* Phase-Relevant Quick Shortcuts */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-4">
                {shortcuts.map((item) => {
                    const Icon = item.icon;
                    return (
                        <Link
                            key={item.to}
                            to={item.to}
                            className="bg-white p-3.5 sm:p-4 rounded-2xl border border-gray-100 shadow-sm hover:shadow-md transition flex items-center sm:flex-col justify-start sm:justify-center gap-2.5 sm:gap-2 group"
                        >
                            <div className={`w-9 h-9 sm:w-11 sm:h-11 rounded-xl flex items-center justify-center shrink-0 ${item.tone}`}>
                                <Icon size={18} />
                            </div>
                            <span className="font-bold text-xs sm:text-sm text-gray-900 truncate">{item.label}</span>
                        </Link>
                    );
                })}
            </div>

            {/* Compact Expandable Rules Section (config-driven) */}
            <details className="bg-white border border-gray-200 rounded-2xl overflow-hidden group">
                <summary className="px-4 py-3 cursor-pointer flex items-center justify-between text-xs sm:text-sm font-bold text-gray-800 select-none hover:bg-gray-50">
                    <span>Season Squad &amp; Purse Rules</span>
                    <ChevronDown size={16} className="text-gray-400 transition-transform group-open:rotate-180" />
                </summary>
                <div className="px-4 pb-3.5 pt-1 text-xs text-gray-600 grid grid-cols-2 sm:grid-cols-4 gap-2 border-t border-gray-100">
                    <div>
                        <span className="text-gray-400 block font-semibold">Purse</span>
                        <strong className="text-gray-900 tabular-nums">₹{toCr(totalPurse)} Cr</strong>
                    </div>
                    <div>
                        <span className="text-gray-400 block font-semibold">Max Squad</span>
                        <strong className="text-gray-900 tabular-nums">{maxSquadSize}</strong>
                    </div>
                    <div>
                        <span className="text-gray-400 block font-semibold">Max Overseas</span>
                        <strong className="text-gray-900 tabular-nums">{maxOverseas}</strong>
                    </div>
                    <div>
                        <span className="text-gray-400 block font-semibold">Min Squad</span>
                        <strong className="text-gray-900 tabular-nums">{minSquadSize ?? 'Not set'}</strong>
                    </div>
                </div>
            </details>
        </div>
    );
};

export default DashboardPage;
