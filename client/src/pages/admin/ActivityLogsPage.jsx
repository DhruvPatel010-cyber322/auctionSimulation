import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
    ScrollText,
    RefreshCw,
    Filter,
    ShieldCheck,
    AlertTriangle,
    Eye,
    X as XIcon,
    RotateCcw,
    Layers,
    Lock
} from 'lucide-react';
import { useAdminContext } from '../../components/admin/AdminContext';
import { getAdminActivityLogs } from '../../services/api';
import StatCard from '../../components/admin/StatCard';
import StatusBadge from '../../components/admin/StatusBadge';
import DataTable from '../../components/admin/DataTable';
import LoadingState from '../../components/admin/LoadingState';

const SOURCE_VARIANTS = {
    TOURNAMENT_AUDIT: 'blue',
    SEASON_AUDIT: 'green',
    PHASE_HISTORY: 'gold',
    RTM_LOCK_SUMMARY: 'neutral'
};

const ActivityLogsPage = () => {
    const { parentTournaments } = useAdminContext();

    const [logs, setLogs] = useState([]);
    const [totalMatching, setTotalMatching] = useState(0);
    const [totalAvailable, setTotalAvailable] = useState(0);
    const [availableActions, setAvailableActions] = useState([]);

    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');

    // Filter state (explicit user-controlled scope across all parents/seasons or narrowed)
    const [tournamentId, setTournamentId] = useState('');
    const [seasonId, setSeasonId] = useState('');
    const [action, setAction] = useState('');
    const [actor, setActor] = useState('');
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo] = useState('');

    const [inspectEntry, setInspectEntry] = useState(null);

    const seasonsForFilterParent = useMemo(() => {
        if (!tournamentId) {
            return parentTournaments.flatMap((p) =>
                (p.seasons || []).map((s) => ({ ...s, parentName: p.name }))
            );
        }
        const parent = parentTournaments.find((p) => String(p._id) === String(tournamentId));
        return (parent?.seasons || []).map((s) => ({ ...s, parentName: parent?.name }));
    }, [parentTournaments, tournamentId]);

    const loadLogs = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const res = await getAdminActivityLogs({
                tournamentId,
                seasonId,
                action,
                actor,
                dateFrom,
                dateTo,
                limit: 250
            });
            setLogs(Array.isArray(res?.logs) ? res.logs : []);
            setTotalMatching(Number(res?.totalMatching || 0));
            setTotalAvailable(Number(res?.totalAvailable || 0));
            setAvailableActions(Array.isArray(res?.availableActions) ? res.availableActions : []);
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Failed to load activity logs.');
        } finally {
            setLoading(false);
        }
    }, [tournamentId, seasonId, action, actor, dateFrom, dateTo]);

    useEffect(() => {
        loadLogs();
    }, [loadLogs]);

    const handleParentFilterChange = (val) => {
        setTournamentId(val);
        setSeasonId('');
    };

    const handleResetFilters = () => {
        setTournamentId('');
        setSeasonId('');
        setAction('');
        setActor('');
        setDateFrom('');
        setDateTo('');
    };

    const phaseTransitionsCount = useMemo(
        () => logs.filter((l) => l.operation === 'SEASON_PHASE_CHANGE').length,
        [logs]
    );
    const rtmRetentionCount = useMemo(
        () =>
            logs.filter(
                (l) =>
                    String(l.operation || '').includes('RTM') ||
                    String(l.operation || '').includes('RETENTION')
            ).length,
        [logs]
    );

    const columns = [
        {
            key: 'timestamp',
            label: 'Timestamp',
            render: (row) => (
                <div className="text-xs">
                    <p className="font-semibold text-white">
                        {row.timestamp ? new Date(row.timestamp).toLocaleDateString() : '—'}
                    </p>
                    <p className="text-[11px] text-slate-400">
                        {row.timestamp ? new Date(row.timestamp).toLocaleTimeString() : ''}
                    </p>
                </div>
            )
        },
        {
            key: 'operation',
            label: 'Action',
            render: (row) => (
                <div className="space-y-1">
                    <p className="text-xs font-bold text-white">{row.operation}</p>
                    <StatusBadge
                        label={row.source}
                        variant={SOURCE_VARIANTS[row.source] || 'neutral'}
                    />
                </div>
            )
        },
        {
            key: 'tournamentName',
            label: 'Tournament / Season',
            render: (row) => (
                <div>
                    <p className="text-xs font-semibold text-slate-200">{row.tournamentName || 'Global'}</p>
                    <p className="text-[11px] text-admin-green">
                        {row.seasonName || (row.seasonNumber ? `Season ${row.seasonNumber}` : 'Parent-level')}
                    </p>
                </div>
            )
        },
        {
            key: 'actorLabel',
            label: 'Actor',
            render: (row) => (
                <div>
                    <p className="text-xs font-semibold text-white">{row.actorLabel || 'System'}</p>
                    {row.actorEmail && <p className="text-[11px] text-slate-400">{row.actorEmail}</p>}
                </div>
            )
        },
        {
            key: 'reason',
            label: 'Summary / Reason',
            render: (row) => (
                <p className="text-xs text-slate-300 max-w-xs truncate" title={row.reason || ''}>
                    {row.reason || '—'}
                </p>
            )
        },
        {
            key: 'inspect',
            label: 'Snapshot',
            align: 'right',
            render: (row) => (
                <button
                    type="button"
                    onClick={(e) => {
                        e.stopPropagation();
                        setInspectEntry(row);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] font-semibold text-slate-200"
                >
                    <Eye size={12} /> Inspect
                </button>
            )
        }
    ];

    if (loading && logs.length === 0 && totalAvailable === 0) {
        return <LoadingState label="Loading immutable activity audit trail..." />;
    }

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge label="Read-Only Audit Trail" variant="green" />
                        <StatusBadge label="Secrets Redacted" variant="blue" />
                    </div>
                    <h2 className="text-xl font-bold text-white tracking-tight">Activity &amp; Audit Logs</h2>
                    <p className="text-xs text-slate-400">
                        Immutable chronological record across Tournament audits, Season audit logs, Phase transitions, and RTM lock snapshots.
                    </p>
                </div>

                <button
                    type="button"
                    onClick={loadLogs}
                    disabled={loading}
                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-200"
                >
                    <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                    <span>Refresh</span>
                </button>
            </div>

            {error && (
                <div className="p-4 rounded-xl bg-red-500/15 border border-red-500/30 text-red-200 text-xs font-semibold flex items-center gap-2">
                    <AlertTriangle size={16} />
                    <span>{error}</span>
                </div>
            )}

            {/* KPIs */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <StatCard
                    label="Total Audit Entries"
                    value={totalAvailable}
                    subtext="Across all tournaments & seasons"
                    icon={ScrollText}
                    accent="blue"
                />
                <StatCard
                    label="Matching Filter"
                    value={totalMatching}
                    subtext={`Displaying up to ${logs.length} newest entries`}
                    icon={Filter}
                    accent="green"
                />
                <StatCard
                    label="Phase Transitions"
                    value={phaseTransitionsCount}
                    subtext="Lifecycle phase changes in view"
                    icon={Layers}
                    accent="gold"
                />
                <StatCard
                    label="Retention / RTM Events"
                    value={rtmRetentionCount}
                    subtext="Config, lock & bonus RTM awards"
                    icon={ShieldCheck}
                    accent="green"
                />
            </div>

            {/* Filters Panel */}
            <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-bold text-white uppercase tracking-wider">
                        <Filter size={14} className="text-admin-green" />
                        <span>Audit Filters</span>
                    </div>
                    <button
                        type="button"
                        onClick={handleResetFilters}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] font-semibold text-slate-300"
                    >
                        <RotateCcw size={12} /> Reset Filters
                    </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
                    <label className="block space-y-1">
                        <span className="text-[11px] font-semibold text-slate-400">Parent Tournament</span>
                        <select
                            value={tournamentId}
                            onChange={(e) => handleParentFilterChange(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                        >
                            <option value="">All Tournaments</option>
                            {parentTournaments.map((p) => (
                                <option key={p._id} value={p._id}>
                                    {p.name}
                                </option>
                            ))}
                        </select>
                    </label>

                    <label className="block space-y-1">
                        <span className="text-[11px] font-semibold text-slate-400">Child Season</span>
                        <select
                            value={seasonId}
                            onChange={(e) => setSeasonId(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                        >
                            <option value="">All Seasons</option>
                            {seasonsForFilterParent.map((s) => (
                                <option key={s._id} value={s._id}>
                                    {!tournamentId ? `${s.parentName} • ` : ''}
                                    {s.seasonName || `Season ${s.seasonNumber ?? s.season ?? 1}`}
                                </option>
                            ))}
                        </select>
                    </label>

                    <label className="block space-y-1">
                        <span className="text-[11px] font-semibold text-slate-400">Action Type</span>
                        <select
                            value={action}
                            onChange={(e) => setAction(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                        >
                            <option value="">All Operations</option>
                            {availableActions.map((op) => (
                                <option key={op} value={op}>
                                    {op}
                                </option>
                            ))}
                        </select>
                    </label>

                    <label className="block space-y-1">
                        <span className="text-[11px] font-semibold text-slate-400">Actor / Admin</span>
                        <input
                            type="text"
                            value={actor}
                            onChange={(e) => setActor(e.target.value)}
                            placeholder="Username or email..."
                            className="w-full px-3 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white placeholder-slate-500"
                        />
                    </label>

                    <label className="block space-y-1">
                        <span className="text-[11px] font-semibold text-slate-400">From Date</span>
                        <input
                            type="date"
                            value={dateFrom}
                            onChange={(e) => setDateFrom(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                        />
                    </label>

                    <label className="block space-y-1">
                        <span className="text-[11px] font-semibold text-slate-400">To Date</span>
                        <input
                            type="date"
                            value={dateTo}
                            onChange={(e) => setDateTo(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                        />
                    </label>
                </div>
            </div>

            {/* Table */}
            <DataTable
                columns={columns}
                data={logs}
                keyField="id"
                searchable
                searchPlaceholder="Search inside loaded audit reasons, actions, or seasons..."
                searchKeys={['operation', 'reason', 'tournamentName', 'seasonName', 'actorLabel', 'source']}
                loading={loading}
                onRowClick={(row) => setInspectEntry(row)}
                emptyTitle="No Matching Audit Records"
                emptyDescription="No audit entries matched the selected filters."
            />

            {/* Safe Read-Only Detail Modal */}
            {inspectEntry && (
                <div
                    className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
                    role="dialog"
                    aria-modal="true"
                >
                    <div className="bg-admin-card border border-white/10 rounded-2xl max-w-2xl w-full p-6 shadow-2xl space-y-4 max-h-[85vh] overflow-y-auto">
                        <div className="flex items-start justify-between gap-3">
                            <div>
                                <div className="flex items-center gap-2 mb-1">
                                    <StatusBadge label={inspectEntry.source} variant={SOURCE_VARIANTS[inspectEntry.source] || 'neutral'} />
                                    <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                                        <Lock size={11} /> Immutable Record
                                    </span>
                                </div>
                                <h3 className="text-lg font-bold text-white">{inspectEntry.operation}</h3>
                            </div>
                            <button
                                type="button"
                                onClick={() => setInspectEntry(null)}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/5"
                            >
                                <XIcon size={16} />
                            </button>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                            <div className="bg-admin-navy border border-white/10 rounded-xl p-3">
                                <p className="text-slate-400 text-[11px]">Tournament / Season</p>
                                <p className="font-semibold text-white mt-0.5">
                                    {inspectEntry.tournamentName || 'Global'}
                                    {inspectEntry.seasonName ? ` → ${inspectEntry.seasonName}` : ''}
                                </p>
                            </div>
                            <div className="bg-admin-navy border border-white/10 rounded-xl p-3">
                                <p className="text-slate-400 text-[11px]">Recorded Actor</p>
                                <p className="font-semibold text-white mt-0.5">
                                    {inspectEntry.actorLabel} {inspectEntry.actorEmail ? `(${inspectEntry.actorEmail})` : ''}
                                </p>
                            </div>
                            <div className="bg-admin-navy border border-white/10 rounded-xl p-3">
                                <p className="text-slate-400 text-[11px]">Timestamp</p>
                                <p className="font-semibold text-white mt-0.5">
                                    {inspectEntry.timestamp ? new Date(inspectEntry.timestamp).toLocaleString() : '—'}
                                </p>
                            </div>
                            <div className="bg-admin-navy border border-white/10 rounded-xl p-3">
                                <p className="text-slate-400 text-[11px]">Affected Collection</p>
                                <p className="font-semibold text-white mt-0.5">
                                    {inspectEntry.affectedCollection || 'N/A'} ({inspectEntry.affectedIds?.length || 0} IDs)
                                </p>
                            </div>
                        </div>

                        {inspectEntry.reason && (
                            <div className="bg-admin-navy border border-white/10 rounded-xl p-3 text-xs">
                                <p className="text-slate-400 text-[11px] mb-1">Reason / Audit Note</p>
                                <p className="text-slate-200">{inspectEntry.reason}</p>
                            </div>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div className="bg-admin-navy border border-white/10 rounded-xl p-3">
                                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                                    Before Snapshot
                                </p>
                                <pre className="text-[11px] text-slate-300 overflow-x-auto max-h-48">
                                    {JSON.stringify(inspectEntry.before, null, 2)}
                                </pre>
                            </div>
                            <div className="bg-admin-navy border border-white/10 rounded-xl p-3">
                                <p className="text-[11px] font-bold uppercase tracking-wider text-admin-green mb-2">
                                    After Snapshot
                                </p>
                                <pre className="text-[11px] text-emerald-200 overflow-x-auto max-h-48">
                                    {JSON.stringify(inspectEntry.after, null, 2)}
                                </pre>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default ActivityLogsPage;
