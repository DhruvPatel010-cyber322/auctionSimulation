import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Trophy, Plus, Edit2, Layers, Archive, RotateCcw } from 'lucide-react';
import { useAdminContext } from '../components/admin/AdminContext';
import PageHeader from '../components/admin/PageHeader';
import DataTable from '../components/admin/DataTable';
import StatusBadge from '../components/admin/StatusBadge';
import EmptyState from '../components/admin/EmptyState';
import ConfirmDialog from '../components/admin/ConfirmDialog';
import CreateParentTournamentModal from '../components/admin/CreateParentTournamentModal';
import EditParentTournamentModal from '../components/EditParentTournamentModal';
import { PageErrorState } from '../components/FormFeedback';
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
    const [statusTarget, setStatusTarget] = useState(null);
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
                                className="w-9 h-9 rounded-lg object-cover border border-[#E2E8F0] shrink-0"
                            />
                        ) : (
                            <div className="w-9 h-9 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] flex items-center justify-center text-[#059669] shrink-0">
                                <Trophy size={16} />
                            </div>
                        )}
                        <div className="min-w-0">
                            <p className="font-semibold text-[#111827] truncate max-w-[220px]">{t.name}</p>
                            {t.description && (
                                <p className="text-xs text-[#64748B] truncate max-w-[260px]">{t.description}</p>
                            )}
                        </div>
                    </div>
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
                    <span className="text-sm text-[#111827] tabular-nums">
                        {t.seasonsCount ?? (t.seasons || []).length} total{' '}
                        <span className="text-xs text-[#64748B]">({t.activeSeasonsCount ?? 0} active)</span>
                    </span>
                )
            },
            {
                key: 'updatedAt',
                label: 'Updated',
                render: (t) => (
                    <span className="text-xs text-[#64748B] tabular-nums">
                        {formatDisplayDate(t.updatedAt || t.createdAt)}
                    </span>
                )
            },
            {
                key: 'actions',
                label: '',
                align: 'right',
                render: (t) => {
                    const st = t.status || 'ACTIVE';
                    return (
                        <div className="inline-flex items-center gap-2">
                            <button
                                type="button"
                                onClick={() => navigate(`/admin/tournaments/${t._id}/seasons`)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#059669] hover:bg-[#047857] text-white text-xs font-medium transition-colors"
                            >
                                <Layers size={13} /> Open Seasons
                            </button>
                            <button
                                type="button"
                                onClick={() => setEditingTournament(t)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#111827] text-xs font-medium transition-colors"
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
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white hover:bg-amber-50 border border-[#E2E8F0] text-[#64748B] hover:text-[#D97706] text-xs font-medium transition-colors"
                                    title="Archive tournament"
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
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white hover:bg-emerald-50 border border-[#E2E8F0] text-[#059669] text-xs font-medium transition-colors"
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
            <PageHeader
                title="Tournaments"
                description="Parent league containers holding independent child seasons."
                actions={
                    <button
                        type="button"
                        onClick={() => setShowCreateModal(true)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] text-white text-sm font-medium transition-colors"
                    >
                        <Plus size={16} />
                        <span>Create Tournament</span>
                    </button>
                }
            />

            {(error || actionError) && (
                <PageErrorState
                    title="Tournament action error"
                    message={actionError || error}
                    onRetry={() => {
                        setActionError('');
                        refreshContext(true);
                    }}
                    retrying={loading}
                    onDismiss={actionError ? () => setActionError('') : null}
                />
            )}

            {!loading && parentTournaments.length === 0 ? (
                <EmptyState
                    icon={Trophy}
                    title="No parent tournaments found"
                    description="Create your first tournament to organize seasons, franchise budgets, auctions, and points tables."
                    action={
                        <button
                            type="button"
                            onClick={() => setShowCreateModal(true)}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] text-white text-sm font-medium"
                        >
                            <Plus size={15} /> Create First Tournament
                        </button>
                    }
                />
            ) : (
                <DataTable
                    columns={columns}
                    data={filteredTournaments}
                    loading={loading}
                    searchable
                    searchPlaceholder="Search tournaments..."
                    searchKeys={['name', 'slug', 'description', 'status']}
                    headerActions={
                        <div className="flex items-center gap-1 bg-white border border-[#E2E8F0] rounded-lg p-0.5">
                            {STATUS_FILTERS.map((st) => (
                                <button
                                    key={st}
                                    type="button"
                                    onClick={() => setStatusFilter(st)}
                                    className={cn(
                                        'px-2.5 py-1 rounded-md text-xs font-medium transition-colors',
                                        statusFilter === st
                                            ? 'bg-[#059669] text-white'
                                            : 'text-[#64748B] hover:text-[#111827]'
                                    )}
                                >
                                    {st}
                                </button>
                            ))}
                        </div>
                    }
                    emptyTitle="No matching tournaments"
                    emptyDescription="Clear the filter or search query to view all tournaments."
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
                    className="w-full bg-white border border-[#E2E8F0] rounded-lg px-3 py-2 text-sm text-[#111827] placeholder-[#94A3B8] focus:outline-none focus:border-[#059669]"
                />
            </ConfirmDialog>
        </div>
    );
};

export default AdminTournamentsPage;
