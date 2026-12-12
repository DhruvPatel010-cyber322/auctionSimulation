import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
    Plus,
    Edit2,
    Archive,
    RotateCcw,
    RefreshCw,
    Search,
    ChevronLeft,
    ChevronRight,
    AlertTriangle,
    CheckCircle2,
    ShieldCheck
} from 'lucide-react';
import {
    getGlobalPlayers,
    getGlobalPlayerDetail,
    createGlobalPlayer,
    updateGlobalPlayer,
    updateGlobalPlayerStatus
} from '../../services/api';
import PageHeader from '../../components/admin/PageHeader';
import StatusBadge from '../../components/admin/StatusBadge';
import DataTable from '../../components/admin/DataTable';
import DetailDrawer from '../../components/admin/DetailDrawer';
import ConfirmDialog from '../../components/admin/ConfirmDialog';
import LoadingState from '../../components/admin/LoadingState';
import { cn } from '../../lib/utils';

const ROLE_OPTIONS = ['Batsman', 'Bowler', 'All-Rounder', 'Wicket Keeper'];
const PAGE_SIZE = 25;

const EMPTY_FORM = {
    name: '',
    country: 'India',
    role: 'Batsman',
    basePrice: '0.3',
    battingStyle: '',
    bowlingStyle: '',
    isOverseas: false,
    image: '',
    playerId: '',
    set: '1',
    battingPositionGroup: '',
    orgIPLTeam26: '',
    reason: ''
};

const GlobalPlayersPage = () => {
    const [players, setPlayers] = useState([]);
    const [stats, setStats] = useState(null);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);

    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [feedback, setFeedback] = useState(null);

    const [searchInput, setSearchInput] = useState('');
    const [appliedSearch, setAppliedSearch] = useState('');
    const [countryFilter, setCountryFilter] = useState('ALL');
    const [roleFilter, setRoleFilter] = useState('ALL');
    const [overseasFilter, setOverseasFilter] = useState('ALL');
    const [statusFilter, setStatusFilter] = useState('ALL');
    const [sortBy, setSortBy] = useState('name_asc');

    const [modalMode, setModalMode] = useState(null);
    const [editingId, setEditingId] = useState(null);
    const [editingCode, setEditingCode] = useState('');
    const [form, setForm] = useState(EMPTY_FORM);
    const [formError, setFormError] = useState('');
    const [canConfirmDistinct, setCanConfirmDistinct] = useState(false);
    const [confirmDistinctIdentity, setConfirmDistinctIdentity] = useState(false);
    const [submittingForm, setSubmittingForm] = useState(false);

    const [statusTarget, setStatusTarget] = useState(null);
    const [statusReason, setStatusReason] = useState('');
    const [updatingStatus, setUpdatingStatus] = useState(false);

    const loadDirectory = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const res = await getGlobalPlayers({
                search: appliedSearch,
                country: countryFilter,
                role: roleFilter,
                isOverseas: overseasFilter === 'ALL' ? '' : overseasFilter,
                status: statusFilter,
                sortBy,
                page,
                limit: PAGE_SIZE
            });
            setPlayers(Array.isArray(res?.players) ? res.players : []);
            setStats(res?.stats || null);
            setTotal(Number(res?.total || 0));
            setTotalPages(Number(res?.totalPages || 1));
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Failed to load Global Player Master catalog.');
        } finally {
            setLoading(false);
        }
    }, [appliedSearch, countryFilter, roleFilter, overseasFilter, statusFilter, sortBy, page]);

    useEffect(() => {
        loadDirectory();
    }, [loadDirectory]);

    useEffect(() => {
        const timer = setTimeout(() => {
            setPage(1);
            setAppliedSearch(searchInput.trim());
        }, 250);
        return () => clearTimeout(timer);
    }, [searchInput]);

    const openCreateModal = () => {
        setModalMode('CREATE');
        setEditingId(null);
        setEditingCode('');
        setForm(EMPTY_FORM);
        setFormError('');
        setCanConfirmDistinct(false);
        setConfirmDistinctIdentity(false);
    };

    const openEditModal = (player) => {
        setModalMode('EDIT');
        setEditingId(player._id);
        setEditingCode(player.globalPlayerId || '');
        setCanConfirmDistinct(false);
        setConfirmDistinctIdentity(false);
        setForm({
            name: player.name || '',
            country: player.country || 'India',
            role: player.role || 'Batsman',
            basePrice: player.basePrice !== undefined && player.basePrice !== null ? String(player.basePrice) : '0.3',
            battingStyle: player.battingStyle || '',
            bowlingStyle: player.bowlingStyle || '',
            isOverseas: Boolean(player.isOverseas),
            image: player.image || '',
            playerId: player.playerId || '',
            set: player.set !== undefined && player.set !== null ? String(player.set) : '1',
            battingPositionGroup: player.battingPositionGroup ? String(player.battingPositionGroup) : '',
            orgIPLTeam26: player.orgIPLTeam26 || '',
            reason: ''
        });
        setFormError('');
    };

    const handleCountryChange = (val) => {
        const lower = val.trim().toLowerCase();
        const inferredOverseas = lower !== '' && lower !== 'india' && lower !== 'ind';
        setForm((prev) => ({
            ...prev,
            country: val,
            isOverseas: inferredOverseas
        }));
    };

    const handleSubmitForm = async (e) => {
        e.preventDefault();
        if (submittingForm) return;
        setFormError('');

        if (!form.name.trim()) return setFormError('Player name is required.');
        if (!form.country.trim()) return setFormError('Country / nationality is required.');
        if (!form.role) return setFormError('Playing role is required.');

        const bp = Number(form.basePrice);
        if (!Number.isFinite(bp) || bp < 0) {
            return setFormError('Base price must be a non-negative number (Cr).');
        }

        setSubmittingForm(true);
        try {
            const payload = {
                name: form.name.trim(),
                country: form.country.trim(),
                role: form.role,
                basePrice: bp,
                battingStyle: form.battingStyle.trim() || null,
                bowlingStyle: form.bowlingStyle.trim() || null,
                isOverseas: Boolean(form.isOverseas),
                image: form.image.trim() || null,
                playerId: form.playerId.trim() || null,
                set: Number(form.set || 1),
                battingPositionGroup: form.battingPositionGroup ? Number(form.battingPositionGroup) : null,
                orgIPLTeam26: form.orgIPLTeam26.trim() || null,
                confirmDistinctIdentity: Boolean(confirmDistinctIdentity),
                reason: form.reason.trim() || undefined
            };

            if (modalMode === 'CREATE') {
                const res = await createGlobalPlayer(payload);
                setFeedback({
                    success: true,
                    message: res?.message || `Created global player "${payload.name}".`
                });
            } else {
                const res = await updateGlobalPlayer(editingId, payload);
                setFeedback({
                    success: true,
                    message: res?.message || `Updated permanent profile for "${payload.name}".`
                });
            }
            setModalMode(null);
            await loadDirectory();
        } catch (err) {
            setFormError(err?.response?.data?.message || err?.message || 'Failed to save global player.');
            setCanConfirmDistinct(Boolean(err?.response?.data?.canConfirmDistinct));
        } finally {
            setSubmittingForm(false);
        }
    };

    const handlePrepareStatusToggle = useCallback(async (player) => {
        const nextStatus = player.status === 'INACTIVE' ? 'ACTIVE' : 'INACTIVE';
        setStatusReason('');
        let refs = null;
        try {
            const detail = await getGlobalPlayerDetail(player._id);
            refs = detail?.references || null;
        } catch {
            refs = null;
        }
        setStatusTarget({ player, nextStatus, refs });
    }, []);

    const handleConfirmStatusToggle = async () => {
        if (!statusTarget?.player?._id || updatingStatus) return;
        setUpdatingStatus(true);
        setFeedback(null);
        try {
            const res = await updateGlobalPlayerStatus(
                statusTarget.player._id,
                statusTarget.nextStatus,
                statusReason.trim()
            );
            setFeedback({
                success: true,
                message: res?.message || `Updated ${statusTarget.player.name} to ${statusTarget.nextStatus}.`
            });
            setStatusTarget(null);
            await loadDirectory();
        } catch (err) {
            setFeedback({
                success: false,
                message: err?.response?.data?.message || err?.message || 'Failed to update player status.'
            });
            setStatusTarget(null);
        } finally {
            setUpdatingStatus(false);
        }
    };

    const columns = useMemo(
        () => [
            {
                key: 'name',
                label: 'Player',
                render: (row) => (
                    <div className="flex items-center gap-3 min-w-0">
                        {row.image ? (
                            <img
                                src={row.image}
                                alt={row.name}
                                className="w-8 h-8 rounded-lg object-cover border border-[#E2E8F0] shrink-0"
                            />
                        ) : (
                            <div className="w-8 h-8 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] flex items-center justify-center text-xs font-semibold text-[#059669] shrink-0">
                                {String(row.name || 'P').slice(0, 2).toUpperCase()}
                            </div>
                        )}
                        <div className="min-w-0">
                            <p className="font-medium text-[#111827] truncate max-w-[190px]">{row.name}</p>
                            <p className="text-xs font-mono text-[#64748B]">{row.globalPlayerId}</p>
                        </div>
                    </div>
                )
            },
            {
                key: 'role',
                label: 'Role',
                render: (row) => <StatusBadge label={row.role} variant="neutral" />
            },
            {
                key: 'country',
                label: 'Nationality',
                render: (row) => (
                    <div className="flex items-center gap-1.5">
                        <span className="text-sm text-[#111827]">{row.country}</span>
                        {row.isOverseas && <StatusBadge label="Overseas" variant="blue" />}
                    </div>
                )
            },
            {
                key: 'orgIPLTeam26',
                label: 'IPL Team',
                render: (row) => (
                    <span className="text-sm text-[#64748B]">{row.orgIPLTeam26 || '—'}</span>
                )
            },
            {
                key: 'basePrice',
                label: 'Base Price',
                numeric: true,
                render: (row) => (
                    <span className="tabular-nums font-medium text-[#111827]">
                        ₹{Number(row.basePrice || 0).toFixed(2)} Cr
                    </span>
                )
            },
            {
                key: 'status',
                label: 'Status',
                render: (row) => (
                    <StatusBadge
                        label={row.status || 'ACTIVE'}
                        variant={row.status === 'INACTIVE' ? 'gold' : 'green'}
                    />
                )
            },
            {
                key: 'actions',
                label: '',
                align: 'right',
                render: (row) => (
                    <div className="inline-flex items-center gap-2">
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                openEditModal(row);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-xs font-medium text-[#111827]"
                        >
                            <Edit2 size={12} /> Edit
                        </button>
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                handlePrepareStatusToggle(row);
                            }}
                            className={cn(
                                'inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-medium',
                                row.status === 'INACTIVE'
                                    ? 'bg-emerald-50 hover:bg-emerald-100 border-emerald-200 text-[#059669]'
                                    : 'bg-white hover:bg-amber-50 border-[#E2E8F0] text-[#64748B] hover:text-[#D97706]'
                            )}
                        >
                            {row.status === 'INACTIVE' ? (
                                <>
                                    <RotateCcw size={12} /> Activate
                                </>
                            ) : (
                                <>
                                    <Archive size={12} /> Archive
                                </>
                            )}
                        </button>
                    </div>
                )
            }
        ],
        [handlePrepareStatusToggle]
    );

    if (loading && !stats && players.length === 0) {
        return <LoadingState label="Loading Global Player Master..." />;
    }

    const inputClass =
        'w-full bg-white border border-[#E2E8F0] rounded-lg px-3 py-2 text-sm text-[#111827] placeholder-[#94A3B8] focus:outline-none focus:border-[#059669]';
    const labelClass = 'block text-xs font-medium text-[#64748B] mb-1';

    return (
        <div className="space-y-6">
            <PageHeader
                title="Global Player Master"
                description={
                    stats
                        ? `${stats.total ?? 0} total profiles (${stats.active ?? 0} active · ${stats.overseas ?? 0} overseas). Independent from season results and auction prices.`
                        : 'Global player registry reusable across all IPL seasons.'
                }
                actions={
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={loadDirectory}
                            disabled={loading}
                            className="p-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#64748B] hover:text-[#111827]"
                            title="Refresh catalog"
                        >
                            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
                        </button>
                        <button
                            type="button"
                            onClick={openCreateModal}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] text-white text-sm font-medium transition-colors"
                        >
                            <Plus size={15} />
                            <span>Add Player</span>
                        </button>
                    </div>
                }
            />

            {error && (
                <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-[#DC2626] text-xs font-medium flex items-center gap-2">
                    <AlertTriangle size={15} />
                    <span>{error}</span>
                </div>
            )}

            {feedback && (
                <div
                    className={cn(
                        'p-4 rounded-lg border text-xs font-medium flex items-center gap-2',
                        feedback.success
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-red-50 border-red-200 text-[#DC2626]'
                    )}
                >
                    {feedback.success ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
                    <span>{feedback.message}</span>
                </div>
            )}

            {/* Compact Filter Toolbar */}
            <div className="bg-white border border-[#E2E8F0] rounded-lg p-3.5 flex flex-wrap items-center gap-2.5">
                <div className="relative flex-1 min-w-[210px]">
                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#64748B]" />
                    <input
                        type="text"
                        value={searchInput}
                        onChange={(e) => setSearchInput(e.target.value)}
                        placeholder="Search by player name, GPM ID, or API ID..."
                        className="w-full h-9 pl-9 pr-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-sm text-[#111827] placeholder-[#94A3B8] focus:outline-none focus:border-[#059669]"
                    />
                </div>

                <select
                    value={roleFilter}
                    onChange={(e) => {
                        setPage(1);
                        setRoleFilter(e.target.value);
                    }}
                    className="h-9 px-3 rounded-lg bg-white border border-[#E2E8F0] text-xs font-medium text-[#111827]"
                >
                    <option value="ALL">All Roles</option>
                    {ROLE_OPTIONS.map((r) => (
                        <option key={r} value={r}>
                            {r}
                        </option>
                    ))}
                </select>

                <select
                    value={countryFilter}
                    onChange={(e) => {
                        setPage(1);
                        setCountryFilter(e.target.value);
                    }}
                    className="h-9 px-3 rounded-lg bg-white border border-[#E2E8F0] text-xs font-medium text-[#111827]"
                >
                    <option value="ALL">All Nationalities</option>
                    {(stats?.countries || []).map((c) => (
                        <option key={c} value={c}>
                            {c}
                        </option>
                    ))}
                </select>

                <select
                    value={overseasFilter}
                    onChange={(e) => {
                        setPage(1);
                        setOverseasFilter(e.target.value);
                    }}
                    className="h-9 px-3 rounded-lg bg-white border border-[#E2E8F0] text-xs font-medium text-[#111827]"
                >
                    <option value="ALL">All Origins</option>
                    <option value="false">Domestic</option>
                    <option value="true">Overseas</option>
                </select>

                <select
                    value={statusFilter}
                    onChange={(e) => {
                        setPage(1);
                        setStatusFilter(e.target.value);
                    }}
                    className="h-9 px-3 rounded-lg bg-white border border-[#E2E8F0] text-xs font-medium text-[#111827]"
                >
                    <option value="ALL">All Statuses</option>
                    <option value="ACTIVE">ACTIVE</option>
                    <option value="INACTIVE">INACTIVE</option>
                </select>

                <select
                    value={sortBy}
                    onChange={(e) => {
                        setPage(1);
                        setSortBy(e.target.value);
                    }}
                    className="h-9 px-3 rounded-lg bg-white border border-[#E2E8F0] text-xs font-medium text-[#111827]"
                >
                    <option value="name_asc">Name (A–Z)</option>
                    <option value="name_desc">Name (Z–A)</option>
                    <option value="newest">Recently Added</option>
                    <option value="basePrice_desc">Base Price (High–Low)</option>
                    <option value="srNo_asc">Original Order</option>
                </select>
            </div>

            <DataTable
                columns={columns}
                data={players}
                keyField="_id"
                loading={loading}
                onRowClick={openEditModal}
                emptyTitle="No Global Players Matched"
                emptyDescription="Try adjusting search or filters, or add a player manually."
            />

            {/* Pagination Footer */}
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-[#64748B]">
                <span>
                    Showing {players.length} of <strong className="text-[#111827]">{total}</strong> global player(s) · Page{' '}
                    <strong className="text-[#111827]">{page}</strong> / {totalPages}
                </span>
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        disabled={page <= 1 || loading}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-[#E2E8F0] text-[#111827] disabled:opacity-40"
                    >
                        <ChevronLeft size={14} /> Prev
                    </button>
                    <button
                        type="button"
                        disabled={page >= totalPages || loading}
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-[#E2E8F0] text-[#111827] disabled:opacity-40"
                    >
                        Next <ChevronRight size={14} />
                    </button>
                </div>
            </div>

            {/* Create / Edit Player Drawer */}
            <DetailDrawer
                open={Boolean(modalMode)}
                title={modalMode === 'CREATE' ? 'Add Global Player' : 'Edit Global Player Profile'}
                subtitle={modalMode === 'CREATE' ? 'Permanent master registry entry' : `Code: ${editingCode}`}
                onClose={() => !submittingForm && setModalMode(null)}
                widthClass="max-w-xl"
                footer={
                    <>
                        <button
                            type="button"
                            disabled={submittingForm}
                            onClick={() => setModalMode(null)}
                            className="px-4 py-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-sm font-medium text-[#111827]"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            form="global-player-form"
                            disabled={submittingForm}
                            className="px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-50 text-white text-sm font-medium"
                        >
                            {submittingForm
                                ? 'Saving...'
                                : modalMode === 'CREATE'
                                ? 'Create Player'
                                : 'Save Profile'}
                        </button>
                    </>
                }
            >
                {modalMode === 'EDIT' && (
                    <div className="p-3 rounded-lg bg-blue-50 border border-blue-200 text-blue-800 text-xs flex items-start gap-2">
                        <ShieldCheck size={15} className="shrink-0 mt-0.5 text-blue-600" />
                        <span>
                            Permanent profile fields update Global Master only. Historical season prices, ownership, Playing XI, and points remain unchanged.
                        </span>
                    </div>
                )}

                {formError && (
                    <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-[#DC2626] text-xs font-medium space-y-2">
                        <div className="flex items-center gap-2">
                            <AlertTriangle size={15} className="shrink-0" />
                            <span>{formError}</span>
                        </div>
                        {canConfirmDistinct && (
                            <label className="flex items-center gap-2 text-amber-800 font-normal cursor-pointer pt-1">
                                <input
                                    type="checkbox"
                                    checked={confirmDistinctIdentity}
                                    onChange={(e) => setConfirmDistinctIdentity(e.target.checked)}
                                />
                                <span>Confirm distinct cricketer identity, then save again.</span>
                            </label>
                        )}
                    </div>
                )}

                <form id="global-player-form" onSubmit={handleSubmitForm} className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <label className={labelClass}>Player Name *</label>
                            <input
                                type="text"
                                required
                                value={form.name}
                                onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                                placeholder="e.g. Virat Kohli"
                                className={inputClass}
                            />
                        </div>
                        <div>
                            <label className={labelClass}>Country / Nationality *</label>
                            <input
                                type="text"
                                required
                                value={form.country}
                                onChange={(e) => handleCountryChange(e.target.value)}
                                placeholder="e.g. India"
                                className={inputClass}
                            />
                        </div>
                        <div>
                            <label className={labelClass}>Playing Role *</label>
                            <select
                                value={form.role}
                                onChange={(e) => setForm((p) => ({ ...p, role: e.target.value }))}
                                className={inputClass}
                            >
                                {ROLE_OPTIONS.map((r) => (
                                    <option key={r} value={r}>
                                        {r}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className={labelClass}>Default Base Price (₹ Cr)</label>
                            <input
                                type="number"
                                step="0.05"
                                min="0"
                                value={form.basePrice}
                                onChange={(e) => setForm((p) => ({ ...p, basePrice: e.target.value }))}
                                className={`${inputClass} tabular-nums`}
                            />
                        </div>
                        <div>
                            <label className={labelClass}>IPL Franchise Tag</label>
                            <input
                                type="text"
                                value={form.orgIPLTeam26}
                                onChange={(e) => setForm((p) => ({ ...p, orgIPLTeam26: e.target.value }))}
                                placeholder="e.g. RCB, MI, CSK"
                                className={inputClass}
                            />
                        </div>
                        <div>
                            <label className={labelClass}>Default Auction Set</label>
                            <input
                                type="number"
                                min="0"
                                value={form.set}
                                onChange={(e) => setForm((p) => ({ ...p, set: e.target.value }))}
                                className={`${inputClass} tabular-nums`}
                            />
                        </div>
                        <div>
                            <label className={labelClass}>Batting Style</label>
                            <input
                                type="text"
                                value={form.battingStyle}
                                onChange={(e) => setForm((p) => ({ ...p, battingStyle: e.target.value }))}
                                placeholder="e.g. Right-handed"
                                className={inputClass}
                            />
                        </div>
                        <div>
                            <label className={labelClass}>Bowling Style</label>
                            <input
                                type="text"
                                value={form.bowlingStyle}
                                onChange={(e) => setForm((p) => ({ ...p, bowlingStyle: e.target.value }))}
                                placeholder="e.g. Right-arm fast"
                                className={inputClass}
                            />
                        </div>
                        <div>
                            <label className={labelClass}>External API Player ID</label>
                            <input
                                type="text"
                                value={form.playerId}
                                onChange={(e) => setForm((p) => ({ ...p, playerId: e.target.value }))}
                                placeholder="Optional scoring ID"
                                className={`${inputClass} font-mono`}
                            />
                        </div>
                        <div>
                            <label className={labelClass}>Profile Image URL</label>
                            <input
                                type="text"
                                value={form.image}
                                onChange={(e) => setForm((p) => ({ ...p, image: e.target.value }))}
                                placeholder="https://..."
                                className={inputClass}
                            />
                        </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-4 pt-1">
                        <label className="inline-flex items-center gap-2 text-xs text-[#111827] cursor-pointer">
                            <input
                                type="checkbox"
                                checked={form.isOverseas}
                                onChange={(e) => setForm((p) => ({ ...p, isOverseas: e.target.checked }))}
                            />
                            <span>Overseas Player</span>
                        </label>
                        <input
                            type="text"
                            value={form.reason}
                            onChange={(e) => setForm((p) => ({ ...p, reason: e.target.value }))}
                            placeholder="Audit note (optional)..."
                            className={`${inputClass} flex-1 min-w-[200px]`}
                        />
                    </div>
                </form>
            </DetailDrawer>

            <ConfirmDialog
                open={Boolean(statusTarget)}
                variant={statusTarget?.nextStatus === 'INACTIVE' ? 'gold' : 'green'}
                title={
                    statusTarget?.nextStatus === 'INACTIVE'
                        ? `Archive "${statusTarget?.player?.name}" (Set INACTIVE)?`
                        : `Reactivate "${statusTarget?.player?.name}"?`
                }
                description={
                    statusTarget?.nextStatus === 'INACTIVE'
                        ? `Marks this player INACTIVE for new pools. Referenced by ${statusTarget?.refs?.referencedSeasonsCount ?? 0} season(s) — existing records remain untouched.`
                        : 'Restores this player to ACTIVE status for upcoming season pools.'
                }
                confirmLabel={statusTarget?.nextStatus === 'INACTIVE' ? 'Set INACTIVE' : 'Reactivate Player'}
                loading={updatingStatus}
                onConfirm={handleConfirmStatusToggle}
                onCancel={() => setStatusTarget(null)}
            >
                <input
                    type="text"
                    value={statusReason}
                    onChange={(e) => setStatusReason(e.target.value)}
                    placeholder="Reason (optional)..."
                    className={inputClass}
                />
            </ConfirmDialog>
        </div>
    );
};

export default GlobalPlayersPage;
