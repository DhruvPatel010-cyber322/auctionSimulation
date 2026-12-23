import React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { RefreshCw, AlertCircle, Lock } from 'lucide-react';
import { useAdminContext } from './AdminContext';
import StatusBadge from './StatusBadge';
import { cn } from '../../lib/utils';

function resolveSeasonPhaseKey(season) {
    if (!season) return null;
    if (season.seasonPhase) return season.seasonPhase;
    switch (season.status) {
        case 'CLOSED':
        case 'ARCHIVED':
            return 'SEASON_ENDED';
        case 'RUNNING':
            return 'TOURNAMENT_IN_PROGRESS';
        case 'ACTIVE':
            return 'AUCTION_STARTED';
        default:
            return season.retentionLocked ? 'RETENTION_ENDED' : 'NOT_STARTED';
    }
}

const AdminContextBar = ({ compactMobile = false }) => {
    const location = useLocation();
    const navigate = useNavigate();
    const {
        parentTournaments,
        selectedParent,
        selectedParentId,
        seasonsForParent,
        selectedSeason,
        selectedSeasonId,
        setSelectedParentId,
        setSelectedSeasonId,
        loading,
        error,
        refreshContext
    } = useAdminContext();

    const seasonPhase = selectedSeason ? resolveSeasonPhaseKey(selectedSeason) : null;
    const isReadOnly =
        selectedSeason?.status === 'CLOSED' ||
        selectedSeason?.status === 'ARCHIVED' ||
        seasonPhase === 'SEASON_ENDED';

    const isOnParentSeasonsRoute = /^\/admin\/tournaments\/[^/]+\/seasons\/?$/.test(location.pathname);
    const isOnSeasonWorkspaceRoute =
        /^\/admin\/seasons\/[^/]+\/?$/.test(location.pathname) ||
        /^\/admin\/tournaments\/[^/]+\/season\/?$/.test(location.pathname);

    const handleParentChange = (nextParentId) => {
        const result = setSelectedParentId(nextParentId);
        if (!result?.parentId) return;
        if (isOnParentSeasonsRoute || isOnSeasonWorkspaceRoute) {
            navigate(`/admin/tournaments/${result.parentId}/seasons`);
        }
    };

    const handleSeasonChange = (nextSeasonId) => {
        const id = setSelectedSeasonId(nextSeasonId);
        if (id && isOnSeasonWorkspaceRoute) {
            navigate(`/admin/seasons/${id}`);
        }
    };

    return (
        <div
            className={cn(
                compactMobile
                    ? 'bg-white border-b border-[#E2E8F0] px-3 py-2 flex items-center gap-1.5 w-full min-w-0'
                    : 'flex items-center gap-2'
            )}
        >
            <select
                aria-label="Selected Parent Tournament"
                value={selectedParentId}
                onChange={(e) => handleParentChange(e.target.value)}
                disabled={loading || parentTournaments.length === 0}
                className={cn(
                    'h-8 px-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] text-xs font-medium text-[#111827] focus:outline-none focus:border-[#059669] truncate cursor-pointer',
                    compactMobile ? 'flex-1 min-w-0' : 'max-w-[165px]'
                )}
            >
                {parentTournaments.length === 0 ? (
                    <option value="">No tournaments</option>
                ) : (
                    parentTournaments.map((p) => (
                        <option key={p._id} value={p._id}>
                            {p.name}
                        </option>
                    ))
                )}
            </select>

            <span className="text-[#CBD5E1] text-xs select-none shrink-0">/</span>

            <select
                aria-label="Selected Child Season"
                value={selectedSeasonId}
                onChange={(e) => handleSeasonChange(e.target.value)}
                disabled={loading || !selectedParent || seasonsForParent.length === 0}
                className={cn(
                    'h-8 px-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] text-xs font-medium text-[#111827] focus:outline-none focus:border-[#059669] truncate cursor-pointer',
                    compactMobile ? 'flex-1 min-w-0' : 'max-w-[165px]'
                )}
            >
                {seasonsForParent.length === 0 ? (
                    <option value="">No seasons</option>
                ) : (
                    seasonsForParent.map((s) => {
                        const num = s.seasonNumber ?? s.season ?? 1;
                        const label = s.seasonName ? `S${num}: ${s.seasonName}` : `Season ${num}`;
                        return (
                            <option key={s._id} value={s._id}>
                                {label}
                            </option>
                        );
                    })
                )}
            </select>

            {isReadOnly ? (
                <span
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-medium whitespace-nowrap"
                    title="Historical season is preserved in read-only mode"
                >
                    <Lock size={11} />
                    <span>Read-Only</span>
                </span>
            ) : (
                seasonPhase && <StatusBadge phase={seasonPhase} className="hidden xl:inline-flex" />
            )}

            {error && (
                <span className="inline-flex items-center gap-1 text-xs text-[#DC2626]" title={error}>
                    <AlertCircle size={13} />
                </span>
            )}

            <button
                type="button"
                onClick={() => refreshContext(true)}
                disabled={loading}
                className="h-8 w-8 shrink-0 inline-flex items-center justify-center rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#64748B] hover:text-[#111827] transition-colors disabled:opacity-50"
                title="Refresh tournament and season context"
                aria-label="Refresh tournament and season context"
            >
                <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            </button>
        </div>
    );
};

export default AdminContextBar;
