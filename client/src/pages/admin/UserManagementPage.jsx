import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
    Users,
    UserCheck,
    UserMinus,
    Shield,
    Edit2,
    Eye,
    RefreshCw,
    AlertTriangle,
    CheckCircle2,
    X as XIcon,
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
import StatCard from '../../components/admin/StatCard';
import StatusBadge from '../../components/admin/StatusBadge';
import DataTable from '../../components/admin/DataTable';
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

    // Filters, sorting, pagination
    const [statusFilter, setStatusFilter] = useState('ALL');
    const [searchQuery, setSearchQuery] = useState('');
    const [sortBy, setSortBy] = useState('NAME_ASC');
    const [page, setPage] = useState(1);

    // Modals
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
        setPage(1);
        setSearchQuery('');
        setStatusFilter('ALL');
        setDetailUser(null);
        setAssignTarget(null);
        setUnassignTarget(null);
        setSuccessMsg('');
        loadParticipants();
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

    const stats = useMemo(() => {
        const assigned = participants.filter((p) => Boolean(p.teamCode)).length;
        const lobby = participants.length - assigned;
        const takenTeams = teams.filter((t) => t.isTaken).length;
        return { total: participants.length, assigned, lobby, takenTeams, totalTeams: teams.length };
    }, [participants, teams]);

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
                label: 'Participant',
                render: (u) => (
                    <div className="min-w-0">
                        <p className="font-semibold text-white truncate max-w-[180px]">
                            {u.username || u.name || 'User'}
                        </p>
                        {u.email && (
                            <p className="text-[11px] text-slate-400 truncate max-w-[210px]">{u.email}</p>
                        )}
                    </div>
                )
            },
            {
                key: 'role',
                label: 'Account Role',
                render: (u) => (
                    <StatusBadge
                        label={(u.role || 'user').toUpperCase()}
                        variant={u.role === 'admin' ? 'gold' : 'neutral'}
                    />
                )
            },
            {
                key: 'teamCode',
                label: 'Assigned Team',
                render: (u) =>
                    u.teamCode ? (
                        <StatusBadge label={u.teamCode} variant="green" />
                    ) : (
                        <StatusBadge label="Lobby / Unassigned" variant="gold" />
                    )
            },
            {
                key: 'joinedAt',
                label: 'Registered in Season',
                render: (u) => (
                    <span className="text-xs text-slate-400 tabular-nums">
                        {formatDisplayDate(u.joinedAt)}
                    </span>
                )
            },
            {
                key: 'actions',
                label: 'Actions',
                align: 'right',
                render: (u) => (
                    <div className="inline-flex items-center gap-1.5">
                        <button
                            type="button"
                            onClick={() => setDetailUser(u)}
                            className="px-2.5 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 text-xs font-semibold inline-flex items-center gap-1"
                        >
                            <Eye size={12} /> Details
                        </button>
                        <button
                            type="button"
                            disabled={isEndedOrClosed}
                            onClick={() => setAssignTarget(u)}
                            className="px-2.5 py-1.5 rounded-xl bg-admin-green/15 hover:bg-admin-green/25 border border-admin-green/30 text-admin-green text-xs font-semibold inline-flex items-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                            <Edit2 size={12} /> {u.teamCode ? 'Change' : 'Assign'}
                        </button>
                        {u.teamCode && (
                            <button
                                type="button"
                                disabled={isEndedOrClosed}
                                onClick={() => setUnassignTarget(u)}
                                className="px-2.5 py-1.5 rounded-xl bg-red-500/10 hover:bg-red-500/20 border border-red-500/25 text-red-300 text-xs font-semibold inline-flex items-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed"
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
                title="No Child Season Selected"
                description="Select a Parent Tournament and Child Season in the Context Bar above to manage participants strictly within that season."
                action={
                    <Link
                        to="/admin/tournaments"
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-admin-green/15 border border-admin-green/30 text-admin-green text-xs font-semibold"
                    >
                        <ArrowLeft size={14} /> Open Tournament Directory
                    </Link>
                }
            />
        );
    }

    const seasonLabel = `${selectedParent?.name || 'Tournament'} — ${selectedSeason?.seasonName || `Season ${selectedSeason?.seasonNumber ?? 1}`}`;

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
                <div>
                    <div className="flex flex-wrap items-center gap-2 mb-1">
                        <StatusBadge label={selectedParent?.name || 'Tournament'} variant="blue" />
                        <StatusBadge
                            label={selectedSeason?.seasonName || `Season ${selectedSeason?.seasonNumber ?? 1}`}
                            variant="green"
                        />
                        <StatusBadge label={`Selection: ${selectionMode}`} variant="neutral" />
                        {isEndedOrClosed && <StatusBadge label="Read-Only Historical Season" variant="danger" />}
                    </div>
                    <h2 className="text-xl font-bold text-white tracking-tight">Season Participants & Assignments</h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                        Manage franchise assignments scoped strictly to child season <code className="text-slate-300">{selectedSeasonId}</code>.
                    </p>
                </div>

                <button
                    type="button"
                    onClick={loadParticipants}
                    disabled={loading}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-200 disabled:opacity-50"
                >
                    <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh
                </button>
            </div>

            {error && (
                <div className="p-4 rounded-2xl bg-red-500/15 border border-red-500/30 text-red-200 text-xs font-semibold flex items-center gap-2">
                    <AlertTriangle size={16} className="shrink-0" />
                    <span>{error}</span>
                </div>
            )}

            {successMsg && (
                <div className="p-4 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-xs font-semibold flex items-center gap-2">
                    <CheckCircle2 size={16} className="shrink-0" />
                    <span>{successMsg}</span>
                </div>
            )}

            {/* Stats */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <StatCard label="Total Participants" value={stats.total} subtext="Joined this season" icon={Users} accent="blue" />
                <StatCard label="Assigned Owners" value={stats.assigned} subtext="Holding a franchise" icon={UserCheck} accent="green" />
                <StatCard label="Unassigned Lobby" value={stats.lobby} subtext="Awaiting team slot" icon={UserMinus} accent="gold" />
                <StatCard
                    label="Franchises Filled"
                    value={`${stats.takenTeams} / ${stats.totalTeams}`}
                    subtext="Season team slots"
                    icon={Shield}
                    accent="neutral"
                />
            </div>

            {/* Search, Filters & Sort Controls */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                    <div className="relative min-w-[220px] sm:w-64">
                        <Search
                            size={14}
                            className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                        />
                        <input
                            type="text"
                            value={searchQuery}
                            onChange={(e) => {
                                setSearchQuery(e.target.value);
                                setPage(1);
                            }}
                            placeholder="Search username, email, team..."
                            className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-admin-card border border-white/[0.08] text-xs text-white placeholder-slate-500 focus:outline-none focus:border-admin-green/60"
                        />
                    </div>
                    {STATUS_FILTERS.map((f) => (
                        <button
                            key={f}
                            type="button"
                            onClick={() => {
                                setStatusFilter(f);
                                setPage(1);
                            }}
                            className={cn(
                                'px-3.5 py-1.5 rounded-xl text-xs font-semibold border transition-colors',
                                statusFilter === f
                                    ? 'bg-admin-green/15 text-admin-green border-admin-green/35'
                                    : 'bg-admin-card text-slate-400 border-white/[0.08] hover:text-white'
                            )}
                        >
                            {f}
                        </button>
                    ))}
                </div>

                <div className="flex items-center gap-2">
                    <span className="text-[11px] text-slate-400 tabular-nums">
                        {filteredAndSorted.length} matched
                    </span>
                    <span className="text-xs text-slate-400">Sort:</span>
                    <select
                        value={sortBy}
                        onChange={(e) => {
                            setSortBy(e.target.value);
                            setPage(1);
                        }}
                        className="bg-admin-card border border-white/[0.08] rounded-xl px-3 py-1.5 text-xs font-semibold text-white"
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
                        emptyTitle={searchQuery ? 'No matching participants' : 'No participants in this season'}
                        emptyDescription={
                            searchQuery
                                ? 'Adjust your search query or status filter to view participants.'
                                : 'Users will appear here once they join this season using its access code.'
                        }
                    />

                    {totalPages > 1 && (
                        <div className="flex items-center justify-between text-xs text-slate-400 pt-1">
                            <span className="tabular-nums">
                                Page {currentPage} of {totalPages} ({filteredAndSorted.length} participants)
                            </span>
                            <div className="inline-flex items-center gap-2">
                                <button
                                    type="button"
                                    disabled={currentPage <= 1}
                                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                                    className="px-2.5 py-1.5 rounded-xl bg-admin-card border border-white/10 text-slate-300 disabled:opacity-40 inline-flex items-center gap-1"
                                >
                                    <ChevronLeft size={13} /> Prev
                                </button>
                                <button
                                    type="button"
                                    disabled={currentPage >= totalPages}
                                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                                    className="px-2.5 py-1.5 rounded-xl bg-admin-card border border-white/10 text-slate-300 disabled:opacity-40 inline-flex items-center gap-1"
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
                description={`Remove ${unassignTarget?.username || unassignTarget?.name || 'this user'} from franchise "${unassignTarget?.teamCode}" inside ${seasonLabel}? They will return to the unassigned lobby for this season only.`}
                confirmLabel="Unassign Team"
                variant="danger"
                loading={unassignSubmitting}
                onConfirm={handleConfirmUnassign}
                onCancel={() => setUnassignTarget(null)}
            />

            {/* User Details Modal */}
            {detailUser && (
                <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-admin-card border border-white/10 rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl">
                        <div className="flex items-center justify-between border-b border-white/[0.08] pb-3">
                            <h3 className="text-base font-bold text-white">Participant Details</h3>
                            <button
                                type="button"
                                onClick={() => setDetailUser(null)}
                                className="p-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white"
                            >
                                <XIcon size={16} />
                            </button>
                        </div>
                        <div className="space-y-2.5 text-xs">
                            <div className="flex justify-between gap-2">
                                <span className="text-slate-400">Name / Username</span>
                                <span className="font-semibold text-white">
                                    {detailUser.name || detailUser.username || 'User'}
                                    {detailUser.username && detailUser.name !== detailUser.username && ` (@${detailUser.username})`}
                                </span>
                            </div>
                            <div className="flex justify-between gap-2">
                                <span className="text-slate-400">Email</span>
                                <span className="text-slate-200">{detailUser.email || '—'}</span>
                            </div>
                            <div className="flex justify-between gap-2">
                                <span className="text-slate-400">Role</span>
                                <span className="font-semibold uppercase text-slate-200">{detailUser.role || 'user'}</span>
                            </div>
                            <div className="flex justify-between gap-2">
                                <span className="text-slate-400">Parent Tournament</span>
                                <span className="font-semibold text-white">{selectedParent?.name || '—'}</span>
                            </div>
                            <div className="flex justify-between gap-2">
                                <span className="text-slate-400">Child Season</span>
                                <span className="font-semibold text-admin-green">
                                    {selectedSeason?.seasonName || `Season ${selectedSeason?.seasonNumber ?? 1}`}
                                </span>
                            </div>
                            <div className="flex justify-between gap-2 items-center">
                                <span className="text-slate-400">Team Assignment</span>
                                <StatusBadge
                                    label={detailUser.teamCode || 'Unassigned Lobby'}
                                    variant={detailUser.teamCode ? 'green' : 'gold'}
                                />
                            </div>
                            <div className="flex justify-between gap-2">
                                <span className="text-slate-400">Season Joined</span>
                                <span className="text-slate-300">{formatDisplayDate(detailUser.joinedAt)}</span>
                            </div>
                            <div className="flex justify-between gap-2">
                                <span className="text-slate-400">Last Activity</span>
                                <span className="text-slate-300">{formatDisplayDate(detailUser.updatedAt)}</span>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default UserManagementPage;
