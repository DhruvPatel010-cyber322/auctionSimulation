import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
    Users,
    UserMinus,
    Edit2,
    Eye,
    RefreshCw,
    AlertTriangle,
    CheckCircle2,
    ArrowLeft,
    ChevronLeft,
    ChevronRight,
    Search
} from 'lucide-react';
import { useAdminContext } from '../../components/admin/AdminContext';
import {
    getSeasonTeamsAndUsers,
    assignSeasonTeam,
    unassignSeasonTeam
} from '../../services/api';
import PageHeader from '../../components/admin/PageHeader';
import StatusBadge from '../../components/admin/StatusBadge';
import DataTable from '../../components/admin/DataTable';
import DetailDrawer from '../../components/admin/DetailDrawer';
import ConfirmDialog from '../../components/admin/ConfirmDialog';
import EmptyState from '../../components/admin/EmptyState';
import LoadingState from '../../components/admin/LoadingState';
import UserAssignmentModal from '../../components/admin/UserAssignmentModal';
import { formatDisplayDate } from '../../utils/seasonStatus';
import { cn } from '../../lib/utils';

const STATUS_FILTERS = ['ALL', 'ASSIGNED', 'UNASSIGNED'];
const SORT_OPTIONS = [
    { value: 'NAME_ASC', label: 'Name (A–Z)' },
    { value: 'JOINED_DESC', label: 'Recently Joined' },
    { value: 'TEAM_ASC', label: 'Team Code' },
    { value: 'STATUS', label: 'Assignment Status' }
];
const PAGE_SIZE = 15;

const UserManagementPage = () => {
    const { selectedParent, selectedSeason, selectedSeasonId } = useAdminContext();

    const [participants, setParticipants] = useState([]);
    const [teams, setTeams] = useState([]);
    const [selectionMode, setSelectionMode] = useState('USER_CHOICE');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [successMsg, setSuccessMsg] = useState('');

    const [statusFilter, setStatusFilter] = useState('ALL');
    const [searchQuery, setSearchQuery] = useState('');
    const [sortBy, setSortBy] = useState('NAME_ASC');
    const [page, setPage] = useState(1);

    const [assignTarget, setAssignTarget] = useState(null);
    const [unassignTarget, setUnassignTarget] = useState(null);
    const [unassignSubmitting, setUnassignSubmitting] = useState(false);
    const [detailUser, setDetailUser] = useState(null);

    const isEndedOrClosed =
        selectedSeason?.status === 'CLOSED' ||
        selectedSeason?.status === 'ARCHIVED' ||
        selectedSeason?.seasonPhase === 'SEASON_ENDED';

    const loadParticipants = useCallback(async () => {
        if (!selectedSeasonId) {
            setParticipants([]);
            setTeams([]);
            return;
        }
        setLoading(true);
        setError('');
        try {
            const data = await getSeasonTeamsAndUsers(selectedSeasonId);
            setParticipants(Array.isArray(data?.joinedUsers) ? data.joinedUsers : []);
            setTeams(Array.isArray(data?.teams) ? data.teams : []);
            setSelectionMode(data?.selectionMode || 'USER_CHOICE');
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Failed to load season participants.');
        } finally {
            setLoading(false);
        }
    }, [selectedSeasonId]);

    useEffect(() => {
        const t = setTimeout(() => {
            setPage(1);
            setSearchQuery('');
            setStatusFilter('ALL');
            setDetailUser(null);
            setAssignTarget(null);
            setUnassignTarget(null);
            setSuccessMsg('');
        }, 0);
        loadParticipants();
        return () => clearTimeout(t);
    }, [loadParticipants]);

    const handleAssign = async (userId, teamCode) => {
        if (!selectedSeasonId) throw new Error('No active season selected.');
        setError('');
        setSuccessMsg('');
        await assignSeasonTeam(selectedSeasonId, userId, teamCode.toUpperCase());
        setSuccessMsg(`Assigned user to ${teamCode.toUpperCase()} cleanly.`);
        await loadParticipants();
    };

    const handleConfirmUnassign = async () => {
        if (!selectedSeasonId || !unassignTarget) return;
        setUnassignSubmitting(true);
        setError('');
        setSuccessMsg('');
        try {
            await unassignSeasonTeam(selectedSeasonId, {
                assignmentId: unassignTarget.assignmentId,
                userId: unassignTarget.userId
            });
            setSuccessMsg(`Removed team assignment from ${unassignTarget.username || unassignTarget.name || 'user'}.`);
            setUnassignTarget(null);
            await loadParticipants();
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Failed to unassign team.');
        } finally {
            setUnassignSubmitting(false);
        }
    };

    const filteredAndSorted = useMemo(() => {
        let list = participants;
        if (statusFilter === 'ASSIGNED') {
            list = list.filter((p) => Boolean(p.teamCode));
        } else if (statusFilter === 'UNASSIGNED') {
            list = list.filter((p) => !p.teamCode);
        }

        const q = searchQuery.trim().toLowerCase();
        if (q) {
            list = list.filter((p) =>
                ['username', 'name', 'email', 'teamCode', 'role'].some((key) => {
                    const val = p?.[key];
                    return val !== null && val !== undefined && String(val).toLowerCase().includes(q);
                })
            );
        }

        const copy = [...list];
        copy.sort((a, b) => {
            if (sortBy === 'JOINED_DESC') {
                return new Date(b.joinedAt || 0) - new Date(a.joinedAt || 0);
            }
            if (sortBy === 'TEAM_ASC') {
                return String(a.teamCode || 'ZZZ').localeCompare(String(b.teamCode || 'ZZZ'));
            }
            if (sortBy === 'STATUS') {
                return Number(Boolean(b.teamCode)) - Number(Boolean(a.teamCode));
            }
            return String(a.username || a.name || '').localeCompare(String(b.username || b.name || ''));
        });
        return copy;
    }, [participants, statusFilter, searchQuery, sortBy]);

    const totalPages = Math.max(1, Math.ceil(filteredAndSorted.length / PAGE_SIZE));
    const currentPage = Math.min(page, totalPages);
    const pagedUsers = useMemo(() => {
        const start = (currentPage - 1) * PAGE_SIZE;
        return filteredAndSorted.slice(start, start + PAGE_SIZE);
    }, [filteredAndSorted, currentPage]);

    const columns = useMemo(
        () => [
            {
                key: 'username',
                label: 'User (Global Profile)',
                render: (u) => (
                    <div className="min-w-0">
                        <p className="font-medium text-[#111827] truncate max-w-[180px]">
                            {u.username || u.name || 'User'}
                        </p>
                        {u.email && (
                            <p className="text-xs text-[#64748B] truncate max-w-[220px]">{u.email}</p>
                        )}
                    </div>
                )
            },
            {
                key: 'role',
                label: 'Role',
                render: (u) => (
                    <StatusBadge
                        label={(u.role || 'user').toUpperCase()}
                        variant={u.role === 'admin' ? 'gold' : 'neutral'}
                    />
                )
            },
            {
                key: 'teamCode',
                label: 'Season Membership',
                render: (u) =>
                    u.teamCode ? (
                        <StatusBadge label={u.teamCode} variant="green" />
                    ) : (
                        <StatusBadge label="Lobby" variant="neutral" />
                    )
            },
            {
                key: 'joinedAt',
                label: 'Joined Season',
                render: (u) => (
                    <span className="text-xs text-[#64748B] tabular-nums">
                        {formatDisplayDate(u.joinedAt)}
                    </span>
                )
            },
            {
                key: 'actions',
                label: '',
                align: 'right',
                render: (u) => (
                    <div className="inline-flex items-center gap-2">
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                setDetailUser(u);
                            }}
                            className="p-1.5 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#64748B] hover:text-[#111827]"
                            title="View user details"
                        >
                            <Eye size={13} />
                        </button>
                        <button
                            type="button"
                            disabled={isEndedOrClosed}
                            onClick={(e) => {
                                e.stopPropagation();
                                setAssignTarget(u);
                            }}
                            className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-emerald-50 border border-[#E2E8F0] text-[#059669] text-xs font-medium inline-flex items-center gap-1 disabled:opacity-40"
                        >
                            <Edit2 size={12} /> {u.teamCode ? 'Reassign' : 'Assign'}
                        </button>
                        {u.teamCode && (
                            <button
                                type="button"
                                disabled={isEndedOrClosed}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    setUnassignTarget(u);
                                }}
                                className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-red-50 border border-[#E2E8F0] hover:border-red-200 text-[#DC2626] text-xs font-medium inline-flex items-center gap-1 disabled:opacity-40"
                            >
                                <UserMinus size={12} /> Unassign
                            </button>
                        )}
                    </div>
                )
            }
        ],
        [isEndedOrClosed]
    );

    if (!selectedSeasonId) {
        return (
            <EmptyState
                icon={Users}
                title="No Season Selected"
                description="Select a tournament and season in the top header to manage participants."
                action={
                    <Link
                        to="/admin/tournaments"
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#059669] text-white text-sm font-medium"
                    >
                        <ArrowLeft size={14} /> Open Tournaments
                    </Link>
                }
            />
        );
    }

    const assignedCount = participants.filter((p) => Boolean(p.teamCode)).length;
    const seasonLabel = `${selectedParent?.name || 'Tournament'} — ${selectedSeason?.seasonName || `Season ${selectedSeason?.seasonNumber ?? 1}`}`;

    return (
        <div className="space-y-6">
            <PageHeader
                title="Users"
                description={`${participants.length} participants (${assignedCount} assigned to franchises) · Mode: ${selectionMode}`}
                actions={
                    <button
                        type="button"
                        onClick={loadParticipants}
                        disabled={loading}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-sm font-medium text-[#111827]"
                    >
                        <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh
                    </button>
                }
            />

            {error && (
                <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-[#DC2626] text-xs font-medium flex items-center gap-2">
                    <AlertTriangle size={15} className="shrink-0" />
                    <span>{error}</span>
                </div>
            )}

            {successMsg && (
                <div className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium flex items-center gap-2">
                    <CheckCircle2 size={15} className="shrink-0" />
                    <span>{successMsg}</span>
                </div>
            )}

            {/* Search, Filters & Sort Controls */}
            <div className="bg-white border border-[#E2E8F0] rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 flex-1">
                    <div className="relative min-w-[220px] flex-1 max-w-sm">
                        <Search
                            size={14}
                            className="absolute left-3 top-1/2 -translate-y-1/2 text-[#64748B] pointer-events-none"
                        />
                        <input
                            type="text"
                            value={searchQuery}
                            onChange={(e) => {
                                setSearchQuery(e.target.value);
                                setPage(1);
                            }}
                            placeholder="Search username, email, or team..."
                            className="w-full h-9 pl-9 pr-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-sm text-[#111827] placeholder-[#94A3B8] focus:outline-none focus:border-[#059669]"
                        />
                    </div>

                    <div className="flex items-center gap-1 bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg p-0.5">
                        {STATUS_FILTERS.map((f) => (
                            <button
                                key={f}
                                type="button"
                                onClick={() => {
                                    setStatusFilter(f);
                                    setPage(1);
                                }}
                                className={cn(
                                    'px-2.5 py-1 rounded-md text-xs font-medium transition-colors',
                                    statusFilter === f
                                        ? 'bg-[#059669] text-white'
                                        : 'text-[#64748B] hover:text-[#111827]'
                                )}
                            >
                                {f}
                            </button>
                        ))}
                    </div>
                </div>

                <div className="flex items-center gap-2">
                    <span className="text-xs text-[#64748B] tabular-nums">
                        {filteredAndSorted.length} matched
                    </span>
                    <select
                        value={sortBy}
                        onChange={(e) => {
                            setSortBy(e.target.value);
                            setPage(1);
                        }}
                        className="h-9 px-3 rounded-lg bg-white border border-[#E2E8F0] text-xs font-medium text-[#111827]"
                    >
                        {SORT_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                                {opt.label}
                            </option>
                        ))}
                    </select>
                </div>
            </div>

            {loading && participants.length === 0 ? (
                <LoadingState label="Loading season participants..." />
            ) : (
                <>
                    <DataTable
                        columns={columns}
                        data={pagedUsers}
                        keyField="assignmentId"
                        onRowClick={setDetailUser}
                        emptyTitle={searchQuery ? 'No matching participants' : 'No participants in this season'}
                        emptyDescription={
                            searchQuery
                                ? 'Adjust your search query or status filter.'
                                : 'Users will appear here once they join this season using its access code.'
                        }
                    />

                    {totalPages > 1 && (
                        <div className="flex items-center justify-between text-xs text-[#64748B]">
                            <span className="tabular-nums">
                                Page {currentPage} of {totalPages} ({filteredAndSorted.length} participants)
                            </span>
                            <div className="inline-flex items-center gap-2">
                                <button
                                    type="button"
                                    disabled={currentPage <= 1}
                                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                                    className="px-2.5 py-1.5 rounded-lg bg-white border border-[#E2E8F0] text-[#111827] disabled:opacity-40 inline-flex items-center gap-1"
                                >
                                    <ChevronLeft size={13} /> Prev
                                </button>
                                <button
                                    type="button"
                                    disabled={currentPage >= totalPages}
                                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                                    className="px-2.5 py-1.5 rounded-lg bg-white border border-[#E2E8F0] text-[#111827] disabled:opacity-40 inline-flex items-center gap-1"
                                >
                                    Next <ChevronRight size={13} />
                                </button>
                            </div>
                        </div>
                    )}
                </>
            )}

            <UserAssignmentModal
                open={Boolean(assignTarget)}
                user={assignTarget}
                teams={teams}
                seasonLabel={seasonLabel}
                onAssign={handleAssign}
                onClose={() => setAssignTarget(null)}
            />

            <ConfirmDialog
                open={Boolean(unassignTarget)}
                title="Confirm Team Unassignment"
                description={`Remove ${unassignTarget?.username || unassignTarget?.name || 'this user'} from "${unassignTarget?.teamCode}" inside ${seasonLabel}? They will return to the unassigned lobby for this season only.`}
                confirmLabel="Unassign Team"
                variant="danger"
                loading={unassignSubmitting}
                onConfirm={handleConfirmUnassign}
                onCancel={() => setUnassignTarget(null)}
            />

            <DetailDrawer
                open={Boolean(detailUser)}
                title={detailUser?.name || detailUser?.username || 'Participant Details'}
                subtitle={detailUser?.email || 'No email recorded'}
                badge={
                    detailUser && (
                        <StatusBadge
                            label={detailUser.teamCode || 'Unassigned Lobby'}
                            variant={detailUser.teamCode ? 'green' : 'neutral'}
                        />
                    )
                }
                onClose={() => setDetailUser(null)}
            >
                {detailUser && (
                    <div className="space-y-4">
                        <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] space-y-2.5 text-xs">
                            <p className="font-semibold text-[#111827]">Global Account</p>
                            <div className="flex justify-between gap-2">
                                <span className="text-[#64748B]">Username</span>
                                <span className="font-medium text-[#111827]">{detailUser.username || '—'}</span>
                            </div>
                            <div className="flex justify-between gap-2">
                                <span className="text-[#64748B]">Email</span>
                                <span className="text-[#111827]">{detailUser.email || '—'}</span>
                            </div>
                            <div className="flex justify-between gap-2">
                                <span className="text-[#64748B]">Account Role</span>
                                <span className="font-medium uppercase text-[#111827]">{detailUser.role || 'user'}</span>
                            </div>
                        </div>

                        <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] space-y-2.5 text-xs">
                            <p className="font-semibold text-[#111827]">Season Membership</p>
                            <div className="flex justify-between gap-2">
                                <span className="text-[#64748B]">Tournament</span>
                                <span className="font-medium text-[#111827]">{selectedParent?.name || '—'}</span>
                            </div>
                            <div className="flex justify-between gap-2">
                                <span className="text-[#64748B]">Season</span>
                                <span className="font-medium text-[#059669]">
                                    {selectedSeason?.seasonName || `Season ${selectedSeason?.seasonNumber ?? 1}`}
                                </span>
                            </div>
                            <div className="flex justify-between gap-2">
                                <span className="text-[#64748B]">Joined Season</span>
                                <span className="text-[#111827]">{formatDisplayDate(detailUser.joinedAt)}</span>
                            </div>
                            <div className="flex justify-between gap-2">
                                <span className="text-[#64748B]">Last Activity</span>
                                <span className="text-[#111827]">{formatDisplayDate(detailUser.updatedAt)}</span>
                            </div>
                        </div>
                    </div>
                )}
            </DetailDrawer>
        </div>
    );
};

export default UserManagementPage;
