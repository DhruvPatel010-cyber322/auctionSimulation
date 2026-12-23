import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
    Plus,
    Trash2,
    Search,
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
                            className="w-8 h-8 rounded-lg object-cover border border-[#E2E8F0]"
                        />
                    ) : (
                        <div className="w-8 h-8 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] flex items-center justify-center text-xs font-semibold text-[#059669]">
                            {String(row.name || 'P').slice(0, 2).toUpperCase()}
                        </div>
                    )}
                    <div>
                        <p className="font-medium text-[#111827]">{row.name}</p>
                        <p className="text-xs text-[#64748B]">
                            {row.country} · {row.role}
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
                <span className="text-sm text-[#111827] tabular-nums">
                    ₹{Number(row.basePrice || 0).toFixed(2)} Cr · Set {row.set ?? 1}
                    {row.seasonBasePrice !== null && row.seasonBasePrice !== undefined && (
                        <span className="ml-1.5 text-xs text-[#D97706]">(Override)</span>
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
                            'px-2.5 py-1 rounded-md text-xs font-medium border transition-colors disabled:opacity-60',
                            row.auctionEligible !== false
                                ? 'bg-emerald-50 border-emerald-200 text-[#059669]'
                                : 'bg-slate-100 border-[#E2E8F0] text-[#64748B]'
                        )}
                    >
                        {row.auctionEligible !== false ? 'Eligible' : 'Held Back'}
                    </button>
                );
            }
        },
        {
            key: 'actions',
            label: '',
            align: 'right',
            render: (row) => {
                if (poolData?.isLegacySeasonOne || poolData?.isClosedOrArchived) {
                    return <span className="text-xs text-[#64748B]">Locked</span>;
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
                                className="px-2.5 py-1 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-xs font-medium text-[#111827]"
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
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white hover:bg-red-50 border border-[#E2E8F0] hover:border-red-200 text-xs font-medium text-[#DC2626]"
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
        <div className="space-y-4">
            <div className="bg-white border border-[#E2E8F0] rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
                <div>
                    <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-semibold text-[#111827]">Season Player Pool</h3>
                        <StatusBadge label={`${poolData?.totalPlayers ?? 0} Players`} variant="green" />
                        {poolData?.isLegacySeasonOne && <StatusBadge label="Legacy S1 Read-Only" variant="gold" />}
                    </div>
                    <p className="text-xs text-[#64748B] mt-0.5">
                        Season-isolated player list referencing Global Player Master.
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <Link
                        to="/admin/players"
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-xs font-medium text-[#111827]"
                    >
                        <Globe size={14} className="text-[#64748B]" /> Global Master
                    </Link>
                    <button
                        type="button"
                        onClick={loadPool}
                        disabled={loading}
                        className="p-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#64748B]"
                    >
                        <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                    </button>
                    {poolData?.canAddPlayers && (
                        <button
                            type="button"
                            onClick={openGlobalPicker}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] text-white text-xs font-medium"
                        >
                            <Plus size={14} /> Add from Global Master
                        </button>
                    )}
                </div>
            </div>

            {error && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-[#DC2626] text-xs flex items-center gap-2">
                    <AlertTriangle size={15} />
                    <span>{error}</span>
                </div>
            )}

            {feedback && (
                <div
                    className={cn(
                        'p-3 rounded-lg border text-xs font-medium flex items-center gap-2',
                        feedback.success
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-red-50 border-red-200 text-[#DC2626]'
                    )}
                >
                    {feedback.success ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
                    <span>{feedback.message}</span>
                </div>
            )}

            <DataTable
                columns={columns}
                data={displayedPlayers}
                keyField="_id"
                searchable
                searchPlaceholder="Search players in season pool..."
                searchKeys={['name', 'country', 'role', 'globalPlayerCode']}
                loading={loading}
                headerActions={
                    <div className="flex flex-wrap items-center gap-1 bg-white border border-[#E2E8F0] rounded-lg p-0.5">
                        {['ALL', 'AVAILABLE', 'SOLD', 'RETAINED', 'UNSOLD'].map((st) => (
                            <button
                                key={st}
                                type="button"
                                onClick={() => setStatusFilter(st)}
                                className={cn(
                                    'px-2 py-1 rounded-md text-xs font-medium transition-colors',
                                    statusFilter === st
                                        ? 'bg-[#059669] text-white'
                                        : 'text-[#64748B] hover:text-[#111827]'
                                )}
                            >
                                {st} {st === 'ALL' ? `(${poolData?.totalPlayers ?? 0})` : `(${poolData?.statusCounts?.[st] ?? 0})`}
                            </button>
                        ))}
                    </div>
                }
                emptyTitle="No Players in Season Pool Yet"
                emptyDescription={
                    poolData?.canAddPlayers
                        ? 'Click "Add from Global Master" above to curate players for this season.'
                        : 'No season players matched this filter.'
                }
            />

            {showPickerModal && (
                <div
                    className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4"
                    role="dialog"
                    aria-modal="true"
                >
                    <div className="bg-white border border-[#E2E8F0] rounded-xl max-w-4xl w-full p-4 sm:p-6 shadow-xl space-y-4 max-h-[88dvh] flex flex-col">
                        <div className="flex items-start justify-between gap-3 shrink-0 pb-3 border-b border-[#E2E8F0]">
                            <div>
                                <h3 className="text-base font-semibold text-[#111827]">Add Players from Global Master</h3>
                                <p className="text-xs text-[#64748B]">Select players to include in this season auction pool.</p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setShowPickerModal(false)}
                                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#111827] hover:bg-[#F8FAFC]"
                            >
                                <XIcon size={16} />
                            </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                            <div className="relative flex-1 min-w-[200px]">
                                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#64748B]" />
                                <input
                                    type="text"
                                    value={pickerSearch}
                                    onChange={(e) => setPickerSearch(e.target.value)}
                                    placeholder="Search global player name or GPM ID..."
                                    className="w-full h-9 pl-9 pr-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-sm text-[#111827]"
                                />
                            </div>
                            <select
                                value={pickerCountry}
                                onChange={(e) => setPickerCountry(e.target.value)}
                                className="h-9 px-3 rounded-lg bg-white border border-[#E2E8F0] text-xs text-[#111827]"
                            >
                                <option value="ALL">All Countries</option>
                                {(globalStats?.countries || []).map((c) => (
                                    <option key={c} value={c}>{c}</option>
                                ))}
                            </select>
                            <select
                                value={pickerRole}
                                onChange={(e) => setPickerRole(e.target.value)}
                                className="h-9 px-3 rounded-lg bg-white border border-[#E2E8F0] text-xs text-[#111827]"
                            >
                                <option value="ALL">All Roles</option>
                                {(globalStats?.roles || ['Batsman', 'Bowler', 'All-Rounder', 'Wicket Keeper']).map((r) => (
                                    <option key={r} value={r}>{r}</option>
                                ))}
                            </select>
                            <label className="inline-flex items-center gap-1.5 text-xs text-[#64748B] cursor-pointer px-2">
                                <input
                                    type="checkbox"
                                    checked={showInactiveInPicker}
                                    onChange={(e) => setShowInactiveInPicker(e.target.checked)}
                                />
                                <span>Show Inactive</span>
                            </label>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#64748B] bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg px-3.5 py-2 shrink-0">
                            <span>
                                {eligibleVisibleIds.length} addable ·{' '}
                                <strong className="text-[#059669]">{selectedIds.size}</strong> selected
                            </span>
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={handleSelectAllVisible}
                                    disabled={eligibleVisibleIds.length === 0}
                                    className="px-2.5 py-1 rounded bg-white hover:bg-slate-50 border border-[#E2E8F0] text-xs font-medium text-[#111827] disabled:opacity-40"
                                >
                                    Select Visible ({eligibleVisibleIds.length})
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setSelectedIds(new Set())}
                                    disabled={selectedIds.size === 0}
                                    className="px-2.5 py-1 rounded bg-white hover:bg-slate-50 border border-[#E2E8F0] text-xs font-medium text-[#64748B] disabled:opacity-40"
                                >
                                    Clear
                                </button>
                            </div>
                        </div>

                        <div className="flex-1 overflow-y-auto divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-lg">
                            {pickerLoading ? (
                                <div className="p-8 text-center text-xs text-[#64748B]">Loading global catalog...</div>
                            ) : filteredPickerPlayers.length === 0 ? (
                                <div className="p-8 text-center text-xs text-[#64748B]">No matching global players.</div>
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
                                                disabled ? 'opacity-55 cursor-not-allowed' : 'cursor-pointer hover:bg-[#F8FAFC]'
                                            )}
                                        >
                                            <div className="flex items-center gap-3 min-w-0">
                                                <div className="shrink-0">
                                                    {checked ? (
                                                        <CheckSquare size={16} className="text-[#059669]" />
                                                    ) : (
                                                        <Square size={16} className="text-[#94A3B8]" />
                                                    )}
                                                </div>
                                                <div className="min-w-0">
                                                    <p className="text-xs font-medium text-[#111827] truncate">
                                                        {gp.name}{' '}
                                                        <span className="font-mono text-[11px] text-[#64748B]">
                                                            ({gp.globalPlayerId})
                                                        </span>
                                                    </p>
                                                    <p className="text-[11px] text-[#64748B]">
                                                        {gp.country} · {gp.role} · ₹{Number(gp.basePrice || 0).toFixed(2)} Cr
                                                    </p>
                                                </div>
                                            </div>
                                            <div className="flex items-center gap-1.5 shrink-0">
                                                {alreadyInPool && <StatusBadge label="Added" variant="blue" />}
                                                {isInactive && <StatusBadge label="Inactive" variant="gold" />}
                                            </div>
                                        </div>
                                    );
                                })
                            )}
                        </div>

                        <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-[#E2E8F0] shrink-0">
                            <button
                                type="button"
                                onClick={() => setShowPickerModal(false)}
                                className="px-4 py-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-sm font-medium text-[#111827]"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                disabled={selectedIds.size === 0 || addingPlayers}
                                onClick={handleAddSelected}
                                className="px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-40 text-white text-sm font-medium"
                            >
                                {addingPlayers ? 'Adding...' : `Add Selected (${selectedIds.size})`}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {editingPlayer && (
                <div
                    className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4"
                    role="dialog"
                    aria-modal="true"
                >
                    <form
                        onSubmit={handleSaveSettingsModal}
                        className="bg-white border border-[#E2E8F0] rounded-xl max-w-md w-full max-h-[90dvh] overflow-y-auto p-4 sm:p-6 shadow-xl space-y-4"
                    >
                        <div className="flex items-start justify-between gap-2 pb-3 border-b border-[#E2E8F0]">
                            <div>
                                <h4 className="text-base font-semibold text-[#111827]">Season Override: {editingPlayer.name}</h4>
                                <p className="text-xs text-[#64748B]">Applies only to this child season without changing Global Master.</p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setEditingPlayer(null)}
                                className="p-1 text-[#64748B] hover:text-[#111827]"
                            >
                                <XIcon size={16} />
                            </button>
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                            <label className="block space-y-1">
                                <span className="text-xs font-medium text-[#64748B]">Base Price (₹ Cr)</span>
                                <input
                                    type="number"
                                    step="0.05"
                                    min="0"
                                    value={editBasePrice}
                                    onChange={(e) => setEditBasePrice(e.target.value)}
                                    placeholder="Global default"
                                    className="w-full px-3 py-2 rounded-lg bg-white border border-[#E2E8F0] text-sm text-[#111827]"
                                />
                            </label>
                            <label className="block space-y-1">
                                <span className="text-xs font-medium text-[#64748B]">Auction Set</span>
                                <input
                                    type="number"
                                    min="0"
                                    value={editSet}
                                    onChange={(e) => setEditSet(e.target.value)}
                                    placeholder="Global default"
                                    className="w-full px-3 py-2 rounded-lg bg-white border border-[#E2E8F0] text-sm text-[#111827]"
                                />
                            </label>
                        </div>

                        <div className="flex justify-end gap-2 pt-2">
                            <button
                                type="button"
                                onClick={() => setEditingPlayer(null)}
                                className="px-4 py-2 rounded-lg bg-white border border-[#E2E8F0] text-sm font-medium text-[#111827]"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                disabled={savingPlayerSettings}
                                className="px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] text-white text-sm font-medium"
                            >
                                {savingPlayerSettings ? 'Saving...' : 'Save Overrides'}
                            </button>
                        </div>
                    </form>
                </div>
            )}

            <ConfirmDialog
                open={Boolean(removingPlayer)}
                variant="danger"
                title={`Remove "${removingPlayer?.name}" from Season Pool?`}
                description="Removes this player cleanly from this upcoming season only. Global Player Master and other seasons remain untouched."
                confirmLabel="Remove Player"
                loading={removingBusy}
                onConfirm={handleConfirmRemove}
                onCancel={() => setRemovingPlayer(null)}
            />
        </div>
    );
};

export default SeasonPlayerPoolPanel;
