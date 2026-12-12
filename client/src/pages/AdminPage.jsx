import React from 'react';
import { Link } from 'react-router-dom';
import {
    Trophy,
    Users,
    Shield,
    Gavel,
    Repeat,
    BarChart3,
    CalendarDays,
    ScrollText,
    Settings,
    ArrowRight,
    Globe,
    ArrowLeftRight
} from 'lucide-react';
import PageHeader from '../components/admin/PageHeader';

const AdminPage = () => {
    const modules = [
        {
            label: 'Tournaments & Seasons',
            desc: 'Parent competitions, season setup, phase transitions, and season closure',
            to: '/admin/tournaments',
            icon: Trophy
        },
        {
            label: 'Live Auction',
            desc: 'Live bidding stage, automatic set progression, RTM handling, and unsold queue',
            to: '/admin/auction',
            icon: Gavel
        },
        {
            label: 'Teams',
            desc: 'Franchise purses, squad limits, owner assignments, and match locks',
            to: '/admin/teams',
            icon: Shield
        },
        {
            label: 'Global Players',
            desc: 'Global player identity catalog reusable across independent IPL seasons',
            to: '/admin/players',
            icon: Globe
        },
        {
            label: 'Retention & RTM',
            desc: 'Season 2+ retention slots, pricing, lock conversion, and bonus RTM cards',
            to: '/admin/retention',
            icon: Repeat
        },
        {
            label: 'Trades',
            desc: 'Trade window toggle, proposal tracking, and audit cancellations',
            to: '/admin/trades',
            icon: ArrowLeftRight
        },
        {
            label: 'Match Schedule',
            desc: 'IPL fixtures directory, milestone windows, and manual sync tools',
            to: '/admin/schedule',
            icon: CalendarDays
        },
        {
            label: 'Points & Leaderboard',
            desc: 'Weekly Playing XI locking, week finalization, and standings breakdown',
            to: '/admin/points',
            icon: BarChart3
        },
        {
            label: 'Users',
            desc: 'Season participants directory and franchise assignment controls',
            to: '/admin/users',
            icon: Users
        },
        {
            label: 'Activity Logs',
            desc: 'Chronological audit logs across tournament and season operations',
            to: '/admin/logs',
            icon: ScrollText
        },
        {
            label: 'Settings',
            desc: 'Tournament defaults, season auction/squad configuration, and system health',
            to: '/admin/settings',
            icon: Settings
        }
    ];

    return (
        <div className="space-y-6">
            <PageHeader
                title="Operations Directory"
                description="Direct links to every administrative workspace module."
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {modules.map((item) => {
                    const Icon = item.icon;
                    return (
                        <Link
                            key={item.to}
                            to={item.to}
                            className="bg-white border border-[#E2E8F0] hover:border-[#059669] rounded-lg p-5 flex items-center justify-between gap-3 transition-colors"
                        >
                            <div className="flex items-center gap-3.5 min-w-0">
                                <div className="w-9 h-9 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] flex items-center justify-center text-[#059669] shrink-0">
                                    <Icon size={17} />
                                </div>
                                <div className="min-w-0">
                                    <p className="text-sm font-semibold text-[#111827] truncate">{item.label}</p>
                                    <p className="text-xs text-[#64748B] line-clamp-2 mt-0.5">{item.desc}</p>
                                </div>
                            </div>
                            <ArrowRight size={15} className="text-[#64748B] shrink-0" />
                        </Link>
                    );
                })}
            </div>
        </div>
    );
};

export default AdminPage;
