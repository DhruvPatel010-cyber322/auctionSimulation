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
    CheckCircle2
} from 'lucide-react';
import { useAdminContext } from '../components/admin/AdminContext';
import StatusBadge from '../components/admin/StatusBadge';

/**
 * Operations Console (/admin/operations):
 * Converted cleanly into a unified launchpad pointing to each redesigned Admin module
 * so zero duplicate or conflicting legacy scoring/sync controls remain.
 */
const AdminPage = () => {
    const { selectedParent, selectedSeason } = useAdminContext();

    const modules = [
        {
            label: 'Tournament & Season Structure',
            desc: 'Parent competitions, season cloning, phase transitions & season closure',
            to: '/admin/tournaments',
            icon: Trophy
        },
        {
            label: 'User Management',
            desc: 'Participant directory, team assignments, and read-only enforcement',
            to: '/admin/users',
            icon: Users
        },
        {
            label: 'Team Management',
            desc: 'Franchise purses, squad limits, Playing XI/Captaincy locks & trades',
            to: '/admin/teams',
            icon: Shield
        },
        {
            label: 'Auction Management',
            desc: 'Live auction stage, timer overrides, RTM bids & unsold queue',
            to: '/admin/auction',
            icon: Gavel
        },
        {
            label: 'Retention & RTM',
            desc: 'Season 2+ retention configuration, card conversions & bonus RTM',
            to: '/admin/retention',
            icon: Repeat
        },
        {
            label: 'Points & Leaderboard',
            desc: 'Weekly Playing XI snapshot locking, week finalization & standings',
            to: '/admin/points',
            icon: BarChart3
        },
        {
            label: 'Matches & Schedule',
            desc: 'IPL fixture directory, season schedule milestones & live points sync',
            to: '/admin/schedule',
            icon: CalendarDays
        },
        {
            label: 'Activity Logs',
            desc: 'Immutable audit history, phase transitions & RTM lock snapshots',
            to: '/admin/logs',
            icon: ScrollText
        },
        {
            label: 'Settings',
            desc: 'Parent defaults, selection mode policies & safe system health status',
            to: '/admin/settings',
            icon: Settings
        }
    ];

    return (
        <div className="space-y-6">
            <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge label="Migration Complete" variant="green" />
                        {selectedParent?.name && <StatusBadge label={selectedParent.name} variant="blue" />}
                        {selectedSeason && (
                            <StatusBadge
                                label={selectedSeason.seasonName || `Season ${selectedSeason.seasonNumber ?? 1}`}
                                variant="gold"
                            />
                        )}
                    </div>
                    <h2 className="text-xl font-bold text-white tracking-tight">
                        Admin Operations Directory
                    </h2>
                    <p className="text-xs text-slate-400">
                        All weekly scoring, match sync, retention, audit, and league tools have been migrated into their dedicated Admin modules below.
                    </p>
                </div>

                <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-xs font-semibold text-emerald-300">
                    <CheckCircle2 size={14} />
                    <span>No Legacy Conflicts</span>
                </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {modules.map((item) => {
                    const Icon = item.icon;
                    return (
                        <Link
                            key={item.to}
                            to={item.to}
                            className="bg-admin-card border border-white/[0.08] hover:border-admin-green/40 rounded-2xl p-5 flex items-center justify-between gap-3 transition-colors"
                        >
                            <div className="flex items-center gap-3.5 min-w-0">
                                <div className="w-10 h-10 rounded-xl bg-admin-green/15 border border-admin-green/30 flex items-center justify-center text-admin-green shrink-0">
                                    <Icon size={18} />
                                </div>
                                <div className="min-w-0">
                                    <p className="text-sm font-bold text-white truncate">{item.label}</p>
                                    <p className="text-xs text-slate-400 line-clamp-2 mt-0.5">{item.desc}</p>
                                </div>
                            </div>
                            <ArrowRight size={15} className="text-slate-400 shrink-0" />
                        </Link>
                    );
                })}
            </div>
        </div>
    );
};

export default AdminPage;
