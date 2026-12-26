import React, { Suspense, useState, useEffect, useCallback, useMemo } from 'react';
import { Outlet, NavLink, Link, useNavigate, useLocation } from 'react-router-dom';
import { LayoutDashboard, Gavel, Users, UserCircle, Menu, BookOpen, LogOut, ShieldHalf, ShieldCheck, SlidersHorizontal, Trophy, Check, ArrowLeftRight, ArrowLeft, Zap, Activity, ListOrdered, Lock, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { cn } from '../lib/utils';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import { getTeams, getSeasonEntryStatus } from '../services/api';
import SeasonEndedModal from '../components/SeasonEndedModal';
import RouteFallback from '../components/RouteFallback';
import ErrorBoundary from '../components/ErrorBoundary';
import TeamLogo from '../components/TeamLogo';
import { getTeamLogo, normalizeTeamCode, IPL_TEAM_LOGOS } from '../utils/teamLogos';
import { resolveParticipantMobileNav, isRouteInList } from '../utils/mobileNavigation';

const MainLayout = () => {
    const navigate = useNavigate();
    const location = useLocation();
    const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
    const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(() => {
        try {
            return localStorage.getItem('auction_sidebar_collapsed') === '1';
        } catch {
            return false;
        }
    });
    const toggleSidebarCollapse = useCallback(() => {
        setIsSidebarCollapsed((prev) => {
            const next = !prev;
            try {
                localStorage.setItem('auction_sidebar_collapsed', next ? '1' : '0');
            } catch {
                // ignore storage limits
            }
            return next;
        });
    }, []);
    const { user: team, logout, refreshUser } = useAuth(); // Map user to team for compatibility
    const { socket } = useSocket();
    const [fetchedTeamDetails, setFetchedTeamDetails] = useState(null);
    const [activeUsers, setActiveUsers] = useState([]);
    const [activePresence, setActivePresence] = useState({ teams: [], adminsOnline: 0, spectatorsOnline: 0 });
    const [seasonEntryStatus, setSeasonEntryStatus] = useState(null);
    const [tradingStatus, setTradingStatus] = useState({ seasonId: null, isOpen: false });
    const [auctionLiveStatus, setAuctionLiveStatus] = useState({ seasonId: null, isLive: false });
    const [showEndedModal, setShowEndedModal] = useState(false);

    const activeSeasonId = team?.seasonId || team?.tournamentId || null;
    const isHistoricalSeason = Boolean(
        team?.readOnly ||
        seasonEntryStatus?.isReadOnly ||
        seasonEntryStatus?.status === 'CLOSED' ||
        seasonEntryStatus?.status === 'ARCHIVED' ||
        seasonEntryStatus?.seasonPhase === 'SEASON_ENDED' ||
        seasonEntryStatus?.season?.status === 'CLOSED' ||
        seasonEntryStatus?.season?.status === 'ARCHIVED' ||
        seasonEntryStatus?.season?.seasonPhase === 'SEASON_ENDED'
    );

    const teamDetails = useMemo(() => {
        if (!team) return null;
        const baseCode = normalizeTeamCode(team.code || team.teamCode || team.id);
        const base = {
            ...team,
            code: baseCode || team.code || null,
            logo: getTeamLogo(baseCode, team.logo),
            seasonId: activeSeasonId
        };
        if (
            fetchedTeamDetails &&
            fetchedTeamDetails.seasonId === activeSeasonId &&
            (!baseCode || normalizeTeamCode(fetchedTeamDetails.code || fetchedTeamDetails.teamCode || fetchedTeamDetails.id) === baseCode)
        ) {
            return {
                ...base,
                ...fetchedTeamDetails,
                code: fetchedTeamDetails.code || base.code,
                logo: getTeamLogo(fetchedTeamDetails.code || baseCode, fetchedTeamDetails.logo || base.logo),
                seasonId: activeSeasonId
            };
        }
        return base;
    }, [team, fetchedTeamDetails, activeSeasonId]);
    const isTradingOpen =
        tradingStatus.seasonId && activeSeasonId && String(tradingStatus.seasonId) === String(activeSeasonId)
            ? Boolean(tradingStatus.isOpen)
            : false;
    const isAuctionLive =
        auctionLiveStatus.seasonId && activeSeasonId && String(auctionLiveStatus.seasonId) === String(activeSeasonId)
            ? Boolean(auctionLiveStatus.isLive)
            : false;
    const activeTeamCode = normalizeTeamCode(
        teamDetails?.seasonId === activeSeasonId
            ? (teamDetails?.code || teamDetails?.teamCode || teamDetails?.id || team?.code || team?.teamCode || team?.id)
            : (team?.code || team?.teamCode || team?.id)
    );
    const hasCanonicalIplTeam = Boolean(
        team?.role !== 'spectator' &&
        activeTeamCode &&
        (IPL_TEAM_LOGOS[activeTeamCode] || teamDetails?.logo || team?.logo)
    );
    const resolvedHeaderLogo = hasCanonicalIplTeam
        ? getTeamLogo(
            activeTeamCode,
            (teamDetails?.seasonId === activeSeasonId ? teamDetails?.logo : null) || team?.logo
        )
        : null;

    const checkCurrentSeasonStatus = useCallback(async () => {
        if (!activeSeasonId) return;
        try {
            const res = await getSeasonEntryStatus(activeSeasonId);
            setSeasonEntryStatus(res);
            if (res?.shouldShowEndedPopup) {
                setShowEndedModal(true);
            }
        } catch {
            // Silently ignore if season status check is unavailable
        }
    }, [activeSeasonId]);

    useEffect(() => {
        if (!activeSeasonId) return;
        let cancelled = false;
        getSeasonEntryStatus(activeSeasonId)
            .then((res) => {
                if (cancelled) return;
                setSeasonEntryStatus(res);
                if (typeof res?.isTradingOpen === 'boolean') {
                    setTradingStatus({ seasonId: activeSeasonId, isOpen: res.isTradingOpen });
                } else if (typeof res?.season?.isTradingOpen === 'boolean') {
                    setTradingStatus({ seasonId: activeSeasonId, isOpen: res.season.isTradingOpen });
                }
                if (res?.shouldShowEndedPopup) {
                    setShowEndedModal(true);
                }
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [activeSeasonId]);

    // Sync Team Details & Logo cleanly across refresh, reconnect, and season switches
    useEffect(() => {
        if (!team || team.role === 'spectator' || !activeSeasonId) {
            return;
        }
        const initialCode = normalizeTeamCode(team.code || team.teamCode || team.id);
        if (!initialCode) {
            return;
        }

        let cancelled = false;
        const fetchTeamDetails = async () => {
            try {
                const teams = await getTeams(activeSeasonId);
                if (cancelled || !Array.isArray(teams)) return;
                const myData = teams.find(t => {
                    const candidateCode = normalizeTeamCode(t.code || t.teamCode || t.id);
                    return (
                        (candidateCode && candidateCode === initialCode) ||
                        (t.name && team.name && t.name.toLowerCase() === team.name.toLowerCase())
                    );
                });

                if (myData) {
                    const matchedCode = normalizeTeamCode(myData.code || myData.teamCode || myData.id || initialCode);
                    setFetchedTeamDetails(prev => ({
                        ...(prev && prev.seasonId === activeSeasonId ? prev : {}),
                        ...myData,
                        code: matchedCode,
                        logo: getTeamLogo(matchedCode, myData.logo || (prev && prev.seasonId === activeSeasonId ? prev.logo : null)),
                        seasonId: activeSeasonId
                    }));
                }
            } catch (error) {
                if (!cancelled) {
                    console.warn('Unable to refresh header team details:', error?.message || error);
                }
            }
        };
        fetchTeamDetails();
        return () => { cancelled = true; };
    }, [team, activeSeasonId]);

    useEffect(() => {
        if (socket && team) {
            const targetCode = normalizeTeamCode(team.code || team.teamCode || team.id);
            const handleUpdate = (data) => {
                if (data?.seasonId && activeSeasonId && String(data.seasonId) !== String(activeSeasonId)) return;
                if (typeof data?.isTradingOpen === 'boolean' && activeSeasonId) {
                    setTradingStatus({ seasonId: activeSeasonId, isOpen: data.isTradingOpen });
                }
                if (activeSeasonId && data && ('status' in data || 'rtmState' in data || 'setState' in data)) {
                    const liveFlag =
                        data.status === 'ACTIVE' ||
                        data.status === 'PAUSED' ||
                        Boolean(data.rtmState?.active) ||
                        Boolean(data.setState?.active);
                    setAuctionLiveStatus({ seasonId: activeSeasonId, isLive: liveFlag });
                }
                if (Array.isArray(data?.teams) && targetCode) {
                    const myData = data.teams.find(
                        t => normalizeTeamCode(t.code || t.teamCode || t.id) === targetCode
                    );
                    if (myData) {
                        setFetchedTeamDetails(prev => ({
                            ...(prev && prev.seasonId === activeSeasonId ? prev : {}),
                            ...myData,
                            code: targetCode,
                            logo: getTeamLogo(targetCode, myData.logo || (prev && prev.seasonId === activeSeasonId ? prev.logo : null)),
                            seasonId: activeSeasonId
                        }));
                    }
                }
            };

            const handleUserList = (list) => {
                if (Array.isArray(list)) {
                    setActiveUsers(list.filter((code) => code && code !== 'ADMIN' && code !== 'SPECTATOR'));
                }
            };

            const handlePresence = (presence) => {
                if (!presence || typeof presence !== 'object') return;
                const teams = Array.isArray(presence.teams) ? presence.teams : [];
                setActiveUsers(teams);
                setActivePresence({
                    teams,
                    adminsOnline: Number(presence.adminsOnline || 0),
                    spectatorsOnline: Number(presence.spectatorsOnline || 0)
                });
            };

            const handleTeamUpdate = (update) => {
                const updateCode = normalizeTeamCode(update?.teamCode || update?.code || update?.id);
                if (targetCode && updateCode === targetCode) {
                    setFetchedTeamDetails(prev => {
                        const base = prev && prev.seasonId === activeSeasonId ? prev : { code: targetCode, seasonId: activeSeasonId };
                        return {
                            ...base,
                            remainingPurse: update.remainingPurse ?? base.remainingPurse,
                            squadSize: update.squadSize ?? base.squadSize
                        };
                    });
                }
            };

            const handleSeasonEvent = (payload) => {
                const incomingSeasonId = payload?.seasonId || payload?.tournamentId;
                if (activeSeasonId && String(incomingSeasonId) === String(activeSeasonId)) {
                    checkCurrentSeasonStatus();
                }
            };

            const handleTradingStatus = (payload) => {
                const incomingSeasonId = payload?.seasonId || payload?.tournamentId;
                if (incomingSeasonId && activeSeasonId && String(incomingSeasonId) !== String(activeSeasonId)) return;
                if (typeof payload?.isTradingOpen === 'boolean' && activeSeasonId) {
                    setTradingStatus({ seasonId: activeSeasonId, isOpen: payload.isTradingOpen });
                }
            };

            const handleAuctionLivePing = (payload) => {
                if (payload?.seasonId && activeSeasonId && String(payload.seasonId) !== String(activeSeasonId)) return;
                if (activeSeasonId) {
                    setAuctionLiveStatus({ seasonId: activeSeasonId, isLive: true });
                }
            };

            const handleSeasonReset = (payload) => {
                const incomingSeasonId = payload?.seasonId || payload?.tournamentId;
                if (incomingSeasonId && activeSeasonId && String(incomingSeasonId) !== String(activeSeasonId)) return;
                if (activeSeasonId) {
                    setTradingStatus({ seasonId: activeSeasonId, isOpen: false });
                    setAuctionLiveStatus({ seasonId: activeSeasonId, isLive: false });
                }
                setShowEndedModal(false);
                checkCurrentSeasonStatus();
            };

            socket.on('auction:state', handleUpdate);
            socket.on('auction:sync', handleUpdate);
            socket.on('auctionStart', handleAuctionLivePing);
            socket.on('rtm:opportunity', handleAuctionLivePing);
            socket.on('team:update', handleTeamUpdate);
            socket.on('users:active_list', handleUserList);
            socket.on('users:active_presence', handlePresence);
            socket.on('season:phase_changed', handleSeasonEvent);
            socket.on('season:ended', handleSeasonEvent);
            socket.on('season:reset', handleSeasonReset);
            socket.on('trading:status', handleTradingStatus);

            return () => {
                socket.off('auction:state', handleUpdate);
                socket.off('auction:sync', handleUpdate);
                socket.off('auctionStart', handleAuctionLivePing);
                socket.off('rtm:opportunity', handleAuctionLivePing);
                socket.off('team:update', handleTeamUpdate);
                socket.off('users:active_list', handleUserList);
                socket.off('users:active_presence', handlePresence);
                socket.off('season:phase_changed', handleSeasonEvent);
                socket.off('season:ended', handleSeasonEvent);
                socket.off('season:reset', handleSeasonReset);
                socket.off('trading:status', handleTradingStatus);
            };
        }
    }, [socket, team, activeSeasonId, checkCurrentSeasonStatus]);

    const isSpectatorRole = team?.role === 'spectator';
    const isAdminRole = team?.role === 'admin';

    // Navigation Items tailored per authenticated role (distinct icons for instant recognition)
    const navItems = [
        { name: 'Dashboard', path: '/dashboard', icon: LayoutDashboard },
        { name: 'Auction', path: '/auction', icon: Gavel },
        { name: 'Players', path: '/players', icon: Users },
        { name: 'Teams', path: '/teams', icon: ShieldHalf },
        { name: 'Trade', path: '/trade', icon: ArrowLeftRight, hidden: isSpectatorRole },
        { name: 'Match Centre', path: '/match-centre', icon: Activity },
        { name: 'Rules', path: '/rules', icon: BookOpen },
        { name: 'Playing XI', path: '/select-playing-xi', icon: Check },
        ...(activeSeasonId ? [{ name: 'Retention', path: '/retention', icon: ShieldCheck, hidden: isSpectatorRole || isAdminRole }] : []),
        { name: 'Points Table', path: '/points-table', icon: ListOrdered },
        { name: 'Player Points', path: '/player-points', icon: Zap },
        { name: 'Profile', path: '/profile', icon: UserCircle },
        ...(isAdminRole ? [{ name: 'Admin Console', path: '/admin', icon: SlidersHorizontal }] : []),
        { name: 'Main Menu', path: '/main-menu', icon: ArrowLeft },
    ];

    // Logic for NEW badges - target expiration: 24hrs from 2026-03-14T21:06:03+05:30
    const checkIsNew = (itemName) => {
        if (!['Rules', 'Players', 'Match Centre'].includes(itemName)) return false;

        const expirationDate = new Date('2026-03-15T21:06:03+05:30');
        const now = new Date();
        return now < expirationDate;
    };

    // Always allow users to revisit the permanent Season Selection page
    navItems.push({ name: 'Seasons', path: '/tournaments', icon: Trophy });

    const isReadOnlySeason = Boolean(seasonEntryStatus?.isReadOnly || team?.readOnly);

    return (
        <div className="min-h-screen bg-gray-50 flex flex-col md:flex-row font-sans text-gray-900">
            {/* Desktop Collapsible Sidebar */}
            <aside
                className={cn(
                    "hidden md:flex flex-col bg-white shadow-xl h-screen fixed left-0 top-0 z-30 border-r border-gray-100 transition-all duration-200",
                    isSidebarCollapsed ? "w-[76px]" : "w-64"
                )}
            >
                <div className={cn("p-4 border-b border-gray-100 flex items-center", isSidebarCollapsed ? "justify-center" : "justify-between px-5")}>
                    {!isSidebarCollapsed && (
                        <h1 className="text-xl font-black text-auction-primary tracking-tighter whitespace-nowrap">
                            Auction <span className="text-auction-secondary">Arena</span>
                        </h1>
                    )}
                    <button
                        type="button"
                        onClick={toggleSidebarCollapse}
                        title={isSidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                        aria-label={isSidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                        className="p-2 rounded-xl text-gray-400 hover:text-auction-primary hover:bg-gray-50 transition-colors shrink-0"
                    >
                        {isSidebarCollapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
                    </button>
                </div>
                <nav className="flex-1 overflow-y-auto py-4">
                    <ul className={cn("space-y-1.5", isSidebarCollapsed ? "px-2" : "px-3")}>
                        {navItems.filter(item => !item.hidden).map((item) => (
                            <li key={item.path}>
                                <NavLink
                                    to={item.path}
                                    title={isSidebarCollapsed ? item.name : undefined}
                                    className={({ isActive }) =>
                                        cn(
                                            "flex items-center rounded-2xl transition-all duration-200 font-bold text-sm",
                                            isSidebarCollapsed ? "justify-center p-3" : "gap-3 px-4 py-3",
                                            isActive
                                                ? "bg-auction-primary text-white shadow-lg shadow-blue-500/30"
                                                : "text-gray-500 hover:bg-gray-50 hover:text-auction-primary"
                                        )
                                    }
                                >
                                    <item.icon size={20} strokeWidth={2.3} className="shrink-0" />
                                    {!isSidebarCollapsed && <span className="truncate">{item.name}</span>}
                                    {!isSidebarCollapsed && checkIsNew(item.name) && (
                                        <span className="ml-auto bg-red-500 text-white text-[9px] font-black px-1.5 py-0.5 rounded shadow-sm animate-pulse uppercase tracking-wider">New</span>
                                    )}
                                </NavLink>
                            </li>
                        ))}
                    </ul>
                </nav>
                <div className="p-3 border-t border-gray-100 bg-gray-50/50">
                    <button
                        type="button"
                        onClick={logout}
                        title={isSidebarCollapsed ? 'Logout' : undefined}
                        className={cn(
                            "w-full py-2.5 rounded-xl border border-red-100 text-sm font-bold text-red-600 hover:bg-red-50 transition-colors flex items-center justify-center gap-2",
                            isSidebarCollapsed ? "px-2" : "px-4"
                        )}>
                        <LogOut size={16} className="shrink-0" />
                        {!isSidebarCollapsed && <span>Logout</span>}
                    </button>
                </div>
            </aside>

            {/* Main Content Area */}
            <main
                className={cn(
                    "flex-1 flex flex-col h-screen overflow-hidden transition-all duration-200",
                    isSidebarCollapsed ? "md:ml-[76px]" : "md:ml-64"
                )}
            >
                {/* Top Header */}
                <header className="bg-white/80 backdrop-blur-md border-b border-gray-200 px-3 sm:px-6 py-3 sm:py-4 flex items-center justify-between sticky top-0 z-20 pt-safe">
                    <div className="md:hidden">
                        <h1 className="text-xl font-black text-auction-primary">Auction <span className="text-auction-secondary">Arena</span></h1>
                    </div>
                    <div className="hidden md:block flex-1 ml-8">
                        {isHistoricalSeason ? (
                            <div className="inline-flex items-center gap-1.5 bg-slate-100 border border-slate-200 px-3 py-1 rounded-full">
                                <Lock size={12} className="text-slate-500" />
                                <span className="text-[11px] font-bold text-slate-600">Historical Season</span>
                            </div>
                        ) : (
                        <div className="group relative flex items-center gap-2 cursor-help w-fit">
                            <span className="flex h-2 w-2 rounded-full bg-green-500 animate-pulse"></span>
                            <div className="bg-green-50 border border-green-100 px-3 py-1 rounded-full flex items-center gap-2">
                                <span className="text-[10px] font-black uppercase tracking-tighter text-green-600">Teams Online</span>
                                <span className="text-sm font-black text-gray-900 tabular-nums">{activeUsers.length}</span>
                                {activePresence.adminsOnline > 0 && (
                                    <span className="text-[10px] font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 rounded-full">
                                        +{activePresence.adminsOnline} Admin
                                    </span>
                                )}
                            </div>

                            <div className="absolute top-full left-0 mt-2 bg-white border border-gray-100 shadow-xl rounded-xl p-3 min-w-max opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all duration-200 z-50 space-y-2">
                                <div>
                                    <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1.5 pb-1 border-b border-gray-50">Online Teams</p>
                                    <div className="flex items-center gap-1.5 whitespace-nowrap">
                                        {activeUsers.length > 0 ? activeUsers.map(code => (
                                            <span key={code} className="px-2 py-0.5 bg-gray-50 text-gray-700 rounded text-[10px] font-bold border border-gray-100 uppercase">
                                                {code}
                                            </span>
                                        )) : (
                                            <span className="text-[10px] text-gray-400">No teams active</span>
                                        )}
                                    </div>
                                </div>
                                {(activePresence.adminsOnline > 0 || activePresence.spectatorsOnline > 0) && (
                                    <p className="text-[10px] font-semibold text-gray-500 pt-1 border-t border-gray-50">
                                        {activePresence.adminsOnline > 0 ? `${activePresence.adminsOnline} Admin online` : ''}
                                        {activePresence.adminsOnline > 0 && activePresence.spectatorsOnline > 0 ? ' · ' : ''}
                                        {activePresence.spectatorsOnline > 0 ? `${activePresence.spectatorsOnline} Spectator${activePresence.spectatorsOnline === 1 ? '' : 's'}` : ''}
                                    </p>
                                )}
                            </div>
                        </div>
                        )}
                    </div>

                    {/* User Menu / Right Side */}
                    <div className="flex items-center gap-4">
                        {team ? (
                            <Link
                                to="/profile"
                                state={{ from: `${location.pathname}${location.search || ''}` }}
                                aria-label={`Open profile settings${teamDetails?.username || team.username ? ` for ${teamDetails?.username || team.username}` : ''}`}
                                aria-current={location.pathname === '/profile' ? 'page' : undefined}
                                title="Profile & Account Settings"
                                className={cn(
                                    'flex items-center gap-3 pl-4 sm:pl-6 pr-1.5 sm:pr-2 py-1 min-h-[44px] border-l border-gray-200 rounded-r-xl transition-colors',
                                    'hover:bg-gray-50 active:bg-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 focus-visible:ring-offset-1',
                                    location.pathname === '/profile' && 'bg-emerald-50/70'
                                )}
                            >
                                <div className="text-right hidden sm:block">
                                    <p className="text-sm font-bold text-gray-900 leading-none">
                                        {teamDetails?.name || team.name || (isSpectatorRole ? 'Spectator Mode' : 'Team Account')}
                                    </p>
                                    <p className="text-[10px] uppercase font-bold text-gray-400 mt-1 tracking-wider">
                                        {teamDetails?.username || team.username || activeTeamCode || (isSpectatorRole ? 'Spectator' : 'Account')}
                                    </p>
                                </div>
                                <div className="w-10 h-10 rounded-full bg-auction-primary/10 border border-auction-primary/20 flex items-center justify-center overflow-hidden p-1 shrink-0">
                                    {hasCanonicalIplTeam ? (
                                        <TeamLogo
                                            team={teamDetails || team}
                                            code={activeTeamCode}
                                            src={resolvedHeaderLogo}
                                            className="w-full h-full object-contain rounded-full"
                                            fallbackClassName="w-full h-full bg-auction-primary text-white font-bold text-sm leading-none rounded-full"
                                        />
                                    ) : (
                                        <UserCircle
                                            size={24}
                                            className="text-gray-500"
                                            aria-hidden="true"
                                        />
                                    )}
                                </div>
                            </Link>
                        ) : (
                            <div className="flex items-center gap-2 text-gray-400">
                                <span className="text-sm font-bold">Guest Mode</span>
                            </div>
                        )}
                    </div>
                </header>

                <div
                    className={cn(
                        'flex-1 overflow-y-auto overflow-x-hidden',
                        location.pathname === '/auction'
                            ? 'p-2.5 sm:p-3 lg:p-4 pb-[calc(5.25rem+env(safe-area-inset-bottom))] md:pb-3 lg:pb-4'
                            : 'p-3 sm:p-4 md:p-5 lg:p-6 pb-[calc(5.25rem+env(safe-area-inset-bottom))] md:pb-6'
                    )}
                >
                    {isReadOnlySeason && (
                        <div className="mb-4 px-4 py-3 rounded-2xl bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-3 text-amber-900 text-xs">
                            <div className="flex items-center gap-2 font-bold">
                                <Lock size={15} className="text-amber-600 shrink-0" />
                                <span>
                                    Read-Only Historical Season — {seasonEntryStatus?.parentTournament?.name || seasonEntryStatus?.tournament?.parentTournamentName || seasonEntryStatus?.tournament?.name || 'Tournament'} ({seasonEntryStatus?.tournament?.seasonName || `Season ${seasonEntryStatus?.tournament?.seasonNumber || seasonEntryStatus?.tournament?.season || 1}`}) has officially ended. Historical squads, points, auction results, and leaderboards remain preserved.
                                </span>
                            </div>
                            <Link
                                to={seasonEntryStatus?.parentTournament?._id ? `/tournaments/${seasonEntryStatus.parentTournament._id}/seasons` : '/tournaments'}
                                className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold transition-colors"
                            >
                                Switch Season
                            </Link>
                        </div>
                    )}
                    <ErrorBoundary resetKey={location.pathname}>
                        <Suspense fallback={<RouteFallback label="Loading page..." />}>
                            <Outlet />
                        </Suspense>
                    </ErrorBoundary>
                </div>
            </main>

            {showEndedModal && seasonEntryStatus?.tournament && (
                <SeasonEndedModal
                    tournament={seasonEntryStatus.tournament}
                    parentTournament={seasonEntryStatus.parentTournament}
                    nextSeason={seasonEntryStatus.nextSeason}
                    onEnterNewSeason={(res) => {
                        setShowEndedModal(false);
                        const nextSeason = res?.nextSeason;
                        if (!nextSeason) return;
                        if (res.nextSeasonJoined) {
                            navigate(`/seasons/${nextSeason._id}/teams`);
                        } else if (nextSeason.tournamentId || seasonEntryStatus?.parentTournament?._id) {
                            const parentId = nextSeason.tournamentId || seasonEntryStatus.parentTournament._id;
                            navigate(`/tournaments/${parentId}/seasons?select=${nextSeason._id}`);
                        } else {
                            navigate(`/tournaments?select=${nextSeason._id}`);
                        }
                    }}
                    onViewPreviousSeason={(promptRes, histRes) => {
                        setShowEndedModal(false);
                        if (histRes?.token && histRes?.team) {
                            localStorage.setItem('token', histRes.token);
                            localStorage.setItem('user', JSON.stringify(histRes.team));
                            refreshUser?.();
                        }
                        checkCurrentSeasonStatus();
                    }}
                />
            )}

            {/* Phase-Aware Mobile Bottom Navigation */}
            {(() => {
                const { primaryItems, moreItems } = resolveParticipantMobileNav({
                    navItems,
                    seasonPhase:
                        seasonEntryStatus?.season?.seasonPhase ||
                        seasonEntryStatus?.tournament?.seasonPhase ||
                        null,
                    seasonStatus:
                        seasonEntryStatus?.season?.status ||
                        seasonEntryStatus?.tournament?.status ||
                        null,
                    isTradingOpen,
                    isAuctionLive,
                    isReadOnly: isReadOnlySeason
                });
                const isMoreActive = isMobileMenuOpen || isRouteInList(location.pathname, moreItems);

                return (
                    <>
                        <nav
                            aria-label="Mobile Navigation"
                            className="md:hidden fixed bottom-0 left-0 right-0 bg-white/95 backdrop-blur-md shadow-[0_-4px_12px_-2px_rgba(0,0,0,0.08)] z-30 border-t border-gray-100 flex items-stretch"
                            style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
                        >
                            {primaryItems.map((item) => (
                                <NavLink
                                    key={item.path}
                                    to={item.path}
                                    onClick={() => setIsMobileMenuOpen(false)}
                                    className={({ isActive }) =>
                                        cn(
                                            "flex-1 min-w-0 min-h-[56px] flex flex-col items-center justify-center gap-0.5 px-1 py-2 transition-colors relative",
                                            isActive ? "text-auction-primary" : "text-gray-400"
                                        )
                                    }
                                >
                                    {({ isActive }) => (
                                        <>
                                            {isActive && (
                                                <span className="absolute top-0 left-1/2 -translate-x-1/2 w-8 h-0.5 rounded-full bg-auction-primary" />
                                            )}
                                            <item.icon size={20} strokeWidth={isActive ? 2.4 : 1.8} className="shrink-0" />
                                            <span className="text-[10px] font-semibold tracking-tight leading-tight truncate max-w-full">
                                                {item.shortLabel || item.name}
                                            </span>
                                            {checkIsNew(item.name) && (
                                                <span className="absolute top-1 right-1/4 bg-red-500 text-white text-[7px] font-black px-1 py-0.5 rounded-full shadow-sm animate-pulse uppercase">New</span>
                                            )}
                                        </>
                                    )}
                                </NavLink>
                            ))}

                            {/* More Button */}
                            <button
                                type="button"
                                onClick={() => setIsMobileMenuOpen(prev => !prev)}
                                aria-expanded={isMobileMenuOpen}
                                aria-label="More navigation options"
                                className={cn(
                                    "flex-1 min-w-0 min-h-[56px] flex flex-col items-center justify-center gap-0.5 px-1 py-2 transition-colors relative",
                                    isMoreActive ? "text-auction-primary" : "text-gray-400"
                                )}
                            >
                                {isMoreActive && (
                                    <span className="absolute top-0 left-1/2 -translate-x-1/2 w-8 h-0.5 rounded-full bg-auction-primary" />
                                )}
                                <Menu size={20} strokeWidth={isMoreActive ? 2.4 : 1.8} className="shrink-0" />
                                <span className="text-[10px] font-semibold tracking-tight leading-tight truncate max-w-full">More</span>
                            </button>
                        </nav>

                        {/* More Drawer Backdrop */}
                        {isMobileMenuOpen && (
                            <div
                                className="md:hidden fixed inset-0 bg-black/30 z-40"
                                onClick={() => setIsMobileMenuOpen(false)}
                            />
                        )}

                        {/* More Drawer */}
                        <div className={cn(
                            "md:hidden fixed left-0 right-0 bottom-[calc(57px+env(safe-area-inset-bottom))] max-h-[75dvh] overflow-y-auto bg-white z-50 rounded-t-3xl shadow-2xl border-t border-gray-100 transition-all duration-300",
                            isMobileMenuOpen ? "translate-y-0 opacity-100" : "translate-y-full opacity-0 pointer-events-none"
                        )}>
                            <div className="flex justify-center pt-3 pb-1 sticky top-0 bg-white z-10">
                                <div className="w-10 h-1 rounded-full bg-gray-200" />
                            </div>
                            <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest px-5 pb-2">More Navigation</p>
                            <div className="px-4 pb-4 grid grid-cols-2 gap-2">
                                {moreItems.map((item) => (
                                    <NavLink
                                        key={item.path}
                                        to={item.path}
                                        onClick={() => setIsMobileMenuOpen(false)}
                                        className={({ isActive }) =>
                                            cn(
                                                "flex items-center gap-2.5 px-3.5 py-3 rounded-2xl font-bold text-xs sm:text-sm transition-all min-w-0",
                                                isActive
                                                    ? "bg-auction-primary text-white shadow-md"
                                                    : "bg-gray-50 text-gray-600 hover:bg-gray-100"
                                            )
                                        }
                                    >
                                        <item.icon size={18} strokeWidth={2} className="shrink-0" />
                                        <span className="truncate">{item.name}</span>
                                    </NavLink>
                                ))}
                            </div>
                            <div className="px-4 pb-5 border-t border-gray-50 pt-3">
                                <button
                                    type="button"
                                    onClick={() => { logout(); setIsMobileMenuOpen(false); }}
                                    className="w-full py-3 px-4 rounded-xl border border-red-100 text-sm font-bold text-red-600 hover:bg-red-50 transition-colors flex items-center justify-center gap-2"
                                >
                                    <LogOut size={16} /> Logout
                                </button>
                            </div>
                        </div>
                    </>
                );
            })()}
        </div >
    );
};

export default MainLayout;
