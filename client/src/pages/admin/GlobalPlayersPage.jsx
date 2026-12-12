import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
    Globe,
    Users,
    Plane,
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
    X as XIcon,
    Clock,
    ShieldCheck
} from 'lucide-react';
import {
    getGlobalPlayers,
    getGlobalPlayerDetail,
    createGlobalPlayer,
    updateGlobalPlayer,
    updateGlobalPlayerStatus
} from '../../services/api';
import StatCard from '../../components/admin/StatCard';
import StatusBadge from '../../components/admin/StatusBadge';
import DataTable from '../../components/admin/DataTable';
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

    // Search & Directory Filters
    const [searchInput, setSearchInput] = useState('');
    const [appliedSearch, setAppliedSearch] = useState('');
    const [countryFilter, setCountryFilter] = useState('ALL');
    const [roleFilter, setRoleFilter] = useState('ALL');
    const [overseasFilter, setOverseasFilter] = useState('ALL');
    const [statusFilter, setStatusFilter] = useState('ALL');
    const [sortBy, setSortBy] = useState('name_asc');

    // Add / Edit Modal
    const [modalMode, setModalMode] = useState(null); // 'CREATE' | 'EDIT'
    const [editingId, setEditingId] = useState(null);
    const [editingCode, setEditingCode] = useState('');
    const [form, setForm] = useState(EMPTY_FORM);
    const [formError, setFormError] = useState('');
    const [canConfirmDistinct, setCanConfirmDistinct] = useState(false);
    const [confirmDistinctIdentity, setConfirmDistinctIdentity] = useState(false);
    const [submittingForm, setSubmittingForm] = useState(false);

    // Status Archive/Reactivate Confirm
    const [statusTarget, setStatusTarget] = useState(null); // { player, nextStatus, refs }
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

    const handlePrepareStatusToggle = async (player) => {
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
    };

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
                                className="w-9 h-9 rounded-xl object-cover border border-white/10 bg-admin-navy shrink-0"
                            />
                        ) : (
                            <div className="w-9 h-9 rounded-xl bg-admin-navy border border-white/10 flex items-center justify-center text-xs font-bold text-admin-green shrink-0">
                                {String(row.name || 'P').slice(0, 2).toUpperCase()}
                            </div>
                        )}
                        <div className="min-w-0">
                            <p className="text-xs font-bold text-white truncate max-w-[190px]">{row.name}</p>
                            <p className="text-[11px] text-slate-400 truncate max-w-[200px]">
                                {[row.battingStyle, row.bowlingStyle].filter(Boolean).join(' • ') ||
                                    (row.orgIPLTeam26 ? `IPL: ${row.orgIPLTeam26}` : 'Permanent Master Record')}
                            </p>
                        </div>
                    </div>
                )
            },
            {
                key: 'globalPlayerId',
                label: 'Global ID',
                render: (row) => (
                    <div>
                        <span className="font-mono text-xs font-bold text-admin-green">{row.globalPlayerId}</span>
                        {row.playerId && (
                            <p className="text-[10px] font-mono text-slate-400">API ID: {row.playerId}</p>
                        )}
                    </div>
                )
            },
            {
                key: 'country',
                label: 'Country',
                render: (row) => (
                    <div className="flex items-center gap-1.5">
                        <span className="text-xs text-slate-200">{row.country}</span>
                        {row.isOverseas && <StatusBadge label="Overseas" variant="blue" />}
                    </div>
                )
            },
            {
                key: 'role',
                label: 'Role',
                render: (row) => <StatusBadge label={row.role} variant="neutral" />
            },
            {
                key: 'basePrice',
                label: 'Base Price',
                align: 'right',
                render: (row) => (
                    <span className="tabular-nums text-xs font-semibold text-amber-300">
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
                label: 'Actions',
                align: 'right',
                render: (row) => (
                    <div className="inline-flex items-center gap-1.5">
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                openEditModal(row);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] font-semibold text-slate-200"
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
                                'inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold',
                                row.status === 'INACTIVE'
                                    ? 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/30 text-emerald-300'
                                    : 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-500/30 text-amber-300'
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
        []
    );

    if (loading && !stats && players.length === 0) {
        return <LoadingState label="Loading Global Player Master catalog..." />;
    }

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge label="Master Identity Registry" variant="green" />
                        <StatusBadge label="Reusable Across Seasons" variant="blue" />
                    </div>
                    <h2 className="text-xl font-bold text-white tracking-tight">Global Player Master</h2>
                    <p className="text-xs text-slate-400">
                        Manage permanent player identities, styles, roles, and active status cleanly separated from season auction history and points.
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                    <button
                        type="button"
                        onClick={loadDirectory}
                        disabled={loading}
                        className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-200"
                    >
                        <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                        <span>Refresh</span>
                    </button>
                    <button
                        type="button"
                        onClick={openCreateModal}
                        className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-admin-green hover:bg-emerald-400 text-slate-950 text-xs font-bold transition-colors"
                    >
                        <Plus size={15} />
                        <span>Add Global Player</span>
                    </button>
                </div>
            </div>

            {error && (
                <div className="p-4 rounded-xl bg-red-500/15 border border-red-500/30 text-red-200 text-xs font-semibold flex items-center gap-2">
                    <AlertTriangle size={16} />
                    <span>{error}</span>
                </div>
            )}

            {feedback && (
                <div
                    className={cn(
                        'p-4 rounded-xl border text-xs font-semibold flex items-center gap-2',
                        feedback.success
                            ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-200'
                            : 'bg-red-500/15 border-red-500/30 text-red-200'
                    )}
                >
                    {feedback.success ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
                    <span>{feedback.message}</span>
                </div>
            )}

            {/* Dashboard KPI Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <StatCard
                    label="Total Global Players"
                    value={stats?.total ?? 0}
                    subtext={`${stats?.active ?? 0} Active • ${stats?.inactive ?? 0} Inactive`}
                    icon={Globe}
                    accent="green"
                />
                <StatCard
                    label="Countries Represented"
                    value={stats?.byCountry?.length ?? 0}
                    subtext={`${stats?.domestic ?? 0} Domestic • ${stats?.overseas ?? 0} Overseas`}
                    icon={Plane}
                    accent="blue"
                />
                <StatCard
                    label="Role Distribution"
                    value={stats?.byRole?.map((r) => `${r.role.split(' ')[0]}: ${r.count}`).slice(0, 2).join(' · ') || '—'}
                    subtext={stats?.byRole?.map((r) => `${r.role}: ${r.count}`).slice(2).join(' · ') || 'By primary playing role'}
                    icon={Users}
                    accent="gold"
                />
                <StatCard
                    label="Recently Added"
                    value={stats?.recentlyAdded?.[0]?.name || '—'}
                    subtext={
                        stats?.recentlyAdded?.[0]
                            ? `${stats.recentlyAdded[0].globalPlayerId} (${stats.recentlyAdded[0].role})`
                            : 'No players yet'
                    }
                    icon={Clock}
                    accent="blue"
                />
            </div>

            {/* Interactive Country & Role Chips + Recent Strip */}
            {stats && (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                    <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-4 space-y-2.5">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">By Country</p>
                        <div className="flex flex-wrap gap-1.5">
                            {stats.byCountry?.slice(0, 10).map((item) => (
                                <button
                                    key={item.country}
                                    type="button"
                                    onClick={() => {
                                        setPage(1);
                                        setCountryFilter((prev) => (prev === item.country ? 'ALL' : item.country));
                                    }}
                                    className={cn(
                                        'px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors',
                                        countryFilter === item.country
                                            ? 'bg-admin-green/15 text-admin-green border-admin-green/40'
                                            : 'bg-admin-navy text-slate-300 border-white/10 hover:border-white/25'
                                    )}
                                >
                                    {item.country} ({item.count})
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-4 space-y-2.5">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">By Role</p>
                        <div className="flex flex-wrap gap-1.5">
                            {stats.byRole?.map((item) => (
                                <button
                                    key={item.role}
                                    type="button"
                                    onClick={() => {
                                        setPage(1);
                                        setRoleFilter((prev) => (prev === item.role ? 'ALL' : item.role));
                                    }}
                                    className={cn(
                                        'px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors',
                                        roleFilter === item.role
                                            ? 'bg-admin-green/15 text-admin-green border-admin-green/40'
                                            : 'bg-admin-navy text-slate-300 border-white/10 hover:border-white/25'
                                    )}
                                >
                                    {item.role} ({item.count})
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-4 space-y-2.5">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Recently Added Master Records</p>
                        <div className="flex flex-wrap gap-1.5">
                            {stats.recentlyAdded?.slice(0, 5).map((p) => (
                                <span
                                    key={p._id}
                                    className="px-2.5 py-1 rounded-lg bg-admin-navy border border-white/10 text-[11px] text-slate-200"
                                >
                                    {p.name} <span className="text-admin-green font-mono">({p.globalPlayerId})</span>
                                </span>
                            ))}
                        </div>
                    </div>
                </div>
            )}

            {/* Filter Toolbar */}
            <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="relative flex-1 min-w-[220px]">
                    <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input
                        type="text"
                        value={searchInput}
                        onChange={(e) => setSearchInput(e.target.value)}
                        placeholder="Search by player name, GPM code, or API player ID..."
                        className="w-full pl-9 pr-3.5 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-admin-green/60"
                    />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <select
                        value={countryFilter}
                        onChange={(e) => {
                            setPage(1);
                            setCountryFilter(e.target.value);
                        }}
                        className="bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
                    >
                        <option value="ALL">All Countries</option>
                        {(stats?.countries || []).map((c) => (
                            <option key={c} value={c}>
                                {c}
                            </option>
                        ))}
                    </select>

                    <select
                        value={roleFilter}
                        onChange={(e) => {
                            setPage(1);
                            setRoleFilter(e.target.value);
                        }}
                        className="bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
                    >
                        <option value="ALL">All Roles</option>
                        {ROLE_OPTIONS.map((r) => (
                            <option key={r} value={r}>
                                {r}
                            </option>
                        ))}
                    </select>

                    <select
                        value={overseasFilter}
                        onChange={(e) => {
                            setPage(1);
                            setOverseasFilter(e.target.value);
                        }}
                        className="bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
                    >
                        <option value="ALL">Domestic + Overseas</option>
                        <option value="false">Domestic Only</option>
                        <option value="true">Overseas Only</option>
                    </select>

                    <select
                        value={statusFilter}
                        onChange={(e) => {
                            setPage(1);
                            setStatusFilter(e.target.value);
                        }}
                        className="bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
                    >
                        <option value="ALL">All Statuses</option>
                        <option value="ACTIVE">ACTIVE Only</option>
                        <option value="INACTIVE">INACTIVE Only</option>
                    </select>

                    <select
                        value={sortBy}
                        onChange={(e) => {
                            setPage(1);
                            setSortBy(e.target.value);
                        }}
                        className="bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
                    >
                        <option value="name_asc">Name (A–Z)</option>
                        <option value="name_desc">Name (Z–A)</option>
                        <option value="newest">Recently Added</option>
                        <option value="basePrice_desc">Base Price (High–Low)</option>
                        <option value="srNo_asc">Original Roster Order</option>
                    </select>
                </div>
            </div>

            {/* Player Directory Table */}
            <DataTable
                columns={columns}
                data={players}
                keyField="_id"
                loading={loading}
                emptyTitle="No Global Players Matched"
                emptyDescription="No players matched your filters, or run the initial 250-player migration / add players manually."
            />

            {/* Pagination Footer */}
            <div className="flex flex-wrap items-center justify-between gap-3 px-2 text-xs text-slate-400">
                <span>
                    Showing {players.length} of <strong className="text-white">{total}</strong> global player(s) • Page{' '}
                    <strong className="text-white">{page}</strong> / {totalPages}
                </span>
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        disabled={page <= 1 || loading}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-admin-card border border-white/10 text-slate-200 disabled:opacity-40"
                    >
                        <ChevronLeft size={14} /> Prev
                    </button>
                    <button
                        type="button"
                        disabled={page >= totalPages || loading}
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-admin-card border border-white/10 text-slate-200 disabled:opacity-40"
                    >
                        Next <ChevronRight size={14} />
                    </button>
                </div>
            </div>

            {/* Create / Edit Modal */}
            {modalMode && (
                <div
                    className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
                    role="dialog"
                    aria-modal="true"
                >
                    <div className="bg-admin-card border border-white/10 rounded-2xl max-w-2xl w-full p-6 shadow-2xl space-y-5 my-8">
                        <div className="flex items-start justify-between gap-3">
                            <div>
                                <p className="text-[11px] font-bold uppercase tracking-wider text-admin-green">
                                    {modalMode === 'CREATE' ? 'New Master Record' : `Editing ${editingCode}`}
                                </p>
                                <h3 className="text-lg font-bold text-white">
                                    {modalMode === 'CREATE' ? 'Add Player to Global Master' : 'Edit Global Player Profile'}
                                </h3>
                            </div>
                            <button
                                type="button"
                                onClick={() => !submittingForm && setModalMode(null)}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/5"
                            >
                                <XIcon size={16} />
                            </button>
                        </div>

                        {modalMode === 'EDIT' && (
                            <div className="p-3 rounded-xl bg-blue-500/10 border border-blue-500/25 text-blue-200 text-xs flex items-start gap-2">
                                <ShieldCheck size={16} className="shrink-0 mt-0.5 text-blue-400" />
                                <span>
                                    Permanent profile fields update the Global Master only. Historical Season 1 &amp; Season 2+ sold prices, team ownership, Playing XI, points, and match statistics are never overwritten.
                                </span>
                            </div>
                        )}

                        {formError && (
                            <div className="p-3 rounded-xl bg-red-500/15 border border-red-500/30 text-red-200 text-xs font-semibold space-y-2">
                                <div className="flex items-center gap-2">
                                    <AlertTriangle size={15} className="shrink-0" />
                                    <span>{formError}</span>
                                </div>
                                {canConfirmDistinct && (
                                    <label className="flex items-center gap-2 text-amber-200 font-normal cursor-pointer pt-1">
                                        <input
                                            type="checkbox"
                                            checked={confirmDistinctIdentity}
                                            onChange={(e) => setConfirmDistinctIdentity(e.target.checked)}
                                            className="rounded border-amber-400/50 bg-admin-navy"
                                        />
                                        <span>Confirm this is a distinct cricketer (not a duplicate), then click Save again.</span>
                                    </label>
                                )}
                            </div>
                        )}

                        <form onSubmit={handleSubmitForm} className="space-y-4">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <label className="block space-y-1">
                                    <span className="text-[11px] font-semibold text-slate-400">Player Name *</span>
                                    <input
                                        type="text"
                                        required
                                        value={form.name}
                                        onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                                        placeholder="e.g. Virat Kohli"
                                        className="w-full px-3.5 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                                    />
                                </label>
                                <label className="block space-y-1">
                                    <span className="text-[11px] font-semibold text-slate-400">Country / Nationality *</span>
                                    <input
                                        type="text"
                                        required
                                        value={form.country}
                                        onChange={(e) => handleCountryChange(e.target.value)}
                                        placeholder="e.g. India"
                                        className="w-full px-3.5 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                                    />
                                </label>
                                <label className="block space-y-1">
                                    <span className="text-[11px] font-semibold text-slate-400">Playing Role *</span>
                                    <select
                                        value={form.role}
                                        onChange={(e) => setForm((p) => ({ ...p, role: e.target.value }))}
                                        className="w-full px-3.5 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                                    >
                                        {ROLE_OPTIONS.map((r) => (
                                            <option key={r} value={r}>
                                                {r}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <label className="block space-y-1">
                                    <span className="text-[11px] font-semibold text-slate-400">Default Base Price (₹ Cr)</span>
                                    <input
                                        type="number"
                                        step="0.05"
                                        min="0"
                                        value={form.basePrice}
                                        onChange={(e) => setForm((p) => ({ ...p, basePrice: e.target.value }))}
                                        className="w-full px-3.5 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                                    />
                                </label>
                                <label className="block space-y-1">
                                    <span className="text-[11px] font-semibold text-slate-400">Batting Style</span>
                                    <input
                                        type="text"
                                        value={form.battingStyle}
                                        onChange={(e) => setForm((p) => ({ ...p, battingStyle: e.target.value }))}
                                        placeholder="e.g. Right-handed"
                                        className="w-full px-3.5 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                                    />
                                </label>
                                <label className="block space-y-1">
                                    <span className="text-[11px] font-semibold text-slate-400">Bowling Style</span>
                                    <input
                                        type="text"
                                        value={form.bowlingStyle}
                                        onChange={(e) => setForm((p) => ({ ...p, bowlingStyle: e.target.value }))}
                                        placeholder="e.g. Right-arm fast"
                                        className="w-full px-3.5 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                                    />
                                </label>
                                <label className="block space-y-1">
                                    <span className="text-[11px] font-semibold text-slate-400">External API Player ID</span>
                                    <input
                                        type="text"
                                        value={form.playerId}
                                        onChange={(e) => setForm((p) => ({ ...p, playerId: e.target.value }))}
                                        placeholder="Stable external points ID (optional)"
                                        className="w-full px-3.5 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white font-mono"
                                    />
                                </label>
                                <label className="block space-y-1">
                                    <span className="text-[11px] font-semibold text-slate-400">Profile Image URL</span>
                                    <input
                                        type="text"
                                        value={form.image}
                                        onChange={(e) => setForm((p) => ({ ...p, image: e.target.value }))}
                                        placeholder="https://..."
                                        className="w-full px-3.5 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                                    />
                                </label>
                                <label className="block space-y-1">
                                    <span className="text-[11px] font-semibold text-slate-400">Default Auction Set</span>
                                    <input
                                        type="number"
                                        min="0"
                                        value={form.set}
                                        onChange={(e) => setForm((p) => ({ ...p, set: e.target.value }))}
                                        className="w-full px-3.5 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                                    />
                                </label>
                                <label className="block space-y-1">
                                    <span className="text-[11px] font-semibold text-slate-400">IPL Franchise Tag (Optional)</span>
                                    <input
                                        type="text"
                                        value={form.orgIPLTeam26}
                                        onChange={(e) => setForm((p) => ({ ...p, orgIPLTeam26: e.target.value }))}
                                        placeholder="e.g. RCB, MI, CSK"
                                        className="w-full px-3.5 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                                    />
                                </label>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
                                <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                                    <input
                                        type="checkbox"
                                        checked={form.isOverseas}
                                        onChange={(e) => setForm((p) => ({ ...p, isOverseas: e.target.checked }))}
                                        className="rounded border-white/20 bg-admin-navy text-admin-green"
                                    />
                                    <span>Overseas Player</span>
                                </label>

                                <input
                                    type="text"
                                    value={form.reason}
                                    onChange={(e) => setForm((p) => ({ ...p, reason: e.target.value }))}
                                    placeholder="Audit note / reason (optional)..."
                                    className="flex-1 min-w-[200px] px-3 py-1.5 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                                />
                            </div>

                            <div className="flex justify-end gap-2.5 pt-2">
                                <button
                                    type="button"
                                    disabled={submittingForm}
                                    onClick={() => setModalMode(null)}
                                    className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-300"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={submittingForm}
                                    className="px-5 py-2 rounded-xl bg-admin-green hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-xs font-bold"
                                >
                                    {submittingForm
                                        ? 'Saving...'
                                        : modalMode === 'CREATE'
                                        ? 'Create Global Player'
                                        : 'Save Profile Changes'}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Status Toggle Confirm Dialog (Never Permanently Deletes Referenced Players) */}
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
                        ? `Archiving marks this player INACTIVE so they cannot be selected into newly created season pools by default. Referenced by ${statusTarget?.refs?.referencedSeasonsCount ?? 0} historical/active season(s) — existing season records stay untouched.`
                        : 'Reactivating returns this player to ACTIVE status so admins can select them for upcoming season pools.'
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
                    placeholder="Reason for status change (optional)..."
                    className="w-full px-3 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                />
            </ConfirmDialog>
        </div>
    );
};

export default GlobalPlayersPage;
