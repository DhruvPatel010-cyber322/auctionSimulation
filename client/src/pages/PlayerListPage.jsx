import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { getPlayers } from '../services/api';
import { useSocket } from '../context/SocketContext';
import { Search, User, Plane, ChevronRight, Award } from 'lucide-react';
import { PLAYER_SETS, SET_ORDER } from '../constants/playerSets';
import { toCr } from '../utils/formatCurrency';
import TeamLogo from '../components/TeamLogo';
import { PageErrorState } from '../components/FormFeedback';
import EmptyState from '../components/admin/EmptyState';
import { extractApiError, retryReadOperation } from '../utils/errorHandling';

const PlayerListPage = () => {
    const { socket } = useSocket();
    const [players, setPlayers] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [search, setSearch] = useState('');
    const [selectedRole, setSelectedRole] = useState('All');
    const [selectedStatus, setSelectedStatus] = useState('All');
    const [expandedSets, setExpandedSets] = useState({});
    const expandedInitializedRef = useRef(false);

    const fetchPlayers = useCallback(async (signalRef = null, { showSpinner = false } = {}) => {
        if (showSpinner) setLoading(true);
        setLoadError('');
        try {
            const data = await retryReadOperation(() => getPlayers());
            if (signalRef?.cancelled) return;
            setPlayers(Array.isArray(data) ? data : []);
        } catch (error) {
            if (!signalRef?.cancelled) {
                console.error('Failed to fetch players', error);
                setLoadError(extractApiError(error, 'Failed to load player catalog.').message);
            }
        } finally {
            if (!signalRef?.cancelled) {
                setLoading(false);
            }
        }
    }, []);

    useEffect(() => {
        const ref = { cancelled: false };
        fetchPlayers(ref, { showSpinner: true });

        const interval = setInterval(() => {
            if (document.visibilityState === 'visible' && !socket?.connected) {
                fetchPlayers(ref);
            }
        }, 60000);
        return () => {
            ref.cancelled = true;
            clearInterval(interval);
        };
    }, [fetchPlayers, socket]);

    useEffect(() => {
        if (!socket) return;
        const ref = { cancelled: false };
        const handleRefresh = () => fetchPlayers(ref);
        socket.on('playerSold', handleRefresh);
        socket.on('trade:completed', handleRefresh);
        return () => {
            ref.cancelled = true;
            socket.off('playerSold', handleRefresh);
            socket.off('trade:completed', handleRefresh);
        };
    }, [socket, fetchPlayers]);

    useEffect(() => {
        if (players.length > 0 && !expandedInitializedRef.current) {
            expandedInitializedRef.current = true;
            const initial = {};
            SET_ORDER.forEach(s => { initial[s] = true; });
            initial.uncategorized = true;
            setExpandedSets(initial);
        }
    }, [players.length]);

    const toggleSet = (setId) => {
        setExpandedSets(prev => ({ ...prev, [setId]: !prev[setId] }));
    };

    const { groupedPlayers } = useMemo(() => {
        const lowerSearch = search.toLowerCase();
        const lowerRole = selectedRole.toLowerCase();
        const filtered = players.filter(p => {
            const matchesSearch = String(p.name || '').toLowerCase().includes(lowerSearch);
            const matchesRole = selectedRole === 'All' || String(p.role || '').toLowerCase() === lowerRole;

            let matchesStatus = true;
            const pStatus = p.status ? String(p.status).toUpperCase() : '';
            if (selectedStatus === 'Sold') matchesStatus = pStatus === 'SOLD';
            if (selectedStatus === 'Unsold') matchesStatus = pStatus === 'UNSOLD';
            if (selectedStatus === 'Available') matchesStatus = ['AVAILABLE', 'LIVE'].includes(pStatus);

            return matchesSearch && matchesRole && matchesStatus;
        });

        const grouped = {};
        filtered.forEach(p => {
            const setKey = p.set !== undefined ? p.set : 'uncategorized';
            if (!grouped[setKey]) grouped[setKey] = [];
            grouped[setKey].push(p);
        });
        return { groupedPlayers: grouped };
    }, [players, search, selectedRole, selectedStatus]);

    const getStatusColor = (status) => {
        const s = String(status || '').toUpperCase();
        switch (s) {
            case 'SOLD': return 'bg-green-100 text-green-800 border-green-200';
            case 'RETAINED': return 'bg-emerald-100 text-emerald-800 border-emerald-200';
            case 'UNSOLD': return 'bg-red-100 text-red-800 border-red-200';
            case 'LIVE': return 'bg-blue-100 text-blue-800 border-blue-200 animate-pulse';
            case 'AVAILABLE': return 'bg-gray-100 text-gray-700 border-gray-200';
            default: return 'bg-gray-50 text-gray-500 border-gray-200';
        }
    };

    const formatPrice = (price) => {
        if (!price && price !== 0) return '-';
        if (price <= 0) return '-';
        if (price < 1) return `₹${Math.round(price * 100)} L`;
        return `₹${price} Cr`;
    };

    const setsToRender = [...SET_ORDER];
    if (groupedPlayers.uncategorized) setsToRender.push('uncategorized');

    const getPositionGroupLabel = (groupNum) => {
        switch (groupNum) {
            case 1: return 'Opener';
            case 2: return 'Middle';
            case 3: return 'Lower Mid';
            case 4: return 'Lower';
            default: return '';
        }
    };

    return (
        <div className="space-y-3 sm:space-y-5 flex flex-col pb-10">
            {/* Compact Header & Search */}
            <div className="bg-white p-3 sm:p-4 rounded-2xl shadow-sm border border-gray-100 space-y-2.5 md:space-y-0 md:flex md:items-center md:justify-between md:gap-4">
                <div className="flex items-center gap-2.5 shrink-0">
                    <div className="bg-blue-50 p-1.5 sm:p-2 rounded-lg text-blue-600">
                        <Award size={20} />
                    </div>
                    <div>
                        <h1 className="text-lg sm:text-xl font-bold text-gray-900 leading-none">Players Directory</h1>
                        <p className="text-[11px] text-gray-400 font-medium mt-0.5">{players.length} players grouped by set</p>
                    </div>
                </div>

                <div className="flex flex-col sm:flex-row gap-2 w-full md:w-auto">
                    <div className="relative flex-1 sm:w-56">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
                        <input
                            type="text"
                            placeholder="Search player..."
                            className="w-full pl-9 pr-3 py-2 bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 font-medium text-xs sm:text-sm focus:bg-white"
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                        />
                    </div>
                    <div className="grid grid-cols-2 sm:flex gap-2">
                        <select
                            aria-label="Filter by role"
                            value={selectedRole}
                            onChange={(e) => setSelectedRole(e.target.value)}
                            className="py-2 px-2.5 bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 font-semibold text-xs sm:text-sm text-gray-700"
                        >
                            <option value="All">All Roles</option>
                            <option value="Batsman">Batsman</option>
                            <option value="Bowler">Bowler</option>
                            <option value="All-Rounder">All-Rounder</option>
                            <option value="Wicket Keeper">WK</option>
                        </select>
                        <select
                            aria-label="Filter by status"
                            value={selectedStatus}
                            onChange={(e) => setSelectedStatus(e.target.value)}
                            className="py-2 px-2.5 bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 font-semibold text-xs sm:text-sm text-gray-700"
                        >
                            <option value="All">All Statuses</option>
                            <option value="Available">Available / Live</option>
                            <option value="Sold">Sold</option>
                            <option value="Unsold">Unsold</option>
                        </select>
                    </div>
                </div>
            </div>

            {/* List Content */}
            <div className="space-y-3 sm:space-y-5">
                {loadError && (
                    <PageErrorState
                        title="Could not load player catalog"
                        message={loadError}
                        onRetry={() => fetchPlayers(null, { showSpinner: true })}
                        retrying={loading}
                    />
                )}
                {loading && players.length === 0 && !loadError && (
                    <div className="p-10 text-center text-gray-400 text-sm font-semibold">Loading players...</div>
                )}
                {!loading && !loadError && setsToRender.every(setId => !groupedPlayers[setId] || groupedPlayers[setId].length === 0) && (
                    <EmptyState
                        icon={User}
                        title={players.length === 0 ? 'No players in this season pool' : 'No players match your filters'}
                        description={players.length === 0
                            ? 'Players will appear here once added to this season.'
                            : 'Try adjusting your search query, role, or status filter.'}
                    />
                )}
                {setsToRender.map(setId => {
                    const setPlayers = groupedPlayers[setId];
                    if (!setPlayers || setPlayers.length === 0) return null;

                    const setName = PLAYER_SETS[setId] || (setId === 'uncategorized' ? 'Uncategorized' : `Set ${setId}`);
                    const isExpanded = expandedSets[setId];

                    return (
                        <div key={setId} className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
                            <button
                                type="button"
                                onClick={() => toggleSet(setId)}
                                className="w-full flex items-center justify-between px-3.5 py-2.5 sm:p-4 bg-gray-50/70 hover:bg-gray-50 transition-colors border-b border-gray-100"
                            >
                                <div className="flex items-center gap-2.5 min-w-0">
                                    <div className={`p-1 rounded-lg transition-transform duration-200 ${isExpanded ? 'bg-blue-100 text-blue-600 rotate-90' : 'bg-gray-200 text-gray-500'}`}>
                                        <ChevronRight size={15} strokeWidth={3} />
                                    </div>
                                    <h2 className="font-bold text-gray-800 text-sm sm:text-base flex items-center gap-2 truncate">
                                        <span className="truncate">{setName}</span>
                                        <span className="bg-gray-200 text-gray-600 text-[10px] px-2 py-0.5 rounded-full font-extrabold shrink-0">
                                            {setPlayers.length}
                                        </span>
                                    </h2>
                                </div>
                                <span className="hidden sm:inline text-xs font-medium text-gray-400">Set {setId}</span>
                            </button>

                            {isExpanded && (
                                <div>
                                    {/* Desktop Table */}
                                    <div className="hidden md:block overflow-x-auto">
                                        <table className="w-full text-left">
                                            <thead className="bg-gray-50/40 text-gray-400 uppercase text-[10px] font-bold tracking-wider border-b border-gray-100">
                                                <tr>
                                                    <th className="px-5 py-2.5">#</th>
                                                    <th className="px-5 py-2.5">Player</th>
                                                    <th className="px-5 py-2.5">Role</th>
                                                    <th className="px-5 py-2.5 whitespace-nowrap">Base</th>
                                                    <th className="px-5 py-2.5">Status</th>
                                                    <th className="px-5 py-2.5 text-right whitespace-nowrap">Sold For</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-gray-50">
                                                {setPlayers.map(p => (
                                                    <tr key={p.id || p._id} className="hover:bg-blue-50/20 transition-colors">
                                                        <td className="px-5 py-2.5 text-gray-300 font-mono text-xs">{p.srNo}</td>
                                                        <td className="px-5 py-2.5 font-bold text-gray-900">
                                                            <div className="flex items-center gap-3">
                                                                <div className="w-9 h-9 rounded-full bg-gray-100 overflow-hidden border border-gray-200 shrink-0">
                                                                    {p.image ? (
                                                                        <img src={p.image} alt={p.name} className="w-full h-full object-cover" />
                                                                    ) : (
                                                                        <div className="w-full h-full flex items-center justify-center text-gray-300">
                                                                            <User size={16} />
                                                                        </div>
                                                                    )}
                                                                </div>
                                                                <div className="flex flex-col min-w-0">
                                                                    <span className="leading-snug truncate">{p.name}</span>
                                                                    <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                                                                        {p.isOverseas && (
                                                                            <span className="text-[10px] text-blue-600 font-bold inline-flex items-center gap-0.5">
                                                                                <Plane size={10} /> OS
                                                                            </span>
                                                                        )}
                                                                        {p.battingPositionGroup && (
                                                                            <span className="text-[10px] text-purple-700 font-bold bg-purple-50 px-1.5 py-0.5 rounded border border-purple-100 uppercase">
                                                                                {getPositionGroupLabel(p.battingPositionGroup)}
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                </div>
                                                            </div>
                                                        </td>
                                                        <td className="px-5 py-2.5 text-gray-600 text-xs font-semibold">{p.role}</td>
                                                        <td className="px-5 py-2.5 text-gray-500 font-mono text-xs whitespace-nowrap">{formatPrice(p.basePrice)}</td>
                                                        <td className="px-5 py-2.5">
                                                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide border whitespace-nowrap ${getStatusColor(p.status)}`}>
                                                                {p.status}
                                                            </span>
                                                        </td>
                                                        <td className="px-5 py-2.5 text-right whitespace-nowrap">
                                                            {p.soldPrice && Number(p.soldPrice) !== -1 ? (
                                                                <div className="inline-flex items-center gap-2">
                                                                    <span className="font-mono font-bold text-sm text-green-700">₹{toCr(p.soldPrice)} Cr</span>
                                                                    {p.soldToTeam && (
                                                                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 text-[10px] font-black">
                                                                            <TeamLogo code={p.soldToTeam} className="w-3.5 h-3.5 object-contain" fallbackClassName="text-[9px]" />
                                                                            {p.soldToTeam}
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            ) : p.soldToTeam ? (
                                                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 text-[10px] font-black">
                                                                    <TeamLogo code={p.soldToTeam} className="w-3.5 h-3.5 object-contain" fallbackClassName="text-[9px]" />
                                                                    {p.soldToTeam}
                                                                </span>
                                                            ) : (
                                                                <span className="text-gray-300">-</span>
                                                            )}
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>

                                    {/* Mobile Compact Cards */}
                                    <div className="md:hidden divide-y divide-gray-100">
                                        {setPlayers.map(p => (
                                            <div key={p.id || p._id} className="px-3 py-2.5 flex items-center justify-between gap-2.5">
                                                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                                    <div className="w-10 h-10 rounded-full bg-gray-100 overflow-hidden border border-gray-200 shrink-0">
                                                        {p.image ? (
                                                            <img src={p.image} alt={p.name} className="w-full h-full object-cover" />
                                                        ) : (
                                                            <div className="w-full h-full flex items-center justify-center text-gray-300">
                                                                <User size={18} />
                                                            </div>
                                                        )}
                                                    </div>
                                                    <div className="min-w-0 flex-1">
                                                        <div className="flex items-center gap-1.5 min-w-0">
                                                            <h3 className="font-bold text-sm text-gray-900 truncate">{p.name}</h3>
                                                            {p.isOverseas && <Plane size={11} className="text-blue-500 shrink-0" />}
                                                        </div>
                                                        <div className="flex items-center gap-1.5 mt-0.5 flex-wrap text-[10px]">
                                                            <span className="text-gray-500 font-semibold">{p.role}</span>
                                                            {p.battingPositionGroup && (
                                                                <span className="text-purple-700 font-bold bg-purple-50 px-1.5 py-0.2 rounded border border-purple-100 uppercase">
                                                                    {getPositionGroupLabel(p.battingPositionGroup)}
                                                                </span>
                                                            )}
                                                            <span className="text-gray-400 font-mono whitespace-nowrap">
                                                                Base {formatPrice(p.basePrice)}
                                                            </span>
                                                        </div>
                                                    </div>
                                                </div>

                                                <div className="flex flex-col items-end gap-1 shrink-0">
                                                    <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wide border whitespace-nowrap ${getStatusColor(p.status)}`}>
                                                        {p.status}
                                                    </span>
                                                    {p.soldPrice && Number(p.soldPrice) !== -1 ? (
                                                        <span className="inline-flex items-center gap-1 text-xs font-black text-green-700 tabular-nums whitespace-nowrap">
                                                            ₹{toCr(p.soldPrice)} Cr
                                                            {p.soldToTeam && (
                                                                <span className="inline-flex items-center gap-0.5 text-[9px] font-black text-gray-700 bg-gray-100 px-1 py-0.5 rounded">
                                                                    <TeamLogo code={p.soldToTeam} className="w-3 h-3 object-contain" fallbackClassName="hidden" />
                                                                    {p.soldToTeam}
                                                                </span>
                                                            )}
                                                        </span>
                                                    ) : p.soldToTeam ? (
                                                        <span className="inline-flex items-center gap-0.5 text-[9px] font-black text-gray-700 bg-gray-100 px-1 py-0.5 rounded whitespace-nowrap">
                                                            <TeamLogo code={p.soldToTeam} className="w-3 h-3 object-contain" fallbackClassName="hidden" />
                                                            {p.soldToTeam}
                                                        </span>
                                                    ) : null}
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

export default PlayerListPage;
