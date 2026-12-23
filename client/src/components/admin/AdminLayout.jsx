import React, { Suspense, useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import {
    LayoutDashboard,
    Trophy,
    Gavel,
    Shield,
    Repeat,
    ArrowLeftRight,
    BarChart3,
    CalendarDays,
    Globe,
    Users,
    ScrollText,
    Settings,
    Menu
} from 'lucide-react';
import { AdminProvider, useAdminContext } from './AdminContext';
import AdminSidebar from './AdminSidebar';
import AdminHeader from './AdminHeader';
import AdminContextBar from './AdminContextBar';
import RouteFallback from '../RouteFallback';
import ErrorBoundary from '../ErrorBoundary';
import { resolveAdminMobileNavPaths } from '../../utils/mobileNavigation';
import { cn } from '../../lib/utils';

const ADMIN_NAV_META = {
    '/admin': { label: 'Overview', icon: LayoutDashboard },
    '/admin/tournaments': { label: 'Tournaments', icon: Trophy },
    '/admin/auction': { label: 'Auction', icon: Gavel },
    '/admin/teams': { label: 'Teams', icon: Shield },
    '/admin/retention': { label: 'Retention', icon: Repeat },
    '/admin/trades': { label: 'Trades', icon: ArrowLeftRight },
    '/admin/points': { label: 'Points', icon: BarChart3 },
    '/admin/schedule': { label: 'Schedule', icon: CalendarDays },
    '/admin/players': { label: 'Players', icon: Globe },
    '/admin/users': { label: 'Users', icon: Users },
    '/admin/logs': { label: 'Logs', icon: ScrollText },
    '/admin/settings': { label: 'Settings', icon: Settings }
};

const AdminLayoutInner = ({ children }) => {
    const location = useLocation();
    const { selectedSeasonId, selectedSeason } = useAdminContext();
    const [collapsed, setCollapsed] = useState(false);
    const [mobileOpen, setMobileOpen] = useState(false);

    const mobilePrimaryItems = useMemo(() => {
        const isReadOnly =
            selectedSeason?.status === 'CLOSED' ||
            selectedSeason?.status === 'ARCHIVED' ||
            selectedSeason?.seasonPhase === 'SEASON_ENDED';
        const paths = resolveAdminMobileNavPaths({
            hasSelectedSeason: Boolean(selectedSeasonId),
            seasonPhase: selectedSeason?.seasonPhase || null,
            seasonStatus: selectedSeason?.status || null,
            isReadOnly
        });
        return paths
            .slice(0, 5)
            .map((path) => ({ path, ...(ADMIN_NAV_META[path] || { label: 'More', icon: Menu }) }));
    }, [selectedSeasonId, selectedSeason]);

    const isPathActive = (target) => {
        if (target === '/admin') return location.pathname === '/admin';
        return location.pathname === target || location.pathname.startsWith(`${target}/`);
    };

    const isMoreActive = mobileOpen || !mobilePrimaryItems.some((item) => isPathActive(item.path));

    return (
        <div className="min-h-screen bg-[#F8FAFC] text-[#111827] flex overflow-x-hidden">
            <AdminSidebar
                collapsed={collapsed}
                onToggleCollapse={() => setCollapsed((prev) => !prev)}
                mobileOpen={mobileOpen}
                onCloseMobile={() => setMobileOpen(false)}
            />

            <div className="flex-1 flex flex-col min-w-0">
                <AdminHeader onOpenMobileNav={() => setMobileOpen(true)} />
                <div className="md:hidden">
                    <AdminContextBar compactMobile />
                </div>
                <main className="flex-1 p-3 sm:p-6 lg:p-8 pb-[calc(4.75rem+env(safe-area-inset-bottom))] lg:pb-8 max-w-7xl w-full mx-auto overflow-x-hidden">
                    <ErrorBoundary resetKey={location.pathname}>
                        <Suspense fallback={<RouteFallback label="Loading view..." />}>
                            {children || <Outlet />}
                        </Suspense>
                    </ErrorBoundary>
                </main>
            </div>

            {/* Phase-Aware Admin Mobile Bottom Navigation */}
            <nav
                aria-label="Admin Mobile Navigation"
                className="lg:hidden fixed bottom-0 left-0 right-0 bg-[#111827]/95 backdrop-blur-md border-t border-slate-800 z-30 flex items-stretch shadow-[0_-4px_12px_-2px_rgba(0,0,0,0.2)]"
                style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
            >
                {mobilePrimaryItems.map((item) => {
                    const Icon = item.icon;
                    const active = isPathActive(item.path);
                    return (
                        <NavLink
                            key={item.path}
                            to={item.path}
                            onClick={() => setMobileOpen(false)}
                            className={cn(
                                'flex-1 min-w-0 min-h-[56px] flex flex-col items-center justify-center gap-0.5 px-1 py-2 relative transition-colors',
                                active ? 'text-[#10B981]' : 'text-slate-400 hover:text-slate-200'
                            )}
                        >
                            {active && (
                                <span className="absolute top-0 left-1/2 -translate-x-1/2 w-8 h-0.5 rounded-full bg-[#10B981]" />
                            )}
                            <Icon size={20} strokeWidth={active ? 2.4 : 1.8} className="shrink-0" />
                            <span className="text-[10px] font-medium tracking-tight leading-tight truncate max-w-full">
                                {item.label}
                            </span>
                        </NavLink>
                    );
                })}

                <button
                    type="button"
                    onClick={() => setMobileOpen((prev) => !prev)}
                    aria-expanded={mobileOpen}
                    aria-label="Open full admin menu"
                    className={cn(
                        'flex-1 min-w-0 min-h-[56px] flex flex-col items-center justify-center gap-0.5 px-1 py-2 relative transition-colors',
                        isMoreActive ? 'text-[#10B981]' : 'text-slate-400 hover:text-slate-200'
                    )}
                >
                    {isMoreActive && (
                        <span className="absolute top-0 left-1/2 -translate-x-1/2 w-8 h-0.5 rounded-full bg-[#10B981]" />
                    )}
                    <Menu size={20} strokeWidth={isMoreActive ? 2.4 : 1.8} className="shrink-0" />
                    <span className="text-[10px] font-medium tracking-tight leading-tight truncate max-w-full">
                        More
                    </span>
                </button>
            </nav>
        </div>
    );
};

const AdminLayout = ({ children }) => {
    return (
        <AdminProvider>
            <AdminLayoutInner>{children}</AdminLayoutInner>
        </AdminProvider>
    );
};

export default AdminLayout;
