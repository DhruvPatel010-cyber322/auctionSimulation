import React, { useEffect, useMemo, useState } from 'react';
import {
    BookOpen,
    Users,
    Wallet,
    Shield,
    ArrowLeftRight,
    ClipboardList,
    Trophy,
    Gavel,
    ChevronDown,
    Lock
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getAuctionStatus } from '../services/api';
import {
    BATTING_POINTS,
    BID_INCREMENT_TIERS,
    BOWLING_POINTS,
    ECONOMY_RATE_POINTS,
    FIELDING_AND_BONUS_POINTS,
    PLAYING_XI_POSITION_GROUPS,
    RTM_STAGE_RULES,
    STRIKE_RATE_POINTS,
    deriveRulesConfigSummary
} from '../utils/rulesCatalog';
import { cn } from '../lib/utils';

const CATEGORIES = [
    { id: 'squad', label: 'Squad', fullTitle: 'Squad Composition', icon: Users },
    { id: 'purse', label: 'Purse & Bids', fullTitle: 'Purse and Bidding', icon: Wallet },
    { id: 'retention', label: 'Retention & RTM', fullTitle: 'Retention and RTM', icon: Shield },
    { id: 'trading', label: 'Trading', fullTitle: 'Trading Rules', icon: ArrowLeftRight },
    { id: 'xi', label: 'Playing XI', fullTitle: 'Playing XI Validation', icon: ClipboardList },
    { id: 'points', label: 'Points', fullTitle: 'Fantasy Points System', icon: Trophy },
    { id: 'auction', label: 'Auction', fullTitle: 'Auction Process', icon: Gavel }
];

const ScoringTable = ({ title, subtitle, rows, valueKey = 'value', labelKey = 'label' }) => (
    <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
        <div className="px-3 py-2 bg-slate-50 border-b border-slate-200">
            <h3 className="text-xs sm:text-sm font-bold text-slate-900">{title}</h3>
            {subtitle && <p className="text-[11px] text-slate-500 mt-0.5">{subtitle}</p>}
        </div>
        <table className="w-full text-xs">
            <tbody className="divide-y divide-slate-100">
                {rows.map((row) => {
                    const isNeg = row.negative || row.tone === 'neg';
                    const isPos = row.tone === 'pos';
                    const isNeutral = row.tone === 'neutral';
                    return (
                        <tr key={row[labelKey]}>
                            <td className="px-3 py-1.5 text-slate-700 font-medium">{row[labelKey]}</td>
                            <td
                                className={cn(
                                    'px-3 py-1.5 text-right font-black tabular-nums whitespace-nowrap',
                                    isNeg
                                        ? 'text-red-600'
                                        : isPos
                                        ? 'text-emerald-700'
                                        : isNeutral
                                        ? 'text-slate-400'
                                        : row.accent
                                        ? 'text-indigo-700'
                                        : 'text-slate-900'
                                )}
                            >
                                {row[valueKey]}
                            </td>
                        </tr>
                    );
                })}
            </tbody>
        </table>
    </div>
);

const RulesPage = () => {
    const { user } = useAuth();
    const activeSeasonId = user?.seasonId || user?.tournamentId || null;

    const [auctionPayload, setAuctionPayload] = useState(null);
    const [loadedSeasonId, setLoadedSeasonId] = useState(null);
    const [openSections, setOpenSections] = useState({
        squad: true,
        purse: true,
        retention: false,
        trading: false,
        xi: false,
        points: false,
        auction: false
    });

    const loadingConfig = Boolean(activeSeasonId && loadedSeasonId !== activeSeasonId);

    useEffect(() => {
        if (!activeSeasonId) return;
        let cancelled = false;
        getAuctionStatus(activeSeasonId)
            .then((data) => {
                if (!cancelled) setAuctionPayload(data || null);
            })
            .catch(() => {
                if (!cancelled) setAuctionPayload(null);
            })
            .finally(() => {
                if (!cancelled) setLoadedSeasonId(activeSeasonId);
            });
        return () => {
            cancelled = true;
        };
    }, [activeSeasonId]);

    const rules = useMemo(() => deriveRulesConfigSummary(auctionPayload), [auctionPayload]);

    const toggleSection = (id) => {
        setOpenSections((prev) => ({ ...prev, [id]: !prev[id] }));
    };

    const jumpToSection = (id) => {
        setOpenSections((prev) => ({ ...prev, [id]: true }));
        setTimeout(() => {
            document.getElementById(`rule-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 40);
    };

    return (
        <div className="max-w-5xl mx-auto px-1 sm:px-4 md:px-6 py-2 sm:py-6 space-y-4 pb-12">
            {/* Compact Header */}
            <header className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-slate-900 text-emerald-400 flex items-center justify-center shrink-0">
                        <BookOpen size={20} aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                        <h1 className="text-xl sm:text-2xl font-black text-slate-900 leading-tight">
                            League Rules &amp; Scoring
                        </h1>
                        <p className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-2">
                            {rules.seasonName && <span className="font-semibold text-slate-700">{rules.seasonName}</span>}
                            {rules.seasonYear && <span>IPL {rules.seasonYear}</span>}
                            {loadingConfig && <span>Loading season config...</span>}
                            {!loadingConfig && !rules.hasLiveConfig && <span>Showing standard IPL defaults</span>}
                        </p>
                    </div>
                </div>
                {rules.isReadOnly && (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-bold shrink-0">
                        <Lock size={12} aria-hidden="true" /> Historical Rules
                    </span>
                )}
            </header>

            {/* Quick Category Jump Bar */}
            <nav
                aria-label="Rule categories"
                className="flex gap-1.5 overflow-x-auto scrollbar-hide pb-1"
            >
                {CATEGORIES.map((cat) => {
                    const Icon = cat.icon;
                    const active = Boolean(openSections[cat.id]);
                    return (
                        <button
                            key={cat.id}
                            type="button"
                            onClick={() => jumpToSection(cat.id)}
                            className={cn(
                                'shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors whitespace-nowrap',
                                active
                                    ? 'bg-emerald-600 text-white border-emerald-600'
                                    : 'bg-white text-slate-700 border-slate-200 hover:border-emerald-400'
                            )}
                        >
                            <Icon size={13} aria-hidden="true" />
                            <span>{cat.label}</span>
                        </button>
                    );
                })}
            </nav>

            {/* Expandable Rule Sections */}
            <div className="space-y-3">
                {/* 1. Squad Composition */}
                <section id="rule-squad" className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden scroll-mt-20">
                    <button
                        type="button"
                        onClick={() => toggleSection('squad')}
                        aria-expanded={openSections.squad}
                        className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition-colors"
                    >
                        <span className="flex items-center gap-2.5 font-black text-sm sm:text-base text-slate-900">
                            <Users size={18} className="text-emerald-600 shrink-0" aria-hidden="true" />
                            Squad Composition
                        </span>
                        <ChevronDown size={17} className={cn('text-slate-400 transition-transform shrink-0', openSections.squad && 'rotate-180')} aria-hidden="true" />
                    </button>
                    {openSections.squad && (
                        <div className="px-4 pb-4 pt-1 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                                <p className="text-[10px] font-bold uppercase text-slate-500">Max Squad Size</p>
                                <p className="text-lg font-black text-slate-900 tabular-nums">{rules.maxSquadSize} Players</p>
                            </div>
                            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                                <p className="text-[10px] font-bold uppercase text-slate-500">Overseas Limit</p>
                                <p className="text-lg font-black text-slate-900 tabular-nums">Max {rules.maxOverseas}</p>
                            </div>
                            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                                <p className="text-[10px] font-bold uppercase text-slate-500">Minimum Squad</p>
                                <p className="text-lg font-black text-slate-900 tabular-nums">
                                    {rules.minSquadSize ? `${rules.minSquadSize} Players` : 'Not enforced'}
                                </p>
                            </div>
                        </div>
                    )}
                </section>

                {/* 2. Purse & Bidding */}
                <section id="rule-purse" className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden scroll-mt-20">
                    <button
                        type="button"
                        onClick={() => toggleSection('purse')}
                        aria-expanded={openSections.purse}
                        className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition-colors"
                    >
                        <span className="flex items-center gap-2.5 font-black text-sm sm:text-base text-slate-900">
                            <Wallet size={18} className="text-emerald-600 shrink-0" aria-hidden="true" />
                            Purse and Bidding
                        </span>
                        <ChevronDown size={17} className={cn('text-slate-400 transition-transform shrink-0', openSections.purse && 'rotate-180')} aria-hidden="true" />
                    </button>
                    {openSections.purse && (
                        <div className="px-4 pb-4 pt-2 border-t border-slate-100 space-y-3">
                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
                                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                                    <span className="text-[10px] font-bold uppercase text-slate-500 block">Initial Purse</span>
                                    <strong className="text-base font-black text-emerald-700 tabular-nums">₹{rules.defaultPurse} Cr</strong>
                                </div>
                                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                                    <span className="text-[10px] font-bold uppercase text-slate-500 block">Bid Timer Reset</span>
                                    <strong className="text-base font-black text-slate-900 tabular-nums">{rules.bidDuration}s</strong>
                                </div>
                                {rules.maxPurseCeiling && (
                                    <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 col-span-2 sm:col-span-1">
                                        <span className="text-[10px] font-bold uppercase text-slate-500 block">Max Purse Ceiling</span>
                                        <strong className="text-base font-black text-slate-900 tabular-nums">₹{rules.maxPurseCeiling} Cr</strong>
                                    </div>
                                )}
                            </div>

                            <div className="border border-slate-200 rounded-xl overflow-hidden">
                                <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-800">
                                    Minimum Bid Increments
                                </div>
                                <table className="w-full text-xs">
                                    <tbody className="divide-y divide-slate-100">
                                        {BID_INCREMENT_TIERS.map((tier) => (
                                            <tr key={tier.range}>
                                                <td className="px-3 py-2 text-slate-700 font-medium">{tier.range}</td>
                                                <td className="px-3 py-2 text-right font-black text-slate-900 tabular-nums">{tier.increment}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            <p className="text-xs text-slate-500">
                                The opening bid on an unbid player matches their base price. Each valid higher bid resets the server-authoritative deadline to {rules.bidDuration} seconds.
                            </p>
                        </div>
                    )}
                </section>

                {/* 3. Retention & RTM */}
                <section id="rule-retention" className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden scroll-mt-20">
                    <button
                        type="button"
                        onClick={() => toggleSection('retention')}
                        aria-expanded={openSections.retention}
                        className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition-colors"
                    >
                        <span className="flex items-center gap-2.5 font-black text-sm sm:text-base text-slate-900">
                            <Shield size={18} className="text-emerald-600 shrink-0" aria-hidden="true" />
                            Retention and RTM
                        </span>
                        <ChevronDown size={17} className={cn('text-slate-400 transition-transform shrink-0', openSections.retention && 'rotate-180')} aria-hidden="true" />
                    </button>
                    {openSections.retention && (
                        <div className="px-4 pb-4 pt-2 border-t border-slate-100 space-y-3 text-xs sm:text-sm text-slate-700">
                            {rules.isLegacySeasonOne ? (
                                <p className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
                                    Retention and Right to Match (RTM) apply only to Season 2+ editions. Season 1 starts fresh with full franchise purses.
                                </p>
                            ) : (
                                <>
                                    {rules.retentionConfig && (
                                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                                            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                                                <span className="text-[10px] font-bold uppercase text-slate-500 block">Max Retentions</span>
                                                <strong className="text-sm font-black text-slate-900 tabular-nums">
                                                    {rules.retentionConfig.maxRetentions ?? 'Not set'}
                                                </strong>
                                            </div>
                                            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                                                <span className="text-[10px] font-bold uppercase text-slate-500 block">Base RTM Cards</span>
                                                <strong className="text-sm font-black text-slate-900 tabular-nums">
                                                    {rules.retentionConfig.baseRtmCards ?? 0}
                                                </strong>
                                            </div>
                                            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                                                <span className="text-[10px] font-bold uppercase text-slate-500 block">Pricing Mode</span>
                                                <strong className="text-xs font-black text-slate-900">
                                                    {rules.retentionConfig.pricingModeLabel}
                                                </strong>
                                            </div>
                                            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                                                <span className="text-[10px] font-bold uppercase text-slate-500 block">RTM Window</span>
                                                <strong className="text-sm font-black text-slate-900 tabular-nums">
                                                    {rules.rtmDurationSeconds}s / stage
                                                </strong>
                                            </div>
                                        </div>
                                    )}
                                    {rules.retentionConfig?.pricingMode === 'PREDEFINED_SLOTS' && rules.retentionConfig.predefinedSlotPrices.length > 0 && (
                                        <div className="flex flex-wrap gap-1.5 text-xs">
                                            {rules.retentionConfig.predefinedSlotPrices.map((price, idx) => (
                                                <span key={idx} className="px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 font-bold tabular-nums">
                                                    Slot #{idx + 1}: ₹{price} Cr
                                                </span>
                                            ))}
                                        </div>
                                    )}
                                    <ul className="space-y-1.5 text-xs text-slate-600 list-disc pl-4">
                                        <li>Selections stay as a <strong>local draft</strong> until you click <strong>Review &amp; Retain</strong> and confirm once. Once submitted, retention is permanently locked for your franchise (0 retentions allowed).</li>
                                        <li>Unused retention slots convert into RTM cards: <code className="text-[11px] bg-slate-100 px-1 rounded">Base RTM + Unused Slots + Admin Bonus − Used RTM</code>.</li>
                                        <li>Each franchise enters the auction with <code className="text-[11px] bg-slate-100 px-1 rounded">Initial Purse − Retention Spend</code>.</li>
                                    </ul>

                                    <div className="border border-slate-200 rounded-xl overflow-hidden">
                                        <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-800">
                                            3-Stage RTM Process ({rules.rtmDurationSeconds}s per stage)
                                        </div>
                                        <div className="divide-y divide-slate-100">
                                            {RTM_STAGE_RULES.map((r) => (
                                                <div key={r.stage} className="px-3 py-2 text-xs space-y-0.5">
                                                    <div className="flex flex-wrap items-center justify-between gap-1">
                                                        <strong className="text-slate-900">{r.stage}</strong>
                                                        <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                                                            {r.actor}
                                                        </span>
                                                    </div>
                                                    <p className="text-slate-600">{r.action}</p>
                                                    <p className="text-[11px] text-slate-500"><strong>Timeout:</strong> {r.timeout}</p>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                </>
                            )}
                        </div>
                    )}
                </section>

                {/* 4. Trading */}
                <section id="rule-trading" className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden scroll-mt-20">
                    <button
                        type="button"
                        onClick={() => toggleSection('trading')}
                        aria-expanded={openSections.trading}
                        className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition-colors"
                    >
                        <span className="flex items-center gap-2.5 font-black text-sm sm:text-base text-slate-900">
                            <ArrowLeftRight size={18} className="text-emerald-600 shrink-0" aria-hidden="true" />
                            Trading
                        </span>
                        <ChevronDown size={17} className={cn('text-slate-400 transition-transform shrink-0', openSections.trading && 'rotate-180')} aria-hidden="true" />
                    </button>
                    {openSections.trading && (
                        <div className="px-4 pb-4 pt-2 border-t border-slate-100 space-y-2.5 text-xs text-slate-600">
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                                {['Buy Players', 'Sell Players', 'Player Exchange', 'Players + Purse'].map((m) => (
                                    <div key={m} className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-center font-bold text-slate-800">
                                        {m}
                                    </div>
                                ))}
                            </div>
                            <ul className="space-y-1.5 list-disc pl-4">
                                <li>Purse-only transfers (0 players on both sides) are not allowed.</li>
                                <li>Each player may only be traded <strong>once per season</strong>.</li>
                                <li>Both franchises must remain within purse, squad size ({rules.maxSquadSize} max), and overseas ({rules.maxOverseas} max) limits after the deal.</li>
                                <li>Proposals can be accepted, rejected, withdrawn, or countered while the admin trading window is open. Traded players are removed from active Playing XI; unaffected players remain selected.</li>
                            </ul>
                        </div>
                    )}
                </section>

                {/* 5. Playing XI */}
                <section id="rule-xi" className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden scroll-mt-20">
                    <button
                        type="button"
                        onClick={() => toggleSection('xi')}
                        aria-expanded={openSections.xi}
                        className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition-colors"
                    >
                        <span className="flex items-center gap-2.5 font-black text-sm sm:text-base text-slate-900">
                            <ClipboardList size={18} className="text-emerald-600 shrink-0" aria-hidden="true" />
                            Playing XI
                        </span>
                        <ChevronDown size={17} className={cn('text-slate-400 transition-transform shrink-0', openSections.xi && 'rotate-180')} aria-hidden="true" />
                    </button>
                    {openSections.xi && (
                        <div className="px-4 pb-4 pt-2 border-t border-slate-100 space-y-3">
                            <div className="grid grid-cols-3 gap-2 text-center">
                                <div className="p-2.5 rounded-xl bg-red-50 border border-red-100">
                                    <p className="text-sm sm:text-base font-black text-red-700">Max 4</p>
                                    <p className="text-[10px] font-bold uppercase text-red-800/80">Overseas</p>
                                </div>
                                <div className="p-2.5 rounded-xl bg-blue-50 border border-blue-100">
                                    <p className="text-sm sm:text-base font-black text-blue-700">Min 1</p>
                                    <p className="text-[10px] font-bold uppercase text-blue-800/80">Wicket Keeper</p>
                                </div>
                                <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-100">
                                    <p className="text-sm sm:text-base font-black text-emerald-700">Min 5</p>
                                    <p className="text-[10px] font-bold uppercase text-emerald-800/80">Bowler / AR</p>
                                </div>
                            </div>

                            <div className="border border-slate-200 rounded-xl overflow-hidden">
                                <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-800">
                                    Batting Position Eligibility
                                </div>
                                <table className="w-full text-xs">
                                    <tbody className="divide-y divide-slate-100">
                                        {PLAYING_XI_POSITION_GROUPS.map((g) => (
                                            <tr key={g.positions}>
                                                <td className="px-3 py-2 font-black text-slate-900 whitespace-nowrap">Pos {g.positions}</td>
                                                <td className="px-3 py-2 text-slate-600">{g.label}</td>
                                                <td className="px-3 py-2 text-right font-bold text-slate-800">{g.groups}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            <p className="text-xs text-slate-500">
                                Captain earns <strong>2×</strong> points and Vice-Captain earns <strong>1.5×</strong> points. Lineups lock when weekly scoring locks are enabled by the admin.
                            </p>
                        </div>
                    )}
                </section>

                {/* 6. Fantasy Points System */}
                <section id="rule-points" className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden scroll-mt-20">
                    <button
                        type="button"
                        onClick={() => toggleSection('points')}
                        aria-expanded={openSections.points}
                        className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition-colors"
                    >
                        <span className="flex items-center gap-2.5 font-black text-sm sm:text-base text-slate-900">
                            <Trophy size={18} className="text-emerald-600 shrink-0" aria-hidden="true" />
                            Fantasy Points System
                        </span>
                        <ChevronDown size={17} className={cn('text-slate-400 transition-transform shrink-0', openSections.points && 'rotate-180')} aria-hidden="true" />
                    </button>
                    {openSections.points && (
                        <div className="px-4 pb-4 pt-2 border-t border-slate-100 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                            <ScoringTable title="Batting" rows={BATTING_POINTS} />
                            <ScoringTable title="Bowling" rows={BOWLING_POINTS} />
                            <ScoringTable title="Fielding & Bonus" rows={FIELDING_AND_BONUS_POINTS} />
                            <ScoringTable
                                title="Strike Rate"
                                subtitle="Min 20 runs OR 10 balls"
                                rows={STRIKE_RATE_POINTS}
                                labelKey="range"
                            />
                            <div className="lg:col-span-2">
                                <ScoringTable
                                    title="Economy Rate"
                                    subtitle="Min 2 overs bowled"
                                    rows={ECONOMY_RATE_POINTS}
                                    labelKey="range"
                                />
                            </div>
                        </div>
                    )}
                </section>

                {/* 7. Auction Process */}
                <section id="rule-auction" className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden scroll-mt-20">
                    <button
                        type="button"
                        onClick={() => toggleSection('auction')}
                        aria-expanded={openSections.auction}
                        className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition-colors"
                    >
                        <span className="flex items-center gap-2.5 font-black text-sm sm:text-base text-slate-900">
                            <Gavel size={18} className="text-emerald-600 shrink-0" aria-hidden="true" />
                            Auction Process
                        </span>
                        <ChevronDown size={17} className={cn('text-slate-400 transition-transform shrink-0', openSections.auction && 'rotate-180')} aria-hidden="true" />
                    </button>
                    {openSections.auction && (
                        <div className="px-4 pb-4 pt-2 border-t border-slate-100 space-y-3 text-xs text-slate-600">
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                                <div className="p-3 rounded-xl bg-slate-900 text-white">
                                    <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 block mb-1">1 · Set Starts</span>
                                    <p className="text-xs text-slate-200">
                                        In Automatic Set mode, the admin starts a set once and each eligible player is nominated in sequence.
                                    </p>
                                </div>
                                <div className="p-3 rounded-xl bg-slate-900 text-white">
                                    <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 block mb-1">2 · Live Bidding</span>
                                    <p className="text-xs text-slate-200">
                                        Every valid bid resets the synchronized server timer to <strong>{rules.bidDuration}s</strong>.
                                    </p>
                                </div>
                                <div className="p-3 rounded-xl bg-slate-900 text-white">
                                    <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 block mb-1">3 · Hammer &amp; Next</span>
                                    <p className="text-xs text-slate-200">
                                        At 0s, eligible RTM opens ({rules.rtmDurationSeconds}s/stage); otherwise the player is sold/unsold and advances after <strong>{rules.transitionDurationSeconds}s</strong>.
                                    </p>
                                </div>
                            </div>
                            <p>
                                Automation stops automatically when the current set completes and waits for the admin to start the next set. Manual nomination, pause/resume, and unsold player requeue remain supported.
                            </p>
                        </div>
                    )}
                </section>
            </div>
        </div>
    );
};

export default RulesPage;
