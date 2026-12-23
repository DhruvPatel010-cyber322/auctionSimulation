import React from 'react';
import { History, Shield, Sparkles } from 'lucide-react';
import TeamLogo from './TeamLogo';
import { toCr } from '../utils/formatCurrency';
import { cn } from '../lib/utils';

/**
 * Displays authoritative Season 2+ Previous Fantasy Franchise ownership,
 * previous purchase price, RTM eligibility, and remaining RTM cards.
 * Distinct from real-world IPL franchise fields; hides/shows neutral note when absent.
 */
const PreviousFantasyTeamCard = ({ player, compact = false, showEmptyForSeasonTwo = false }) => {
    const prevTeam = player?.previousFantasyTeam;

    if (!prevTeam) {
        if (!showEmptyForSeasonTwo) return null;
        return (
            <div className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-500 flex items-center gap-2">
                <History size={13} className="text-slate-400 shrink-0" />
                <span>No previous fantasy team</span>
            </div>
        );
    }

    const rtmCards = prevTeam.remainingRtmCards;
    const hasCards = rtmCards != null && Number(rtmCards) > 0;
    const isEligible = Boolean(prevTeam.rtmEligible);

    return (
        <div
            className={cn(
                'rounded-xl border border-indigo-200/80 bg-indigo-50/50',
                compact ? 'px-2.5 py-2 space-y-1.5' : 'p-3.5 space-y-2.5'
            )}
        >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-700 inline-flex items-center gap-1 shrink-0">
                    <History size={11} /> Prev Team
                </span>
                <div className="flex flex-wrap items-center gap-1">
                    <span
                        className={cn(
                            'px-1.5 py-0.5 rounded-full text-[10px] font-bold inline-flex items-center gap-0.5 leading-none',
                            isEligible
                                ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                                : 'bg-slate-100 text-slate-600 border border-slate-200'
                        )}
                    >
                        <Shield size={9} />
                        {isEligible ? 'RTM Eligible' : 'No RTM'}
                    </span>
                    {rtmCards != null && (
                        <span
                            className={cn(
                                'px-1.5 py-0.5 rounded-full text-[10px] font-bold inline-flex items-center gap-0.5 tabular-nums leading-none',
                                hasCards
                                    ? 'bg-amber-100 text-amber-800 border border-amber-200'
                                    : 'bg-slate-100 text-slate-500 border border-slate-200'
                            )}
                        >
                            <Sparkles size={9} />
                            {rtmCards} Left
                        </span>
                    )}
                </div>
            </div>

            <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                    <div className={cn('rounded-lg bg-white border border-indigo-100 p-0.5 flex items-center justify-center shrink-0', compact ? 'w-7 h-7' : 'w-8 h-8')}>
                        <TeamLogo
                            code={prevTeam.code}
                            src={prevTeam.logo}
                            className="w-full h-full object-contain"
                            fallbackClassName="w-full h-full text-[9px] font-black text-indigo-700"
                        />
                    </div>
                    <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900 truncate leading-tight">
                            {prevTeam.name} <span className="text-slate-500 font-semibold">({prevTeam.code})</span>
                        </p>
                        {isEligible && rtmCards === 0 && (
                            <p className="text-[10px] text-amber-700 font-medium leading-tight">
                                0 RTM cards remaining
                            </p>
                        )}
                    </div>
                </div>

                <div className="text-right shrink-0">
                    <p className="text-[9px] uppercase tracking-wider text-slate-500 font-semibold leading-none">Prev Price</p>
                    <p className="text-xs sm:text-sm font-black text-slate-900 tabular-nums leading-tight mt-0.5">
                        {prevTeam.formerSoldPrice != null ? `₹${toCr(prevTeam.formerSoldPrice)} Cr` : '—'}
                    </p>
                </div>
            </div>
        </div>
    );
};

export default PreviousFantasyTeamCard;
