import React from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
    LayoutDashboard,
    Trophy,
    Layers,
    Users,
    Shield,
    Gavel,
    Repeat,
    ArrowLeftRight,
    BarChart3,
    CalendarDays,
    ScrollText,
    Settings,
    LogOut,
    ChevronLeft,
    ChevronRight,
    Sliders,
    Globe,
    X
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { useAuth } from '../../context/AuthContext';
import { useAdminContext } from './AdminContext';

const AdminSidebar = ({
    collapsed = false,
    onToggleCollapse,
    mobileOpen = false,
    onCloseMobile
}) => {
    const location = useLocation();
    const navigate = useNavigate();
    const { logout } = useAuth();
    const { selectedParentId, selectedSeasonId } = useAdminContext();

    const seasonRoute = selectedParentId
        ? `/admin/tournaments/${selectedParentId}/seasons`
        : selectedSeasonId
        ? `/admin/seasons/${selectedSeasonId}`
        : '/admin/tournaments';

    const navGroups = [
        {
            label: 'OVERVIEW',
            items: [
                {
                    id: 'dashboard',
                    label: 'Dashboard',
                    to: '/admin',
                    icon: LayoutDashboard,
                    isActive: (path) => path === '/admin'
                }
            ]
        },
        {
            label: 'TOURNAMENT',
            items: [
                {
                    id: 'tournaments',
                    label: 'Tournament Management',
                    to: '/admin/tournaments',
                    icon: Trophy,
                    isActive: (path) => path === '/admin/tournaments'
                },
                {
                    id: 'seasons',
                    label: 'Season Management',
                    to: seasonRoute,
                    icon: Layers,
                    isActive: (path) =>
                        path.startsWith('/admin/seasons') ||
                        /^\/admin\/tournaments\/[^/]+\/seasons/.test(path) ||
                        /^\/admin\/tournaments\/[^/]+\/season$/.test(path)
                }
            ]
        },
        {
            label: 'OPERATIONS',
            items: [
                { id: 'users', label: 'User Management', to: '/admin/users', icon: Users },
                { id: 'teams', label: 'Team Management', to: '/admin/teams', icon: Shield },
                { id: 'players', label: 'Global Player Management', to: '/admin/players', icon: Globe },
                { id: 'auction', label: 'Auction Management', to: '/admin/auction', icon: Gavel },
                { id: 'retention', label: 'Retention & RTM', to: '/admin/retention', icon: Repeat },
                { id: 'trades', label: 'Trade Monitor', to: '/admin/trades', icon: ArrowLeftRight },
                { id: 'points', label: 'Points & Leaderboard', to: '/admin/points', icon: BarChart3 },
                { id: 'schedule', label: 'Matches & Schedule', to: '/admin/schedule', icon: CalendarDays }
            ]
        },
        {
            label: 'SYSTEM',
            items: [
                { id: 'logs', label: 'Activity Logs', to: '/admin/logs', icon: ScrollText },
                { id: 'settings', label: 'Settings', to: '/admin/settings', icon: Settings },
                { id: 'operations', label: 'Operations Console', to: '/admin/operations', icon: Sliders }
            ]
        }
    ];

    const handleLogout = async () => {
        try {
            await logout();
        } finally {
            navigate('/email-login');
        }
    };

    const renderNavContent = (isMobile = false) => (
        <div className="flex flex-col h-full bg-admin-navy border-r border-white/[0.07] text-slate-200 select-none">
            <div className="h-16 px-4 flex items-center justify-between border-b border-white/[0.07] shrink-0">
                <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-admin-green/15 border border-admin-green/35 flex items-center justify-center text-admin-green shrink-0">
                        <Trophy size={18} />
                    </div>
                    {(!collapsed || isMobile) && (
                        <div className="min-w-0">
                            <p className="text-xs font-extrabold tracking-wider text-white uppercase truncate">
                                Cricket Ops
                            </p>
                            <p className="text-[10px] font-semibold tracking-widest text-admin-green uppercase truncate">
                                League Admin
                            </p>
                        </div>
                    )}
                </div>

                {isMobile ? (
                    <button
                        type="button"
                        onClick={onCloseMobile}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/5"
                        aria-label="Close navigation"
                    >
                        <X size={18} />
                    </button>
                ) : (
                    <button
                        type="button"
                        onClick={onToggleCollapse}
                        className="hidden lg:inline-flex p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/5 transition-colors"
                        aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                        title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                    >
                        {collapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
                    </button>
                )}
            </div>

            <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5" aria-label="Admin Navigation">
                {navGroups.map((group) => (
                    <div key={group.label}>
                        {(!collapsed || isMobile) && (
                            <p className="px-3 mb-2 text-[10px] font-bold uppercase tracking-widest text-slate-500">
                                {group.label}
                            </p>
                        )}
                        <div className="space-y-1">
                            {group.items.map((item) => {
                                const Icon = item.icon;
                                const active = item.isActive
                                    ? item.isActive(location.pathname)
                                    : location.pathname === item.to;

                                return (
                                    <NavLink
                                        key={item.id}
                                        to={item.to}
                                        onClick={() => isMobile && onCloseMobile?.()}
                                        title={collapsed && !isMobile ? item.label : undefined}
                                        className={cn(
                                            'flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-semibold transition-all border',
                                            active
                                                ? 'bg-admin-green/15 text-admin-green border-admin-green/30 shadow-sm'
                                                : 'text-slate-400 border-transparent hover:text-white hover:bg-white/[0.04]',
                                            collapsed && !isMobile && 'justify-center px-2'
                                        )}
                                    >
                                        <Icon size={17} className="shrink-0" aria-hidden="true" />
                                        {(!collapsed || isMobile) && (
                                            <span className="truncate">{item.label}</span>
                                        )}
                                    </NavLink>
                                );
                            })}
                        </div>
                    </div>
                ))}
            </nav>

            <div className="p-3 border-t border-white/[0.07] shrink-0">
                <button
                    type="button"
                    onClick={handleLogout}
                    title={collapsed && !isMobile ? 'Logout' : undefined}
                    className={cn(
                        'w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-semibold text-slate-400 hover:text-red-300 hover:bg-red-500/10 border border-transparent hover:border-red-500/20 transition-all',
                        collapsed && !isMobile && 'justify-center px-2'
                    )}
                >
                    <LogOut size={16} className="shrink-0" aria-hidden="true" />
                    {(!collapsed || isMobile) && <span>Sign Out</span>}
                </button>
            </div>
        </div>
    );

    return (
        <>
            <aside
                className={cn(
                    'hidden lg:block shrink-0 transition-all duration-200 sticky top-0 h-screen z-30',
                    collapsed ? 'w-[72px]' : 'w-64'
                )}
            >
                {renderNavContent(false)}
            </aside>

            {mobileOpen && (
                <div className="fixed inset-0 z-50 lg:hidden flex">
                    <div
                        className="fixed inset-0 bg-black/70 backdrop-blur-sm"
                        onClick={onCloseMobile}
                        aria-hidden="true"
                    />
                    <div className="relative w-72 max-w-[85vw] h-full z-10 shadow-2xl">
                        {renderNavContent(true)}
                    </div>
                </div>
            )}
        </>
    );
};

export default AdminSidebar;
