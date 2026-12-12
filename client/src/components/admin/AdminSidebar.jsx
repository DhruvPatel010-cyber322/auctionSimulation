import React, { useState } from 'react';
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
    ChevronDown,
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
    const [collapsedGroups, setCollapsedGroups] = useState({});

    const toggleGroup = (label) => {
        setCollapsedGroups((prev) => ({ ...prev, [label]: !prev[label] }));
    };

    const seasonRoute = selectedSeasonId
        ? `/admin/seasons/${selectedSeasonId}`
        : selectedParentId
        ? `/admin/tournaments/${selectedParentId}/seasons`
        : '/admin/tournaments';

    const navGroups = [
        {
            label: 'Workspace',
            visible: true,
            items: [
                {
                    id: 'dashboard',
                    label: 'Overview',
                    to: '/admin',
                    icon: LayoutDashboard,
                    isActive: (path) => path === '/admin'
                },
                {
                    id: 'tournaments',
                    label: 'Tournaments',
                    to: '/admin/tournaments',
                    icon: Trophy,
                    isActive: (path) =>
                        path === '/admin/tournaments' ||
                        /^\/admin\/tournaments\/[^/]+\/seasons/.test(path)
                },
                ...(selectedSeasonId
                    ? [
                          {
                              id: 'seasons',
                              label: 'Season Workspace',
                              to: seasonRoute,
                              icon: Layers,
                              isActive: (path) =>
                                  path.startsWith('/admin/seasons') ||
                                  /^\/admin\/tournaments\/[^/]+\/season$/.test(path)
                          }
                      ]
                    : [])
            ]
        },
        {
            label: 'Season Management',
            visible: Boolean(selectedSeasonId),
            items: [
                { id: 'auction', label: 'Live Auction', to: '/admin/auction', icon: Gavel },
                { id: 'teams', label: 'Teams', to: '/admin/teams', icon: Shield },
                { id: 'retention', label: 'Retention & RTM', to: '/admin/retention', icon: Repeat },
                { id: 'trades', label: 'Trades', to: '/admin/trades', icon: ArrowLeftRight }
            ]
        },
        {
            label: 'Competition',
            visible: Boolean(selectedSeasonId),
            items: [
                { id: 'schedule', label: 'Match Schedule', to: '/admin/schedule', icon: CalendarDays },
                { id: 'points', label: 'Points & Leaderboard', to: '/admin/points', icon: BarChart3 }
            ]
        },
        {
            label: 'Administration',
            visible: true,
            items: [
                { id: 'players', label: 'Global Players', to: '/admin/players', icon: Globe },
                { id: 'users', label: 'Users', to: '/admin/users', icon: Users },
                { id: 'logs', label: 'Activity Logs', to: '/admin/logs', icon: ScrollText },
                { id: 'settings', label: 'Settings', to: '/admin/settings', icon: Settings }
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

    const renderNavContent = (isMobile = false) => {
        const showLabels = !collapsed || isMobile;

        return (
            <div className="flex flex-col h-full bg-[#111827] text-slate-300 border-r border-slate-800 select-none">
                {/* Brand Header */}
                <div className="h-16 px-4 flex items-center justify-between border-b border-slate-800/80 shrink-0">
                    <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-lg bg-[#059669] flex items-center justify-center text-white shrink-0">
                            <Trophy size={16} />
                        </div>
                        {showLabels && (
                            <div className="min-w-0">
                                <p className="text-sm font-semibold text-white tracking-tight truncate">
                                    IPL Fantasy
                                </p>
                                <p className="text-[11px] font-medium text-slate-400 truncate">
                                    Admin Console
                                </p>
                            </div>
                        )}
                    </div>

                    {isMobile ? (
                        <button
                            type="button"
                            onClick={onCloseMobile}
                            className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
                            aria-label="Close navigation"
                        >
                            <X size={18} />
                        </button>
                    ) : (
                        <button
                            type="button"
                            onClick={onToggleCollapse}
                            className="hidden lg:inline-flex p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
                            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                        >
                            {collapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
                        </button>
                    )}
                </div>

                {/* Navigation Groups */}
                <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5" aria-label="Admin Navigation">
                    {navGroups
                        .filter((g) => g.visible)
                        .map((group) => {
                            const isGroupCollapsed = Boolean(collapsedGroups[group.label]) && showLabels;
                            return (
                                <div key={group.label}>
                                    {showLabels && (
                                        <button
                                            type="button"
                                            onClick={() => toggleGroup(group.label)}
                                            className="w-full px-2.5 mb-1.5 flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-slate-400 hover:text-slate-200 transition-colors"
                                        >
                                            <span>{group.label}</span>
                                            <ChevronDown
                                                size={12}
                                                className={cn(
                                                    'transition-transform duration-150',
                                                    isGroupCollapsed && '-rotate-90'
                                                )}
                                            />
                                        </button>
                                    )}
                                    {!isGroupCollapsed && (
                                        <div className="space-y-0.5">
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
                                                        title={!showLabels ? item.label : undefined}
                                                        className={cn(
                                                            'flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] font-medium transition-colors',
                                                            active
                                                                ? 'bg-[#059669] text-white'
                                                                : 'text-slate-300 hover:text-white hover:bg-slate-800/70',
                                                            !showLabels && 'justify-center px-2'
                                                        )}
                                                    >
                                                        <Icon size={16} className="shrink-0" aria-hidden="true" />
                                                        {showLabels && <span className="truncate">{item.label}</span>}
                                                    </NavLink>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            );
                        })}

                    {showLabels && !selectedSeasonId && (
                        <div className="mx-1 p-3 rounded-lg bg-slate-800/60 border border-slate-700/60 text-xs text-slate-400 leading-relaxed">
                            Select or create a season to unlock Auction, Teams, Retention, Trades, Schedule, and Points navigation.
                        </div>
                    )}
                </nav>

                {/* Sign Out */}
                <div className="p-3 border-t border-slate-800/80 shrink-0">
                    <button
                        type="button"
                        onClick={handleLogout}
                        title={!showLabels ? 'Sign Out' : undefined}
                        className={cn(
                            'w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] font-medium text-slate-300 hover:text-red-300 hover:bg-slate-800 transition-colors',
                            !showLabels && 'justify-center px-2'
                        )}
                    >
                        <LogOut size={16} className="shrink-0" aria-hidden="true" />
                        {showLabels && <span>Sign Out</span>}
                    </button>
                </div>
            </div>
        );
    };

    return (
        <>
            <aside
                className={cn(
                    'hidden lg:block shrink-0 transition-all duration-150 sticky top-0 h-screen z-30',
                    collapsed ? 'w-16' : 'w-60'
                )}
            >
                {renderNavContent(false)}
            </aside>

            {mobileOpen && (
                <div className="fixed inset-0 z-50 lg:hidden flex">
                    <div
                        className="fixed inset-0 bg-slate-900/50"
                        onClick={onCloseMobile}
                        aria-hidden="true"
                    />
                    <div className="relative w-64 max-w-[85vw] h-full z-10 shadow-xl">
                        {renderNavContent(true)}
                    </div>
                </div>
            )}
        </>
    );
};

export default AdminSidebar;
