import React from 'react';
import { useLocation, useNavigate, Link } from 'react-router-dom';
import { RefreshCw, Trophy, Layers, AlertCircle, ExternalLink } from 'lucide-react';
import { useAdminContext } from './AdminContext';
import StatusBadge from './StatusBadge';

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

const AdminContextBar = () => {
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
        <div className="bg-admin-navy-light/60 border-b border-white/[0.07] px-4 sm:px-6 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 min-w-0">
                    {/* Parent Tournament Selector */}
                    <div className="flex items-center gap-2 bg-admin-card border border-white/[0.08] rounded-xl px-3 py-1.5">
                        <Trophy size={14} className="text-admin-gold shrink-0" aria-hidden="true" />
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 hidden sm:inline">
                            Tournament
                        </span>
                        <select
                            aria-label="Selected Parent Tournament"
                            value={selectedParentId}
                            onChange={(e) => handleParentChange(e.target.value)}
                            disabled={loading || parentTournaments.length === 0}
                            className="bg-transparent text-xs font-semibold text-white focus:outline-none cursor-pointer pr-1 max-w-[180px] truncate"
                        >
                            {parentTournaments.length === 0 ? (
                                <option value="" className="bg-admin-navy text-slate-400">
                                    No tournaments yet
                                </option>
                            ) : (
                                parentTournaments.map((p) => (
                                    <option key={p._id} value={p._id} className="bg-admin-navy text-white">
                                        {p.name}
                                    </option>
                                ))
                            )}
                        </select>
                    </div>

                    {/* Child Season Selector */}
                    <div className="flex items-center gap-2 bg-admin-card border border-white/[0.08] rounded-xl px-3 py-1.5">
                        <Layers size={14} className="text-admin-green shrink-0" aria-hidden="true" />
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 hidden sm:inline">
                            Season
                        </span>
                        <select
                            aria-label="Selected Child Season"
                            value={selectedSeasonId}
                            onChange={(e) => handleSeasonChange(e.target.value)}
                            disabled={loading || !selectedParent || seasonsForParent.length === 0}
                            className="bg-transparent text-xs font-semibold text-white focus:outline-none cursor-pointer pr-1 max-w-[180px] truncate"
                        >
                            {seasonsForParent.length === 0 ? (
                                <option value="" className="bg-admin-navy text-slate-400">
                                    No seasons in tournament
                                </option>
                            ) : (
                                seasonsForParent.map((s) => {
                                    const num = s.seasonNumber ?? s.season ?? 1;
                                    const label = s.seasonName ? `S${num}: ${s.seasonName}` : `Season ${num}`;
                                    return (
                                        <option key={s._id} value={s._id} className="bg-admin-navy text-white">
                                            {label}
                                        </option>
                                    );
                                })
                            )}
                        </select>
                    </div>

                    {/* Season Lifecycle & Phase Badges */}
                    {selectedSeason && (
                        <div className="flex items-center gap-2 flex-wrap">
                            {seasonPhase && <StatusBadge phase={seasonPhase} />}
                            {selectedSeason.status && <StatusBadge lifecycle={selectedSeason.status} />}
                            {(selectedSeason.isDefaultLegacy || selectedSeason.usesLegacyCollections) && (
                                <StatusBadge label="Legacy S1" variant="gold" />
                            )}
                        </div>
                    )}

                    {error && (
                        <span className="inline-flex items-center gap-1 text-xs text-red-300">
                            <AlertCircle size={13} />
                            <span>{error}</span>
                        </span>
                    )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                    {selectedSeasonId && !isOnSeasonWorkspaceRoute && (
                        <Link
                            to={`/admin/seasons/${selectedSeasonId}`}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-admin-green/10 hover:bg-admin-green/20 border border-admin-green/30 text-[11px] font-semibold text-admin-green transition-colors"
                            title="Open Selected Season Workspace"
                        >
                            <span className="hidden md:inline">Workspace</span>
                            <ExternalLink size={12} />
                        </Link>
                    )}

                    <button
                        type="button"
                        onClick={() => refreshContext(true)}
                        disabled={loading}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] font-semibold text-slate-300 transition-colors disabled:opacity-50"
                        title="Refresh tournament & season context"
                    >
                        <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
                        <span className="hidden sm:inline">Refresh</span>
                    </button>
                </div>
            </div>
        </div>
    );
};

export default AdminContextBar;
