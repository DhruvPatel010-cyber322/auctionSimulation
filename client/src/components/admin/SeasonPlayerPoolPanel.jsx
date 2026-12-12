import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
    Users,
    Plus,
    Trash2,
    Search,
    Lock,
    CheckCircle2,
    AlertTriangle,
    RefreshCw,
    X as XIcon,
    Globe,
    CheckSquare,
    Square
} from 'lucide-react';
import {
    getSeasonPlayerPool,
    getGlobalPlayers,
    addGlobalPlayersToSeasonPool,
    updateSeasonPlayerSettings,
    removeSeasonPlayerFromPool
} from '../../services/api';
import StatusBadge from './StatusBadge';
import DataTable from './DataTable';
import ConfirmDialog from './ConfirmDialog';
import { cn } from '../../lib/utils';

const SeasonPlayerPoolPanel = ({ seasonId, onPoolChanged }) => {
    const [poolData, setPoolData] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [feedback, setFeedback] = useState(null);
    const [statusFilter, setStatusFilter] = useState('ALL');

    // Add from Global Master modal state
    const [showPickerModal, setShowPickerModal] = useState(false);
    const [globalCatalog, setGlobalCatalog] = useState([]);
    const [globalStats, setGlobalStats] = useState(null);
    const [pickerLoading, setPickerLoading] = useState(false);
    const [pickerSearch, setPickerSearch] = useState('');
    const [pickerCountry, setPickerCountry] = useState('ALL');
    const [pickerRole, setPickerRole] = useState('ALL');
    const [showInactiveInPicker, setShowInactiveInPicker] = useState(false);
    const [selectedIds, setSelectedIds] = useState(new Set());
    const [addingPlayers, setAddingPlayers] = useState(false);

    // Edit season-specific base price modal / remove confirm
    const [editingPlayer, setEditingPlayer] = useState(null);
    const [editBasePrice, setEditBasePrice] = useState('');
    const [editSet, setEditSet] = useState('');
    const [savingPlayerSettings, setSavingPlayerSettings] = useState(false);
    const [removingPlayer, setRemovingPlayer] = useState(null);
    const [removingBusy, setRemovingBusy] = useState(false);

    const loadPool = useCallback(async () => {
        if (!seasonId) return;
        setLoading(true);
        setError('');
        try {
            const res = await getSeasonPlayerPool(seasonId);
            setPoolData(res);
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Failed to load season player pool.');
        } finally {
            setLoading(false);
        }
    }, [seasonId]);

    useEffect(() => {
        loadPool();
    }, [loadPool]);

    const openGlobalPicker = async () => {
        setShowPickerModal(true);
        setSelectedIds(new Set());
        setFeedback(null);
        setPickerLoading(true);
        try {
            const res = await getGlobalPlayers({ limit: 250, status: 'ALL', sortBy: 'name_asc' });
            setGlobalCatalog(Array.isArray(res?.players) ? res.players : []);
            setGlobalStats(res?.stats || null);
        } catch (err) {
            setFeedback({
                success: false,
                message: err?.response?.data?.message || 'Failed to load Global Player Master catalog.'
            });
        } finally {
            setPickerLoading(false);
        }
    };

    const existingGlobalIdSet = useMemo(
        () => new Set((poolData?.existingGlobalIds || []).map(String)),
        [poolData]
    );

    const filteredPickerPlayers = useMemo(() => {
        return globalCatalog.filter((gp) => {
            if (!showInactiveInPicker && gp.status === 'INACTIVE') return false;
            if (pickerCountry !== 'ALL' && gp.country !== pickerCountry) return false;
            if (pickerRole !== 'ALL' && gp.role !== pickerRole) return false;
            if (pickerSearch.trim()) {
                const q = pickerSearch.trim().toLowerCase();
                const hit =
                    String(gp.name || '').toLowerCase().includes(q) ||
                    String(gp.globalPlayerId || '').toLowerCase().includes(q) ||
                    String(gp.country || '').toLowerCase().includes(q);
                if (!hit) return false;
            }
            return true;
        });
    }, [globalCatalog, showInactiveInPicker, pickerCountry, pickerRole, pickerSearch]);

    const eligibleVisibleIds = useMemo(
        () =>
            filteredPickerPlayers
                .filter((gp) => gp.status !== 'INACTIVE' && !existingGlobalIdSet.has(String(gp._id)))
                .map((gp) => String(gp._id)),
        [filteredPickerPlayers, existingGlobalIdSet]
    );

    const toggleSelectId = (id) => {
        const key = String(id);
        setSelectedIds((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    };

    const handleSelectAllVisible = () => {
        setSelectedIds((prev) => {
            const next = new Set(prev);
            for (const id of eligibleVisibleIds) next.add(id);
            return next;
        });
    };

    const handleAddSelected = async () => {
        if (selectedIds.size === 0 || addingPlayers) return;
        setAddingPlayers(true);
        setFeedback(null);
        try {
            const res = await addGlobalPlayersToSeasonPool(seasonId, Array.from(selectedIds));
            setFeedback({
                success: true,
                message: res?.message || `Added ${res?.addedCount || selectedIds.size} player(s) to season pool.`
            });
            setShowPickerModal(false);
            await loadPool();
            onPoolChanged?.();
        } catch (err) {
            setFeedback({
                success: false,
                message: err?.response?.data?.message || err?.message || 'Failed to add players to season pool.'
            });
        } finally {
            setAddingPlayers(false);
        }
    };

    const handleToggleEligibility = async (sp) => {
        try {
            const res = await updateSeasonPlayerSettings(seasonId, sp._id, {
                auctionEligible: sp.auctionEligible === false
            });
            setFeedback({
                success: true,
                message: res?.message || `Updated auction eligibility for ${sp.name}.`
            });
            await loadPool();
        } catch (err) {
            setFeedback({
                success: false,
                message: err?.response?.data?.message || err?.message || 'Failed to update player eligibility.'
            });
        }
    };

    const handleSaveSettingsModal = async (e) => {
        e.preventDefault();
        if (!editingPlayer || savingPlayerSettings) return;
        setSavingPlayerSettings(true);
        try {
            const res = await updateSeasonPlayerSettings(seasonId, editingPlayer._id, {
                seasonBasePrice: editBasePrice === '' ? null : Number(editBasePrice),
                seasonSet: editSet === '' ? null : Number(editSet)
            });
            setFeedback({
                success: true,
                message: res?.message || `Updated season overrides for ${editingPlayer.name}.`
            });
            setEditingPlayer(null);
            await loadPool();
        } catch (err) {
            setFeedback({
                success: false,
                message: err?.response?.data?.message || err?.message || 'Failed to save season settings.'
            });
        } finally {
            setSavingPlayerSettings(false);
        }
    };

    const handleConfirmRemove = async () => {
        if (!removingPlayer || removingBusy) return;
        setRemovingBusy(true);
        try {
            const res = await removeSeasonPlayerFromPool(seasonId, removingPlayer._id);
            setFeedback({
                success: true,
                message: res?.message || `Removed ${removingPlayer.name} from season pool.`
            });
            setRemovingPlayer(null);
            await loadPool();
            onPoolChanged?.();
        } catch (err) {
            setFeedback({
                success: false,
                message: err?.response?.data?.message || err?.message || 'Failed to remove player from pool.'
            });
            setRemovingPlayer(null);
        } finally {
            setRemovingBusy(false);
        }
    };

    const displayedPlayers = useMemo(() => {
        const list = poolData?.players || [];
        if (statusFilter === 'ALL') return list;
        return list.filter((p) => (p.status || 'AVAILABLE') === statusFilter);
    }, [poolData, statusFilter]);

    const columns = [
        {
            key: 'name',
            label: 'Player',
            render: (row) => (
                <div className="flex items-center gap-2.5">
                    {row.image ? (
                        <img
                            src={row.image}
                            alt={row.name}
                            className="w-8 h-8 rounded-lg object-cover border border-white/10"
                        />
                    ) : (
                        <div className="w-8 h-8 rounded-lg bg-admin-navy border border-white/10 flex items-center justify-center text-[10px] font-bold text-admin-green">
                            {String(row.name || 'P').slice(0, 2).toUpperCase()}
                        </div>
                    )}
                    <div>
                        <p className="text-xs font-bold text-white">{row.name}</p>
                        <p className="text-[11px] text-slate-400">
                            {row.country} • {row.role}
                            {row.globalPlayerCode ? ` • ${row.globalPlayerCode}` : ''}
                        </p>
                    </div>
                </div>
            )
        },
        {
            key: 'status',
            label: 'Pool Status',
            render: (row) => (
                <StatusBadge
                    label={row.status || 'AVAILABLE'}
                    variant={
                        row.status === 'SOLD'
                            ? 'green'
                            : row.status === 'RETAINED'
                            ? 'gold'
                            : row.status === 'UNSOLD'
                            ? 'neutral'
                            : 'blue'
                    }
                />
            )
        },
        {
            key: 'basePrice',
            label: 'Season Base / Set',
            render: (row) => (
                <span className="text-xs text-slate-200 tabular-nums">
                    ₹{Number(row.basePrice || 0).toFixed(2)} Cr • Set {row.set ?? 1}
                    {row.seasonBasePrice !== null && row.seasonBasePrice !== undefined && (
                        <span className="ml-1 text-[10px] text-amber-300">(Override)</span>
                    )}
                </span>
            )
        },
        {
            key: 'auctionEligible',
            label: 'Auction Eligible',
            align: 'center',
            render: (row) => {
                const editable =
                    !poolData?.isLegacySeasonOne &&
                    !poolData?.isClosedOrArchived &&
                    ['AVAILABLE', 'UNSOLD'].includes(row.status || 'AVAILABLE');
                return (
                    <button
                        type="button"
                        disabled={!editable}
                        onClick={(e) => {
                            e.stopPropagation();
                            handleToggleEligibility(row);
                        }}
                        className={cn(
                            'px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors disabled:opacity-60',
                            row.auctionEligible !== false
                                ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                                : 'bg-slate-600/20 border-white/10 text-slate-400'
                        )}
                    >
                        {row.auctionEligible !== false ? 'Eligible' : 'Held Back'}
                    </button>
                );
            }
        },
        {
            key: 'actions',
            label: 'Manage',
            align: 'right',
            render: (row) => {
                if (poolData?.isLegacySeasonOne || poolData?.isClosedOrArchived) {
                    return <span className="text-[11px] text-slate-500">Locked</span>;
                }
                const canEditOverrides = ['AVAILABLE', 'UNSOLD'].includes(row.status || 'AVAILABLE') && !row.isRetained;
                const canRemove = poolData?.canRemovePlayers && (row.status || 'AVAILABLE') === 'AVAILABLE' && !row.isRetained;
                return (
                    <div className="inline-flex items-center gap-1.5">
                        {canEditOverrides && (
                            <button
                                type="button"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    setEditingPlayer(row);
                                    setEditBasePrice(
                                        row.seasonBasePrice !== null && row.seasonBasePrice !== undefined
                                            ? String(row.seasonBasePrice)
                                            : ''
                                    );
                                    setEditSet(
                                        row.seasonSet !== null && row.seasonSet !== undefined
                                            ? String(row.seasonSet)
                                            : ''
                                    );
                                }}
                                className="px-2 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] font-semibold text-slate-200"
                            >
                                Price/Set
                            </button>
                        )}
                        {canRemove && (
                            <button
                                type="button"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    setRemovingPlayer(row);
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-[11px] font-semibold text-red-300"
                            >
                                <Trash2 size={11} /> Remove
                            </button>
                        )}
                    </div>
                );
            }
        }
    ];

    return (
        <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-admin-green/15 border border-admin-green/30 flex items-center justify-center text-admin-green">
                        <Users size={18} />
                    </div>
                    <div>
                        <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-base font-bold text-white">Season Player Pool</h3>
                            <StatusBadge label={`${poolData?.totalPlayers ?? 0} Players`} variant="green" />
                            {poolData?.isLegacySeasonOne && <StatusBadge label="Legacy S1 Read-Only" variant="gold" />}
                            {poolData?.auctionStarted && !poolData?.isLegacySeasonOne && (
                                <StatusBadge label="Auction Started — Removal Locked" variant="gold" />
                            )}
                        </div>
                        <p className="text-xs text-slate-400">
                            Season-specific instances referencing Global Player Master. Auction outcomes, points, and ownership stay strictly isolated to this season.
                        </p>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <Link
                        to="/admin/players"
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-200"
                    >
                        <Globe size={14} /> Global Master
                    </Link>
                    <button
                        type="button"
                        onClick={loadPool}
                        disabled={loading}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-200"
                    >
                        <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                    </button>
                    {poolData?.canAddPlayers && (
                        <button
                            type="button"
                            onClick={openGlobalPicker}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-admin-green hover:bg-emerald-400 text-slate-950 text-xs font-bold"
                        >
                            <Plus size={14} /> Add from Global Master
                        </button>
                    )}
                </div>
            </div>

            {error && (
                <div className="p-3 rounded-xl bg-red-500/15 border border-red-500/30 text-red-200 text-xs flex items-center gap-2">
                    <AlertTriangle size={15} />
                    <span>{error}</span>
                </div>
            )}

            {feedback && (
                <div
                    className={cn(
                        'p-3 rounded-xl border text-xs font-semibold flex items-center gap-2',
                        feedback.success
                            ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-200'
                            : 'bg-red-500/15 border-red-500/30 text-red-200'
                    )}
                >
                    {feedback.success ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
                    <span>{feedback.message}</span>
                </div>
            )}

            {/* Status filter pills */}
            <div className="flex flex-wrap items-center gap-2">
                {['ALL', 'AVAILABLE', 'SOLD', 'RETAINED', 'UNSOLD'].map((st) => (
                    <button
                        key={st}
                        type="button"
                        onClick={() => setStatusFilter(st)}
                        className={cn(
                            'px-3 py-1 rounded-xl text-[11px] font-semibold border transition-colors',
                            statusFilter === st
                                ? 'bg-admin-green/15 border-admin-green/40 text-admin-green'
                                : 'bg-admin-navy border-white/10 text-slate-400 hover:text-white'
                        )}
                    >
                        {st} {st === 'ALL' ? `(${poolData?.totalPlayers ?? 0})` : `(${poolData?.statusCounts?.[st] ?? 0})`}
                    </button>
                ))}
            </div>

            <DataTable
                columns={columns}
                data={displayedPlayers}
                keyField="_id"
                searchable
                searchPlaceholder="Search players in this season pool..."
                searchKeys={['name', 'country', 'role', 'globalPlayerCode']}
                loading={loading}
                emptyTitle="No Players in Season Pool Yet"
                emptyDescription={
                    poolData?.canAddPlayers
                        ? 'Click "Add from Global Master" above to curate players for this season.'
                        : 'No season players matched this filter.'
                }
            />

            {/* Add Players from Global Master Modal */}
            {showPickerModal && (
                <div
                    className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
                    role="dialog"
                    aria-modal="true"
                >
                    <div className="bg-admin-card border border-white/10 rounded-2xl max-w-4xl w-full p-6 shadow-2xl space-y-4 max-h-[88vh] flex flex-col">
                        <div className="flex items-start justify-between gap-3 shrink-0">
                            <div>
                                <p className="text-[11px] font-bold uppercase tracking-wider text-admin-green">
                                    Global Player Master Selection
                                </p>
                                <h3 className="text-lg font-bold text-white">Add Players to Child Season Pool</h3>
                            </div>
                            <button
                                type="button"
                                onClick={() => setShowPickerModal(false)}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/5"
                            >
                                <XIcon size={16} />
                            </button>
                        </div>

                        {/* Picker Filters */}
                        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                            <div className="relative flex-1 min-w-[200px]">
                                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                                <input
                                    type="text"
                                    value={pickerSearch}
                                    onChange={(e) => setPickerSearch(e.target.value)}
                                    placeholder="Search global player name or GPM ID..."
                                    className="w-full pl-9 pr-3 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                                />
                            </div>
                            <select
                                value={pickerCountry}
                                onChange={(e) => setPickerCountry(e.target.value)}
                                className="px-3 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                            >
                                <option value="ALL">All Countries</option>
                                {(globalStats?.countries || []).map((c) => (
                                    <option key={c} value={c}>
                                        {c}
                                    </option>
                                ))}
                            </select>
                            <select
                                value={pickerRole}
                                onChange={(e) => setPickerRole(e.target.value)}
                                className="px-3 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                            >
                                <option value="ALL">All Roles</option>
                                {(globalStats?.roles || ['Batsman', 'Bowler', 'All-Rounder', 'Wicket Keeper']).map((r) => (
                                    <option key={r} value={r}>
                                        {r}
                                    </option>
                                ))}
                            </select>
                            <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer px-2">
                                <input
                                    type="checkbox"
                                    checked={showInactiveInPicker}
                                    onChange={(e) => setShowInactiveInPicker(e.target.checked)}
                                />
                                <span>Show Inactive</span>
                            </label>
                        </div>

                        {/* Bulk Action Bar */}
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300 bg-admin-navy/60 border border-white/[0.06] rounded-xl px-3.5 py-2 shrink-0">
                            <span>
                                {eligibleVisibleIds.length} addable in view •{' '}
                                <strong className="text-admin-green">{selectedIds.size}</strong> selected
                            </span>
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={handleSelectAllVisible}
                                    disabled={eligibleVisibleIds.length === 0}
                                    className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] font-semibold disabled:opacity-40"
                                >
                                    Select Visible ({eligibleVisibleIds.length})
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setSelectedIds(new Set())}
                                    disabled={selectedIds.size === 0}
                                    className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] font-semibold disabled:opacity-40"
                                >
                                    Clear
                                </button>
                            </div>
                        </div>

                        {/* Scrollable Catalog List */}
                        <div className="flex-1 overflow-y-auto divide-y divide-white/[0.06] bg-admin-navy/40 border border-white/[0.07] rounded-xl">
                            {pickerLoading ? (
                                <div className="p-8 text-center text-xs text-slate-400">Loading global catalog...</div>
                            ) : filteredPickerPlayers.length === 0 ? (
                                <div className="p-8 text-center text-xs text-slate-400">No matching global players.</div>
                            ) : (
                                filteredPickerPlayers.map((gp) => {
                                    const alreadyInPool = existingGlobalIdSet.has(String(gp._id));
                                    const isInactive = gp.status === 'INACTIVE';
                                    const disabled = alreadyInPool || isInactive;
                                    const checked = selectedIds.has(String(gp._id));
                                    return (
                                        <div
                                            key={gp._id}
                                            onClick={() => !disabled && toggleSelectId(gp._id)}
                                            className={cn(
                                                'px-4 py-2.5 flex items-center justify-between gap-3 transition-colors',
                                                disabled ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer hover:bg-white/[0.04]'
                                            )}
                                        >
                                            <div className="flex items-center gap-3 min-w-0">
                                                <div className="text-slate-300 shrink-0">
                                                    {checked ? (
                                                        <CheckSquare size={16} className="text-admin-green" />
                                                    ) : (
                                                        <Square size={16} className="text-slate-500" />
                                                    )}
                                                </div>
                                                <div className="min-w-0">
                                                    <p className="text-xs font-bold text-white truncate">
                                                        {gp.name}{' '}
                                                        <span className="font-mono text-[10px] text-admin-green">
                                                            ({gp.globalPlayerId})
                                                        </span>
                                                    </p>
                                                    <p className="text-[11px] text-slate-400">
                                                        {gp.country} • {gp.role} • ₹{Number(gp.basePrice || 0).toFixed(2)} Cr
                                                    </p>
                                                </div>
                                            </div>

                                            <div className="flex items-center gap-1.5 shrink-0">
                                                {alreadyInPool && <StatusBadge label="Already Added" variant="blue" />}
                                                {isInactive && <StatusBadge label="Inactive Warning" variant="gold" />}
                                            </div>
                                        </div>
                                    );
                                })
                            )}
                        </div>

                        <div className="flex items-center justify-end gap-2.5 pt-1 shrink-0">
                            <button
                                type="button"
                                onClick={() => setShowPickerModal(false)}
                                className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-300"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                disabled={selectedIds.size === 0 || addingPlayers}
                                onClick={handleAddSelected}
                                className="px-5 py-2 rounded-xl bg-admin-green hover:bg-emerald-400 disabled:opacity-40 text-slate-950 text-xs font-bold"
                            >
                                {addingPlayers ? 'Adding...' : `Add Selected (${selectedIds.size})`}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Season Override Modal */}
            {editingPlayer && (
                <div
                    className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
                    role="dialog"
                    aria-modal="true"
                >
                    <form
                        onSubmit={handleSaveSettingsModal}
                        className="bg-admin-card border border-white/10 rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4"
                    >
                        <div className="flex items-start justify-between gap-2">
                            <div>
                                <h4 className="text-base font-bold text-white">Season Override: {editingPlayer.name}</h4>
                                <p className="text-xs text-slate-400">
                                    Applies only to this child season without changing Global Master.
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setEditingPlayer(null)}
                                className="p-1 text-slate-400 hover:text-white"
                            >
                                <XIcon size={16} />
                            </button>
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                            <label className="block space-y-1">
                                <span className="text-[11px] font-semibold text-slate-400">Season Base Price (₹ Cr)</span>
                                <input
                                    type="number"
                                    step="0.05"
                                    min="0"
                                    value={editBasePrice}
                                    onChange={(e) => setEditBasePrice(e.target.value)}
                                    placeholder="Blank = use Global default"
                                    className="w-full px-3 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                                />
                            </label>
                            <label className="block space-y-1">
                                <span className="text-[11px] font-semibold text-slate-400">Season Auction Set</span>
                                <input
                                    type="number"
                                    min="0"
                                    value={editSet}
                                    onChange={(e) => setEditSet(e.target.value)}
                                    placeholder="Blank = use Global default"
                                    className="w-full px-3 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                                />
                            </label>
                        </div>

                        <div className="flex justify-end gap-2 pt-2">
                            <button
                                type="button"
                                onClick={() => setEditingPlayer(null)}
                                className="px-4 py-2 rounded-xl bg-white/5 border border-white/10 text-xs font-semibold text-slate-300"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                disabled={savingPlayerSettings}
                                className="px-4 py-2 rounded-xl bg-admin-green text-slate-950 text-xs font-bold"
                            >
                                {savingPlayerSettings ? 'Saving...' : 'Save Overrides'}
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* Remove from Upcoming Pool Confirm */}
            <ConfirmDialog
                open={Boolean(removingPlayer)}
                variant="danger"
                title={`Remove "${removingPlayer?.name}" from Season Pool?`}
                description="Removes this player cleanly from this upcoming season only. The Global Player Master record and all other seasons remain untouched."
                confirmLabel="Remove Player"
                loading={removingBusy}
                onConfirm={handleConfirmRemove}
                onCancel={() => setRemovingPlayer(null)}
            />
        </div>
    );
};

export default SeasonPlayerPoolPanel;
