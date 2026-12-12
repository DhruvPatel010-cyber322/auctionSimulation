import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, AlertTriangle, Eye, RotateCcw } from 'lucide-react';
import { useAdminContext } from '../../components/admin/AdminContext';
import { getAdminActivityLogs } from '../../services/api';
import PageHeader from '../../components/admin/PageHeader';
import StatusBadge from '../../components/admin/StatusBadge';
import DataTable from '../../components/admin/DataTable';
import DetailDrawer from '../../components/admin/DetailDrawer';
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

    const columns = [
        {
            key: 'timestamp',
            label: 'Timestamp',
            render: (row) => (
                <div className="text-xs">
                    <p className="font-medium text-[#111827]">
                        {row.timestamp ? new Date(row.timestamp).toLocaleDateString() : '—'}
                    </p>
                    <p className="text-[11px] text-[#64748B]">
                        {row.timestamp ? new Date(row.timestamp).toLocaleTimeString() : ''}
                    </p>
                </div>
            )
        },
        {
            key: 'operation',
            label: 'Operation',
            render: (row) => (
                <div className="space-y-1">
                    <p className="text-xs font-semibold text-[#111827]">{row.operation}</p>
                    <StatusBadge label={row.source} variant={SOURCE_VARIANTS[row.source] || 'neutral'} />
                </div>
            )
        },
        {
            key: 'tournamentName',
            label: 'Tournament / Season',
            render: (row) => (
                <div>
                    <p className="text-xs font-medium text-[#111827]">{row.tournamentName || 'Global'}</p>
                    <p className="text-[11px] text-[#059669]">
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
                    <p className="text-xs font-medium text-[#111827]">{row.actorLabel || 'System'}</p>
                    {row.actorEmail && <p className="text-[11px] text-[#64748B]">{row.actorEmail}</p>}
                </div>
            )
        },
        {
            key: 'reason',
            label: 'Summary',
            render: (row) => (
                <p className="text-xs text-[#64748B] max-w-xs truncate" title={row.reason || ''}>
                    {row.reason || '—'}
                </p>
            )
        },
        {
            key: 'inspect',
            label: '',
            align: 'right',
            render: (row) => (
                <button
                    type="button"
                    onClick={(e) => {
                        e.stopPropagation();
                        setInspectEntry(row);
                    }}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#059669] hover:text-[#047857]"
                >
                    <Eye size={13} /> Inspect
                </button>
            )
        }
    ];

    if (loading && logs.length === 0 && totalAvailable === 0) {
        return <LoadingState label="Loading activity audit logs..." />;
    }

    const inputClass =
        'w-full h-9 px-3 rounded-lg bg-white border border-[#E2E8F0] text-xs text-[#111827] focus:outline-none focus:border-[#059669]';

    return (
        <div className="space-y-6">
            <PageHeader
                title="Activity Logs"
                description={`Showing ${logs.length} of ${totalMatching} matching entries (${totalAvailable} total stored)`}
                actions={
                    <button
                        type="button"
                        onClick={loadLogs}
                        disabled={loading}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-sm font-medium text-[#111827]"
                    >
                        <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh
                    </button>
                }
            />

            {error && (
                <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-[#DC2626] text-xs font-medium flex items-center gap-2">
                    <AlertTriangle size={15} />
                    <span>{error}</span>
                </div>
            )}

            {/* Filter Bar */}
            <div className="bg-white border border-[#E2E8F0] rounded-lg p-4 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
                    <label className="block space-y-1">
                        <span className="text-xs font-medium text-[#64748B]">Tournament</span>
                        <select
                            value={tournamentId}
                            onChange={(e) => handleParentFilterChange(e.target.value)}
                            className={inputClass}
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
                        <span className="text-xs font-medium text-[#64748B]">Season</span>
                        <select
                            value={seasonId}
                            onChange={(e) => setSeasonId(e.target.value)}
                            className={inputClass}
                        >
                            <option value="">All Seasons</option>
                            {seasonsForFilterParent.map((s) => (
                                <option key={s._id} value={s._id}>
                                    {!tournamentId ? `${s.parentName} · ` : ''}
                                    {s.seasonName || `Season ${s.seasonNumber ?? s.season ?? 1}`}
                                </option>
                            ))}
                        </select>
                    </label>

                    <label className="block space-y-1">
                        <span className="text-xs font-medium text-[#64748B]">Operation</span>
                        <select
                            value={action}
                            onChange={(e) => setAction(e.target.value)}
                            className={inputClass}
                        >
                            <option value="">All Operations</option>
                            {availableActions.map((op) => (
                                <option key={op} value={op}>{op}</option>
                            ))}
                        </select>
                    </label>

                    <label className="block space-y-1">
                        <span className="text-xs font-medium text-[#64748B]">Actor</span>
                        <input
                            type="text"
                            value={actor}
                            onChange={(e) => setActor(e.target.value)}
                            placeholder="Username or email..."
                            className={inputClass}
                        />
                    </label>

                    <label className="block space-y-1">
                        <span className="text-xs font-medium text-[#64748B]">From</span>
                        <input
                            type="date"
                            value={dateFrom}
                            onChange={(e) => setDateFrom(e.target.value)}
                            className={inputClass}
                        />
                    </label>

                    <label className="block space-y-1">
                        <span className="text-xs font-medium text-[#64748B]">To</span>
                        <input
                            type="date"
                            value={dateTo}
                            onChange={(e) => setDateTo(e.target.value)}
                            className={inputClass}
                        />
                    </label>
                </div>

                <div className="flex justify-end">
                    <button
                        type="button"
                        onClick={handleResetFilters}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium text-[#64748B] hover:text-[#111827]"
                    >
                        <RotateCcw size={12} /> Reset Filters
                    </button>
                </div>
            </div>

            <DataTable
                columns={columns}
                data={logs}
                keyField="id"
                searchable
                searchPlaceholder="Search loaded audit reasons, operations, or seasons..."
                searchKeys={['operation', 'reason', 'tournamentName', 'seasonName', 'actorLabel', 'source']}
                loading={loading}
                onRowClick={(row) => setInspectEntry(row)}
                emptyTitle="No Matching Audit Records"
                emptyDescription="No recorded activity entries matched the selected filters."
            />

            <DetailDrawer
                open={Boolean(inspectEntry)}
                title={inspectEntry?.operation || 'Audit Snapshot'}
                subtitle={inspectEntry?.timestamp ? new Date(inspectEntry.timestamp).toLocaleString() : ''}
                badge={
                    inspectEntry && (
                        <StatusBadge label={inspectEntry.source} variant={SOURCE_VARIANTS[inspectEntry.source] || 'neutral'} />
                    )
                }
                widthClass="max-w-2xl"
                onClose={() => setInspectEntry(null)}
            >
                {inspectEntry && (
                    <div className="space-y-4 text-xs">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                                <p className="text-[#64748B]">Scope</p>
                                <p className="font-medium text-[#111827] mt-0.5">
                                    {inspectEntry.tournamentName || 'Global'}
                                    {inspectEntry.seasonName ? ` → ${inspectEntry.seasonName}` : ''}
                                </p>
                            </div>
                            <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                                <p className="text-[#64748B]">Actor</p>
                                <p className="font-medium text-[#111827] mt-0.5">
                                    {inspectEntry.actorLabel} {inspectEntry.actorEmail ? `(${inspectEntry.actorEmail})` : ''}
                                </p>
                            </div>
                        </div>

                        {inspectEntry.reason && (
                            <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                                <p className="text-[#64748B] mb-1">Audit Note</p>
                                <p className="text-[#111827]">{inspectEntry.reason}</p>
                            </div>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                                <p className="font-semibold text-[#64748B] mb-2">Before</p>
                                <pre className="text-[11px] text-[#111827] overflow-x-auto max-h-56">
                                    {JSON.stringify(inspectEntry.before, null, 2)}
                                </pre>
                            </div>
                            <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                                <p className="font-semibold text-[#059669] mb-2">After</p>
                                <pre className="text-[11px] text-[#111827] overflow-x-auto max-h-56">
                                    {JSON.stringify(inspectEntry.after, null, 2)}
                                </pre>
                            </div>
                        </div>
                    </div>
                )}
            </DetailDrawer>
        </div>
    );
};

export default ActivityLogsPage;
