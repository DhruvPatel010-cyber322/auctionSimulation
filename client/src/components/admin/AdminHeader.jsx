import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Menu, ChevronDown, LogOut, Settings, ScrollText, Sliders, UserCircle } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import AdminContextBar from './AdminContextBar';

const ROUTE_META = [
    { match: (p) => p === '/admin', section: 'Workspace', title: 'Overview' },
    { match: (p) => p === '/admin/tournaments', section: 'Workspace', title: 'Tournaments' },
    {
        match: (p) => /^\/admin\/tournaments\/[^/]+\/seasons/.test(p),
        section: 'Workspace',
        title: 'Tournament Seasons'
    },
    {
        match: (p) => p.startsWith('/admin/seasons') || /^\/admin\/tournaments\/[^/]+\/season$/.test(p),
        section: 'Workspace',
        title: 'Season Workspace'
    },
    { match: (p) => p === '/admin/auction', section: 'Season Management', title: 'Live Auction' },
    { match: (p) => p === '/admin/teams', section: 'Season Management', title: 'Teams' },
    { match: (p) => p === '/admin/retention', section: 'Season Management', title: 'Retention & RTM' },
    { match: (p) => p === '/admin/trades', section: 'Season Management', title: 'Trades' },
    { match: (p) => p === '/admin/schedule', section: 'Competition', title: 'Match Schedule' },
    { match: (p) => p === '/admin/points', section: 'Competition', title: 'Points & Leaderboard' },
    { match: (p) => p === '/admin/players', section: 'Administration', title: 'Global Player Master' },
    { match: (p) => p === '/admin/users', section: 'Administration', title: 'Users' },
    { match: (p) => p === '/admin/logs', section: 'Administration', title: 'Activity Logs' },
    { match: (p) => p === '/admin/settings', section: 'Administration', title: 'Settings' },
    { match: (p) => p === '/admin/operations', section: 'Administration', title: 'Operations Directory' }
];

const AdminHeader = ({ onOpenMobileNav }) => {
    const location = useLocation();
    const navigate = useNavigate();
    const { user, logout } = useAuth();
    const [menuOpen, setMenuOpen] = useState(false);
    const menuRef = useRef(null);

    const meta = ROUTE_META.find((r) => r.match(location.pathname)) || {
        section: 'Admin',
        title: 'Administration'
    };

    const displayName = user?.username || user?.email || 'Administrator';
    const initial = displayName.charAt(0).toUpperCase();

    useEffect(() => {
        if (!menuOpen) return;
        const onClickOutside = (e) => {
            if (menuRef.current && !menuRef.current.contains(e.target)) {
                setMenuOpen(false);
            }
        };
        document.addEventListener('mousedown', onClickOutside);
        return () => document.removeEventListener('mousedown', onClickOutside);
    }, [menuOpen]);

    const handleLogout = async () => {
        setMenuOpen(false);
        try {
            await logout();
        } finally {
            navigate('/email-login');
        }
    };

    return (
        <header className="h-14 sm:h-16 bg-white border-b border-[#E2E8F0] px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-4 sticky top-0 z-20 pt-safe">
            <div className="flex items-center gap-3 min-w-0">
                <button
                    type="button"
                    onClick={onOpenMobileNav}
                    className="lg:hidden p-2 rounded-lg border border-[#E2E8F0] text-[#111827] hover:bg-[#F8FAFC] transition-colors"
                    aria-label="Open navigation menu"
                >
                    <Menu size={18} />
                </button>

                <div className="min-w-0">
                    <p className="text-[11px] font-medium text-[#64748B] truncate hidden sm:block">
                        {meta.section} / {meta.title}
                    </p>
                    <h1 className="text-base sm:text-lg font-semibold text-[#111827] tracking-tight truncate">
                        {meta.title}
                    </h1>
                </div>
            </div>

            <div className="flex items-center gap-3 shrink-0">
                {/* Unified Tournament -> Season Selector shown once on desktop */}
                <div className="hidden md:flex items-center">
                    <AdminContextBar />
                </div>

                {/* Profile Menu */}
                <div className="relative" ref={menuRef}>
                    <button
                        type="button"
                        onClick={() => setMenuOpen((prev) => !prev)}
                        className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] transition-colors"
                        aria-expanded={menuOpen}
                        aria-haspopup="menu"
                    >
                        <div className="w-7 h-7 rounded-md bg-[#059669] text-white text-xs font-semibold flex items-center justify-center shrink-0">
                            {initial}
                        </div>
                        <span className="hidden sm:inline text-xs font-medium text-[#111827] max-w-[120px] truncate">
                            {displayName}
                        </span>
                        <ChevronDown size={14} className="text-[#64748B]" />
                    </button>

                    {menuOpen && (
                        <div
                            role="menu"
                            className="absolute right-0 mt-1.5 w-48 bg-white border border-[#E2E8F0] rounded-lg shadow-lg py-1 z-30"
                        >
                            <div className="px-3 py-2 border-b border-[#E2E8F0]">
                                <p className="text-xs font-semibold text-[#111827] truncate">{displayName}</p>
                                <p className="text-[11px] text-[#64748B]">League Administrator</p>
                            </div>
                            <Link
                                to="/profile"
                                state={{ from: `${location.pathname}${location.search || ''}` }}
                                onClick={() => setMenuOpen(false)}
                                className="flex items-center gap-2 px-3 py-2 text-xs text-[#111827] hover:bg-[#F8FAFC]"
                            >
                                <UserCircle size={13} className="text-[#64748B]" /> Profile
                            </Link>
                            <Link
                                to="/admin/settings"
                                onClick={() => setMenuOpen(false)}
                                className="flex items-center gap-2 px-3 py-2 text-xs text-[#111827] hover:bg-[#F8FAFC]"
                            >
                                <Settings size={13} className="text-[#64748B]" /> Settings
                            </Link>
                            <Link
                                to="/admin/logs"
                                onClick={() => setMenuOpen(false)}
                                className="flex items-center gap-2 px-3 py-2 text-xs text-[#111827] hover:bg-[#F8FAFC]"
                            >
                                <ScrollText size={13} className="text-[#64748B]" /> Activity Logs
                            </Link>
                            <Link
                                to="/admin/operations"
                                onClick={() => setMenuOpen(false)}
                                className="flex items-center gap-2 px-3 py-2 text-xs text-[#111827] hover:bg-[#F8FAFC]"
                            >
                                <Sliders size={13} className="text-[#64748B]" /> Operations Directory
                            </Link>
                            <button
                                type="button"
                                onClick={handleLogout}
                                className="w-full flex items-center gap-2 px-3 py-2 text-xs text-[#DC2626] hover:bg-red-50 border-t border-[#E2E8F0] mt-1 pt-2"
                            >
                                <LogOut size={13} /> Sign Out
                            </button>
                        </div>
                    )}
                </div>
            </div>
        </header>
    );
};

export default AdminHeader;
