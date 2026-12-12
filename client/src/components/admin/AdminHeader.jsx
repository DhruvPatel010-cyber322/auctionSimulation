import React from 'react';
import { useLocation } from 'react-router-dom';
import { Menu, ShieldCheck, ChevronRight } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useAdminContext } from './AdminContext';

const ROUTE_META = [
    { match: (p) => p === '/admin', section: 'Overview', title: 'Admin Dashboard' },
    { match: (p) => p === '/admin/tournaments', section: 'Tournament', title: 'Tournament Management' },
    {
        match: (p) => /^\/admin\/tournaments\/[^/]+\/seasons/.test(p),
        section: 'Tournament',
        title: 'Child Seasons'
    },
    {
        match: (p) => p.startsWith('/admin/seasons') || /^\/admin\/tournaments\/[^/]+\/season$/.test(p),
        section: 'Tournament',
        title: 'Season Workspace'
    },
    { match: (p) => p === '/admin/users', section: 'Operations', title: 'User Management' },
    { match: (p) => p === '/admin/teams', section: 'Operations', title: 'Team Management' },
    { match: (p) => p === '/admin/players', section: 'Operations', title: 'Global Player Management' },
    { match: (p) => p === '/admin/auction', section: 'Operations', title: 'Auction Management' },
    { match: (p) => p === '/admin/retention', section: 'Operations', title: 'Retention & RTM' },
    { match: (p) => p === '/admin/trades', section: 'Operations', title: 'Trade Monitor' },
    { match: (p) => p === '/admin/points', section: 'Operations', title: 'Points & Leaderboard' },
    { match: (p) => p === '/admin/schedule', section: 'Operations', title: 'Matches & Schedule' },
    { match: (p) => p === '/admin/logs', section: 'System', title: 'Activity Logs' },
    { match: (p) => p === '/admin/settings', section: 'System', title: 'Settings' },
    { match: (p) => p === '/admin/operations', section: 'System', title: 'Operations Console' }
];

const AdminHeader = ({ onOpenMobileNav }) => {
    const location = useLocation();
    const { user } = useAuth();
    const { selectedParent, selectedSeason } = useAdminContext();

    const meta = ROUTE_META.find((r) => r.match(location.pathname)) || {
        section: 'Admin',
        title: 'Administration'
    };

    const displayName = user?.username || user?.email || 'Administrator';

    return (
        <header className="h-16 bg-admin-navy-light/95 backdrop-blur border-b border-white/[0.07] px-4 sm:px-6 flex items-center justify-between gap-4 sticky top-0 z-20">
            <div className="flex items-center gap-3 min-w-0">
                <button
                    type="button"
                    onClick={onOpenMobileNav}
                    className="lg:hidden p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 transition-colors"
                    aria-label="Open navigation menu"
                >
                    <Menu size={18} />
                </button>

                <div className="min-w-0">
                    <nav className="flex items-center gap-1.5 text-[11px] font-medium text-slate-400 truncate" aria-label="Breadcrumb">
                        <span>Admin</span>
                        <ChevronRight size={12} className="shrink-0 text-slate-600" />
                        <span>{meta.section}</span>
                        {selectedParent?.name && (
                            <>
                                <ChevronRight size={12} className="shrink-0 text-slate-600 hidden sm:inline" />
                                <span className="hidden sm:inline text-slate-300 truncate max-w-[160px]">
                                    {selectedParent.name}
                                </span>
                            </>
                        )}
                        {selectedSeason && (
                            <>
                                <ChevronRight size={12} className="shrink-0 text-slate-600 hidden md:inline" />
                                <span className="hidden md:inline text-admin-green truncate max-w-[140px]">
                                    {selectedSeason.seasonName || `Season ${selectedSeason.seasonNumber ?? selectedSeason.season ?? 1}`}
                                </span>
                            </>
                        )}
                    </nav>
                    <h1 className="text-base sm:text-lg font-bold text-white tracking-tight truncate">
                        {meta.title}
                    </h1>
                </div>
            </div>

            <div className="flex items-center gap-3 shrink-0">
                <div className="flex items-center gap-2.5 px-3 py-1.5 rounded-xl bg-admin-card border border-white/[0.08]">
                    <div className="w-7 h-7 rounded-lg bg-admin-green/15 border border-admin-green/30 flex items-center justify-center text-admin-green">
                        <ShieldCheck size={15} />
                    </div>
                    <div className="hidden sm:block text-left leading-tight">
                        <p className="text-xs font-semibold text-white max-w-[140px] truncate">{displayName}</p>
                        <p className="text-[10px] font-bold uppercase tracking-wider text-admin-green">Admin</p>
                    </div>
                </div>
            </div>
        </header>
    );
};

export default AdminHeader;
