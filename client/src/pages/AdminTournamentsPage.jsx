import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Trophy, Plus, Edit2, Layers, Archive, RotateCcw, AlertTriangle } from 'lucide-react';
import { useAdminContext } from '../components/admin/AdminContext';
import DataTable from '../components/admin/DataTable';
import StatusBadge from '../components/admin/StatusBadge';
import EmptyState from '../components/admin/EmptyState';
import ConfirmDialog from '../components/admin/ConfirmDialog';
import CreateParentTournamentModal from '../components/admin/CreateParentTournamentModal';
import EditParentTournamentModal from '../components/EditParentTournamentModal';
import { updateAdminParentTournament } from '../services/api';
import { formatDisplayDate } from '../utils/seasonStatus';
import { cn } from '../lib/utils';

const STATUS_FILTERS = ['ALL', 'ACTIVE', 'INACTIVE', 'ARCHIVED'];

const AdminTournamentsPage = () => {
    const navigate = useNavigate();
    const { parentTournaments, loading, error, refreshContext } = useAdminContext();

    const [statusFilter, setStatusFilter] = useState('ALL');
    const [showCreateModal, setShowCreateModal] = useState(false);
    const [editingTournament, setEditingTournament] = useState(null);
    const [statusTarget, setStatusTarget] = useState(null); // { tournament, nextStatus }
    const [statusReason, setStatusReason] = useState('');
    const [updatingStatus, setUpdatingStatus] = useState(false);
    const [actionError, setActionError] = useState('');

    const filteredTournaments = useMemo(() => {
        if (statusFilter === 'ALL') return parentTournaments;
        return parentTournaments.filter((t) => (t.status || 'ACTIVE') === statusFilter);
    }, [parentTournaments, statusFilter]);

    const handleConfirmStatusChange = async () => {
        if (!statusTarget?.tournament?._id) return;
        setUpdatingStatus(true);
        setActionError('');
        try {
            await updateAdminParentTournament(statusTarget.tournament._id, {
                status: statusTarget.nextStatus,
                reason: statusReason.trim() || `Admin changed tournament status to ${statusTarget.nextStatus}`
            });
            setStatusTarget(null);
            setStatusReason('');
            await refreshContext(true);
        } catch (err) {
            setActionError(err.response?.data?.message || err.message || 'Failed to update tournament status.');
        } finally {
            setUpdatingStatus(false);
        }
    };

    const columns = useMemo(
        () => [
            {
                key: 'name',
                label: 'Tournament',
                render: (t) => (
                    <div className="flex items-center gap-3 min-w-0">
                        {t.logo ? (
                            <img
                                src={t.logo}
                                alt={t.name}
                                className="w-9 h-9 rounded-xl object-cover border border-white/10 shrink-0"
                            />
                        ) : (
                            <div className="w-9 h-9 rounded-xl bg-admin-navy border border-white/10 flex items-center justify-center text-admin-gold shrink-0">
                                <Trophy size={16} />
                            </div>
                        )}
                        <div className="min-w-0">
                            <p className="font-semibold text-white truncate max-w-[200px]">{t.name}</p>
                            <p className="text-[11px] font-mono text-slate-400 truncate max-w-[180px]">
                                {t.slug || '—'}
                            </p>
                        </div>
                    </div>
                )
            },
            {
                key: 'description',
                label: 'Description',
                render: (t) => (
                    <span className="text-xs text-slate-400 truncate block max-w-[240px]">
                        {t.description || '—'}
                    </span>
                )
            },
            {
                key: 'status',
                label: 'Status',
                render: (t) => {
                    const st = t.status || 'ACTIVE';
                    return (
                        <StatusBadge
                            label={st}
                            variant={st === 'ACTIVE' ? 'green' : st === 'INACTIVE' ? 'gold' : 'neutral'}
                        />
                    );
                }
            },
            {
                key: 'seasonsCount',
                label: 'Seasons',
                numeric: true,
                render: (t) => (
                    <span className="text-xs text-slate-200 tabular-nums">
                        {t.seasonsCount ?? (t.seasons || []).length} total{' '}
                        <span className="text-slate-400">({t.activeSeasonsCount ?? 0} active)</span>
                    </span>
                )
            },
            {
                key: 'updatedAt',
                label: 'Created / Updated',
                render: (t) => (
                    <div className="text-[11px] text-slate-400 tabular-nums">
                        <div>Created: {formatDisplayDate(t.createdAt)}</div>
                        <div>Updated: {formatDisplayDate(t.updatedAt)}</div>
                    </div>
                )
            },
            {
                key: 'actions',
                label: 'Actions',
                align: 'right',
                render: (t) => {
                    const st = t.status || 'ACTIVE';
                    return (
                        <div className="inline-flex items-center gap-1.5">
                            <button
                                type="button"
                                onClick={() => navigate(`/admin/tournaments/${t._id}/seasons`)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-admin-green/15 hover:bg-admin-green/25 border border-admin-green/30 text-admin-green text-xs font-semibold transition-colors"
                            >
                                <Layers size={12} /> Open Seasons
                            </button>
                            <button
                                type="button"
                                onClick={() => setEditingTournament(t)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 text-xs font-semibold transition-colors"
                            >
                                <Edit2 size={12} /> Edit
                            </button>
                            {st !== 'ARCHIVED' ? (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setActionError('');
                                        setStatusTarget({ tournament: t, nextStatus: 'ARCHIVED' });
                                    }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/25 text-amber-300 text-xs font-semibold transition-colors"
                                    title="Archive tournament (non-destructive)"
                                >
                                    <Archive size={12} /> Archive
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setActionError('');
                                        setStatusTarget({ tournament: t, nextStatus: 'ACTIVE' });
                                    }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/25 text-blue-300 text-xs font-semibold transition-colors"
                                >
                                    <RotateCcw size={12} /> Restore
                                </button>
                            )}
                        </div>
                    );
                }
            }
        ],
        [navigate]
    );

    return (
        <div className="space-y-6">
            {/* Top Bar */}
            <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
                <div>
                    <h2 className="text-xl font-bold text-white tracking-tight">Parent Tournament Directory</h2>
                    <p className="mt-1 text-sm text-slate-400">
                        Each parent tournament represents an independent IPL league series containing multiple isolated seasons.
                    </p>
                </div>

                <button
                    type="button"
                    onClick={() => setShowCreateModal(true)}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-admin-green hover:bg-emerald-600 text-slate-950 text-xs font-bold transition-colors"
                >
                    <Plus size={15} />
                    <span>Create Parent Tournament</span>
                </button>
            </div>

            {(error || actionError) && (
                <div className="p-4 rounded-2xl bg-red-500/15 border border-red-500/30 text-red-200 text-xs font-semibold flex items-center gap-2">
                    <AlertTriangle size={16} className="shrink-0" />
                    <span>{actionError || error}</span>
                </div>
            )}

            {/* Status Filter Pills */}
            <div className="flex flex-wrap items-center gap-2">
                {STATUS_FILTERS.map((st) => (
                    <button
                        key={st}
                        type="button"
                        onClick={() => setStatusFilter(st)}
                        className={cn(
                            'px-3.5 py-1.5 rounded-xl text-xs font-semibold border transition-colors',
                            statusFilter === st
                                ? 'bg-admin-green/15 text-admin-green border-admin-green/35'
                                : 'bg-admin-card text-slate-400 border-white/[0.08] hover:text-white'
                        )}
                    >
                        {st}
                    </button>
                ))}
            </div>

            {!loading && parentTournaments.length === 0 ? (
                <EmptyState
                    icon={Trophy}
                    title="No parent tournaments found"
                    description="Create your first tournament to organize seasons, franchise budgets, auctions, and points tables."
                    action={
                        <button
                            type="button"
                            onClick={() => setShowCreateModal(true)}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-admin-green hover:bg-emerald-600 text-slate-950 text-xs font-bold"
                        >
                            <Plus size={14} /> Create First Tournament
                        </button>
                    }
                />
            ) : (
                <DataTable
                    columns={columns}
                    data={filteredTournaments}
                    loading={loading}
                    searchable
                    searchPlaceholder="Search by tournament name, slug, or description..."
                    searchKeys={['name', 'slug', 'description', 'status']}
                    emptyTitle="No matching tournaments"
                    emptyDescription="Try clearing the status filter or search query."
                />
            )}

            <CreateParentTournamentModal
                open={showCreateModal}
                onClose={() => setShowCreateModal(false)}
                onCreated={async (created) => {
                    await refreshContext(true);
                    if (created?._id) {
                        navigate(`/admin/tournaments/${created._id}/seasons`);
                    }
                }}
            />

            {editingTournament && (
                <EditParentTournamentModal
                    tournament={editingTournament}
                    onClose={() => setEditingTournament(null)}
                    onSaved={() => refreshContext(true)}
                />
            )}

            <ConfirmDialog
                open={Boolean(statusTarget)}
                title={
                    statusTarget?.nextStatus === 'ARCHIVED'
                        ? `Archive "${statusTarget?.tournament?.name}"?`
                        : `Activate "${statusTarget?.tournament?.name}"?`
                }
                description={
                    statusTarget?.nextStatus === 'ARCHIVED'
                        ? 'Archiving marks the parent tournament ARCHIVED without deleting any seasons, squads, or historical records.'
                        : 'Restores parent tournament status back to ACTIVE.'
                }
                confirmLabel={statusTarget?.nextStatus === 'ARCHIVED' ? 'Archive Tournament' : 'Activate Tournament'}
                variant={statusTarget?.nextStatus === 'ARCHIVED' ? 'gold' : 'green'}
                loading={updatingStatus}
                onConfirm={handleConfirmStatusChange}
                onCancel={() => {
                    setStatusTarget(null);
                    setStatusReason('');
                }}
            >
                <input
                    type="text"
                    value={statusReason}
                    onChange={(e) => setStatusReason(e.target.value)}
                    placeholder="Audit reason (optional)..."
                    className="w-full bg-admin-navy border border-white/10 rounded-xl px-3.5 py-2 text-xs text-white focus:outline-none focus:border-admin-green/60"
                />
            </ConfirmDialog>
        </div>
    );
};

export default AdminTournamentsPage;
