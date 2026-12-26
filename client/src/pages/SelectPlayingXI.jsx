import React, { useState, useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { API_BASE_URL as API_URL } from '../config';
import { Shield, Check, AlertCircle, X, User, Plane, AlertTriangle, Lock, Edit2, ChevronDown, Users, Star, Info, Activity, Trophy } from 'lucide-react';
import { cn } from '../lib/utils';
import axios from 'axios';
import PlayerAvatar from '../components/PlayerAvatar';

const POINT_FILTERS = [
    { key: 'total', label: 'Total Points', color: 'text-indigo-600', bg: 'bg-indigo-50', border: 'border-indigo-200' },
    { key: 'batting', label: 'Batting Points', color: 'text-green-600', bg: 'bg-green-50', border: 'border-green-200' },
    { key: 'bowling', label: 'Bowling Points', color: 'text-orange-600', bg: 'bg-orange-50', border: 'border-orange-200' },
    { key: 'fielding', label: 'Fielding Points', color: 'text-purple-600', bg: 'bg-purple-50', border: 'border-purple-200' },
];

const getPlayerPoints = (player, filterKey, scoring) => {
    if (!player) return 0;

    // Check if we have a server-side week-specific breakdown for this player
    if (scoring && scoring.playerWeekPoints && scoring.playerWeekPoints[player._id]) {
        const weekPts = scoring.playerWeekPoints[player._id];
        switch (filterKey) {
            case 'batting': return weekPts.batting ?? 0;
            case 'bowling': return weekPts.bowling ?? 0;
            case 'fielding': return weekPts.fielding ?? 0;
            default: return weekPts.total ?? 0;
        }
    }

    // Fallback to legacy/overall player.points if no week-specific data (unlikely in Auction)
    const pts = player.points || {};
    switch (filterKey) {
        case 'batting': return pts.batting ?? 0;
        case 'bowling': return pts.bowling ?? 0;
        case 'fielding': return pts.fielding ?? 0;
        default: return (typeof pts === 'number') ? pts : (pts.total ?? 0);
    }
};

const getBattingGroupLabel = (groups) => {
    if (!Array.isArray(groups)) return "Any";
    // Exact match for Tail-only
    if (groups.length === 1 && groups[0] === 4) return "Tail";
    // Exact match for Opener-only
    if (groups.length === 1 && groups[0] === 1) return "Opener";
    // Complex combinations
    if (groups.includes(1) && groups.includes(2)) return "Any";
    if (groups.includes(2) && groups.includes(4)) return "Middle/Lower Order";
    if (groups.includes(3) && groups.includes(4)) return "Lower Order/Tail";
    return "Any";
};

const getRequiredGroupForPos = (pos) => {
    if (pos <= 2) return [1];
    if (pos <= 8) return [2, 3, 4];
    if (pos <= 11) return [4];
    return [];
};

const decodeJwtPayload = (token) => {
    try {
        const base64Url = token.split('.')[1];
        if (!base64Url) return null;

        let base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');

        // Add required padding
        while (base64.length % 4) {
            base64 += '=';
        }

        return JSON.parse(atob(base64));
    } catch (err) {
        console.error('Invalid token', err);
        return null;
    }
};

const SelectPlayingXI = () => {
    const { user, token } = useAuth(); // User object might contain username, not tournament-team info directly
    const [myTeamCode, setMyTeamCode] = useState(null);
    const [selectedTeam, setSelectedTeam] = useState(null); // The team code we are viewing
    const [allTeams, setAllTeams] = useState([]); // For Dropdown
    const [pointsFilter, setPointsFilter] = useState('total'); // 'total' | 'batting' | 'bowling' | 'fielding'
    const [showPointsDropdown, setShowPointsDropdown] = useState(false);
    const activeFilter = POINT_FILTERS.find(f => f.key === pointsFilter);

    const [activeLiveTeams, setActiveLiveTeams] = useState([]);

    // Data State
    const [squad, setSquad] = useState([]);
    const [playing11, setPlaying11] = useState([]); // Read-only Array
    const [captain, setCaptain] = useState(null); // ID of captain
    const [viceCaptain, setViceCaptain] = useState(null); // ID of vice-captain
    const [scoring, setScoring] = useState(null); // NEW: Official server-side totals
    const [replacementNotices, setReplacementNotices] = useState({
        lineupReviewRequired: false,
        lineupReviewReason: null,
        captainReassignmentRequired: false,
        viceCaptainReassignmentRequired: false
    });
    const [expandedPlayerId, setExpandedPlayerId] = useState(null); // Which player's breakdown is open

    // Edit Mode State
    const [isEditMode, setIsEditMode] = useState(false);
    const [showCaptainModal, setShowCaptainModal] = useState(false);
    const [tempCaptain, setTempCaptain] = useState(null);
    const [tempViceCaptain, setTempViceCaptain] = useState(null);
    const [slots, setSlots] = useState(
        Array.from({ length: 11 }, (_, i) => i + 1).reduce((acc, pos) => ({ ...acc, [pos]: null }), {})
    );

    // Feature Lock & Drag-and-Drop State
    const [isLocked, setIsLocked] = useState(false);
    const [isCaptaincyLocked, setIsCaptaincyLocked] = useState(false);
    const [seasonMeta, setSeasonMeta] = useState({
        seasonId: user?.seasonId || user?.tournamentId || null,
        seasonName: null,
        tournamentName: null,
        status: 'ACTIVE',
        seasonPhase: 'NOT_STARTED',
        isReadOnly: false
    });
    const activeSeasonId = user?.seasonId || user?.tournamentId || seasonMeta.seasonId;
    const isReadOnlySeason = Boolean(
        seasonMeta.isReadOnly ||
        seasonMeta.status === 'CLOSED' ||
        seasonMeta.status === 'ARCHIVED' ||
        seasonMeta.seasonPhase === 'SEASON_ENDED'
    );
    const [draggedPlayer, setDraggedPlayer] = useState(null);
    const [dragSourcePos, setDragSourcePos] = useState(null);

    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);
    const [msg, setMsg] = useState('');

    // Preserve user scroll position while player details sheet/drawer is open
    useEffect(() => {
        if (!expandedPlayerId) return;
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            document.body.style.overflow = prevOverflow;
        };
    }, [expandedPlayerId]);

    // 1. Initial Load & Reset on Season Change
    useEffect(() => {
        const init = async () => {
            const localToken = localStorage.getItem('token');
            if (!localToken) {
                setError('Please sign in to access Playing XI.');
                setLoading(false);
                return;
            }

            setLoading(true);
            setIsEditMode(false);
            setShowCaptainModal(false);
            setExpandedPlayerId(null);
            setError('');
            setMsg('');
            setSlots(Array.from({ length: 11 }, (_, i) => i + 1).reduce((acc, pos) => ({ ...acc, [pos]: null }), {}));
            setSquad([]);
            setPlaying11([]);

            try {
                const payload = decodeJwtPayload(localToken);
                if (!payload) {
                    window.location.href = '/email-login';
                    return;
                }
                const seasonId = user?.seasonId || user?.tournamentId || payload.seasonId || payload.tournamentId;
                if (!seasonId) {
                    setError('No active season session.');
                    setLoading(false);
                    return;
                }
                setSeasonMeta((prev) => ({ ...prev, seasonId }));
                const fbToken = localStorage.getItem('token');

                // Get All Teams
                const res = await fetch(`${API_URL}/api/v2/auth/seasons/${seasonId}/teams`, {
                    headers: { 'Authorization': `Bearer ${fbToken || localToken}` }
                });
                const data = await res.json().catch(() => null);

                if (res.ok && data) {
                    setAllTeams(data.teams || []);
                    // Determine My Team
                    if (data.myTeamCode) {
                        const myTeam = data.myTeamCode.toLowerCase();
                        setMyTeamCode(myTeam);
                        setSelectedTeam(myTeam); // Default to viewing my team
                    } else if (data.teams?.length > 0) {
                        setSelectedTeam(data.teams[0].id.toLowerCase()); // Default to first if I have no team
                    } else {
                        setLoading(false);
                    }
                } else {
                    setError(data?.message || 'Failed to load season teams.');
                    setLoading(false);
                }
            } catch (e) {
                console.error('Init Error', e);
                setError('Failed to load tournament data. Please retry.');
                setLoading(false);
            }
        };
        init();
    }, [user?.seasonId, user?.tournamentId, token]);

    // 1.5 Fetch Live Status (without relying on missing summaries/nextMatch)
    const fetchLiveStatus = async () => {
        try {
            await axios.get(`${API_URL}/api/fantasy/live-status`);
            setActiveLiveTeams([]);
        } catch (e) {
            console.error("Failed to fetch live status", e);
        }
    };

    useEffect(() => {
        fetchLiveStatus();
    }, []);

    // 2. Fetch Squad Data when Selected Team Changes
    useEffect(() => {
        let cancelled = false;
        let isReadOnlySeason = false;

        const fetchSquad = async (isAutoRefresh = false) => {
            if (!selectedTeam || cancelled) return;
            setLoading(true);
            setError('');
            const localToken = localStorage.getItem('token');
            if (!localToken) {
                setError('Please sign in again.');
                setLoading(false);
                return;
            }

            try {
                const payload = decodeJwtPayload(localToken);
                if (!payload) {
                    window.location.href = '/email-login';
                    return;
                }
                const seasonId = payload.seasonId || payload.tournamentId;
                if (!seasonId) {
                    setError('No active season session.');
                    setLoading(false);
                    return;
                }
                const fbToken = localStorage.getItem('token');

                // Use the Public Endpoint for consistency
                const res = await fetch(`${API_URL}/api/v2/auth/seasons/${seasonId}/teams/${selectedTeam}/squad`, {
                    headers: { 'Authorization': `Bearer ${fbToken || localToken}` }
                });

                const data = await res.json();
                if (cancelled) return;
                if (res.ok) {
                    setSquad(data.players || []);
                    setPlaying11(data.playing11 || []);
                    setCaptain(data.captain || null);
                    setViceCaptain(data.viceCaptain || null);
                    const locked = Boolean(data.isPlayingXILocked);
                    const readOnly = Boolean(
                        data.isReadOnly ||
                        data.status === 'CLOSED' ||
                        data.status === 'ARCHIVED' ||
                        data.seasonPhase === 'SEASON_ENDED'
                    );
                    isReadOnlySeason = readOnly;
                    setIsLocked(locked);
                    setIsCaptaincyLocked(data.isCaptaincyLocked || false);
                    setSeasonMeta({
                        seasonId: data.seasonId || seasonId,
                        seasonName: data.seasonName || null,
                        tournamentName: data.tournamentName || null,
                        status: data.status || 'ACTIVE',
                        seasonPhase: data.seasonPhase || 'NOT_STARTED',
                        isReadOnly: readOnly
                    });
                    setScoring(data.scoring || null); // NEW: Official totals
                    setReplacementNotices({
                        lineupReviewRequired: Boolean(data.lineupReviewRequired),
                        lineupReviewReason: data.lineupReviewReason || null,
                        captainReassignmentRequired: Boolean(data.captainReassignmentRequired),
                        viceCaptainReassignmentRequired: Boolean(data.viceCaptainReassignmentRequired)
                    });

                    if (readOnly || locked) {
                        setIsEditMode(false);
                        setShowCaptainModal(false);
                    }

                    // If switching to My Team and I have saved data, View Mode.
                    // If no saved data, maybe Auto-Edit? No, stick to View -> Edit.

                    // Sync Slots for Edit Mode if it's my team (only on initial load or manual switch, NOT auto-refresh)
                    if (!isAutoRefresh) {
                        if (selectedTeam === myTeamCode && data.playing11 && data.playing11.length > 0) {
                            const newSlots = Array.from({ length: 11 }, (_, i) => i + 1).reduce((acc, pos) => ({ ...acc, [pos]: null }), {});
                            data.playing11.forEach((p, idx) => {
                                if (idx < 11) newSlots[idx + 1] = p;
                            });
                            setSlots(newSlots);
                        } else if (selectedTeam === myTeamCode) {
                            // Reset if empty
                            setSlots(Array.from({ length: 11 }, (_, i) => i + 1).reduce((acc, pos) => ({ ...acc, [pos]: null }), {}));
                        }

                        setIsEditMode(false); // Always reset to View Mode on manual switch
                    }
                } else {
                    setError('Failed to load team data.');
                }
            } catch (e) {
                console.error(e);
                setError('Error loading squad.');
            } finally {
                setLoading(false);
            }
        };

        fetchSquad(false); // Initial load or manual switch

        // Auto-refresh squad scoring every 60s when visible and not a closed historical season
        const interval = setInterval(() => {
            if (!cancelled && !isReadOnlySeason && document.visibilityState === 'visible') {
                fetchSquad(true);
            }
        }, 60000);
        return () => {
            cancelled = true;
            clearInterval(interval);
        };
    }, [selectedTeam, myTeamCode, activeSeasonId]);


    // --- EDIT MODE LOGIC ---
    const getSquadStats = () => {
        const assigned = Object.values(slots).filter(p => p !== null);
        const overseas = assigned.filter(p => p.isOverseas).length;
        const wks = assigned.filter(p => p.role === 'Wicket Keeper').length;
        const bowlers = assigned.filter(p => p.role === 'Bowler' || p.role === 'All-Rounder').length;

        return {
            count: assigned.length,
            overseas,
            wks,
            bowlers,
            isValid: assigned.length === 11 && overseas <= 4 && wks >= 1 && bowlers >= 5
        };
    };
    const stats = isEditMode ? getSquadStats() : null; // Only calculate if in edit mode

    const handleAssign = (player) => {
        const emptyPos = Object.keys(slots).find(pos => slots[pos] === null);
        if (!emptyPos) { setError("All slots full!"); setTimeout(() => setError(''), 2000); return; }
        assignToSlot(player, parseInt(emptyPos));
    };

    const assignToSlot = (player, pos) => {
        const reqGroups = getRequiredGroupForPos(pos);
        if (player.battingPositionGroup && reqGroups.length > 0 && !reqGroups.includes(player.battingPositionGroup)) {
            setError(`Invalid Position: Requires ${getBattingGroupLabel(reqGroups)}`);
            setTimeout(() => setError(''), 2000);
            return;
        }
        setSlots(prev => ({ ...prev, [pos]: player }));
        setError('');
    };

    const handleRemove = (pos) => setSlots(prev => ({ ...prev, [pos]: null }));

    // --- DRAG AND DROP HANDLERS ---
    const handleDragStart = (e, player, sourcePos = null) => {
        setDraggedPlayer(player);
        setDragSourcePos(sourcePos);
        // Required for Firefox
        if (e.dataTransfer) {
            e.dataTransfer.setData('text/plain', player._id);
            e.dataTransfer.effectAllowed = 'move';
        }
    };

    const handleDragOver = (e) => {
        e.preventDefault(); // allow drop
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    };

    const handleDrop = (e, targetPos) => {
        e.preventDefault();
        if (!draggedPlayer) return;

        // Perform validation against the new slot
        const reqGroups = getRequiredGroupForPos(targetPos);
        if (draggedPlayer.battingPositionGroup && reqGroups.length > 0 && !reqGroups.includes(draggedPlayer.battingPositionGroup)) {
            setError(`Invalid Position: Requires ${getBattingGroupLabel(reqGroups)}`);
            setTimeout(() => setError(''), 2000);
            setDraggedPlayer(null);
            setDragSourcePos(null);
            return;
        }

        const existingPlayerAtTarget = slots[targetPos];

        // 🚫 NEW: Prevent dropping overwrites onto locked executives
        if (isCaptaincyLocked && existingPlayerAtTarget && (existingPlayerAtTarget._id === captain || existingPlayerAtTarget._id === viceCaptain)) {
            setError(`Cannot replace locked Captain/Vice-Captain`);
            setTimeout(() => setError(''), 2000);
            setDraggedPlayer(null);
            setDragSourcePos(null);
            return;
        }

        setSlots(prev => {
            const newSlots = { ...prev };
            const existingPlayerAtTarget = newSlots[targetPos];

            // If dragging from another slot and dropping here
            if (dragSourcePos !== null) {
                // If there was someone already here, swap them if valid
                if (existingPlayerAtTarget) {
                    const sourceReqGroups = getRequiredGroupForPos(dragSourcePos);
                    // Check if existing player is allowed in the original slot
                    if (existingPlayerAtTarget.battingPositionGroup && sourceReqGroups.length > 0 && !sourceReqGroups.includes(existingPlayerAtTarget.battingPositionGroup)) {
                        setError(`Cannot swap: ${existingPlayerAtTarget.name} cannot bat at position ${dragSourcePos}`);
                        setTimeout(() => setError(''), 2000);
                        return prev; // abort
                    }
                    newSlots[dragSourcePos] = existingPlayerAtTarget;
                } else {
                    newSlots[dragSourcePos] = null; // Blank the old slot
                }
            }

            // Assign dragged player to target slot
            newSlots[targetPos] = draggedPlayer;
            return newSlots;
        });

        setError('');
        setDraggedPlayer(null);
        setDragSourcePos(null);
    };

    const handleProceedToCaptainModal = () => {
        if (!stats.isValid) {
            setError("Cannot save: Squad rules validation failed.");
            setTimeout(() => setError(''), 3000);
            return;
        }

        // 🚫 NEW: If Captaincy is locked, bypass the popup entirely and just save existing C and VC.
        if (isCaptaincyLocked) {
            setTempCaptain(captain);
            setTempViceCaptain(viceCaptain);
            // Must delay slightly as state might not reflect immediately for handleSaveFinal
            setTimeout(() => {
                handleSaveFinalOverwrite(captain, viceCaptain);
            }, 0);
            return;
        }

        // pre-fill with existing if re-editing and they are in the current slots
        const assignedIds = Object.values(slots).map(p => p?._id);
        setTempCaptain(assignedIds.includes(captain) ? captain : null);
        setTempViceCaptain(assignedIds.includes(viceCaptain) ? viceCaptain : null);
        setShowCaptainModal(true);
    };

    const handleSaveFinalOverwrite = async (forcedC, forcedVC) => {
        setSaving(true);
        const fbToken = localStorage.getItem('token');
        const localToken = localStorage.getItem('token');
        try {
            const payload = decodeJwtPayload(localToken);
            if (!payload) {
                window.location.href = '/email-login';
                return;
            }
            const seasonId = payload.seasonId || payload.tournamentId;
            if (!seasonId) throw new Error("Missing Season ID");
            const payloadData = {
                players: Object.keys(slots).map(pos => ({ playerId: slots[pos]._id, battingPosition: parseInt(pos) })),
                captainId: forcedC,
                viceCaptainId: forcedVC
            };

            const res = await fetch(`${API_URL}/api/v2/auth/seasons/${seasonId}/playing11`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${fbToken}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(payloadData)
            });

            if (res.ok) {
                setMsg('Saved Successfully!');
                // Refresh Data to View Mode
                const data = await res.json();
                // Reconstruct full player objects from local slots instead of using API provided string IDs
                const updatedPlayingXI = Object.values(slots).filter(p => p !== null);
                setPlaying11(updatedPlayingXI);
                setCaptain(data.captain);
                setViceCaptain(data.viceCaptain);
                setReplacementNotices((prev) => ({
                    lineupReviewRequired: false,
                    lineupReviewReason: null,
                    captainReassignmentRequired: data.captain ? false : prev.captainReassignmentRequired,
                    viceCaptainReassignmentRequired: data.viceCaptain ? false : prev.viceCaptainReassignmentRequired
                }));
                setIsEditMode(false);
                setShowCaptainModal(false);
                setTimeout(() => setMsg(''), 3000);
            } else {
                const data = await res.json();
                setError(data.message || 'Save failed');
                setTimeout(() => setError(''), 3000);
            }
        } catch {
            setError('Network error');
            setTimeout(() => setError(''), 3000);
        }
        finally { setSaving(false); }
    };

    const handleSaveFinal = async () => {
        if (!tempCaptain || !tempViceCaptain) {
            setError("Must select both Captain and Vice-Captain.");
            setTimeout(() => setError(''), 3000);
            return;
        }
        if (tempCaptain === tempViceCaptain) {
            setError("Captain and Vice-Captain cannot be the same player.");
            setTimeout(() => setError(''), 3000);
            return;
        }
        setSaving(true);
        const fbToken = localStorage.getItem('token');
        const localToken = localStorage.getItem('token');
        try {
            const payload = decodeJwtPayload(localToken);
            if (!payload) {
                window.location.href = '/email-login';
                return;
            }
            const seasonId = payload.seasonId || payload.tournamentId;
            if (!seasonId) throw new Error("Missing Season ID");
            const payloadData = {
                players: Object.keys(slots).map(pos => ({ playerId: slots[pos]._id, battingPosition: parseInt(pos) })),
                captainId: tempCaptain,
                viceCaptainId: tempViceCaptain
            };

            const res = await fetch(`${API_URL}/api/v2/auth/seasons/${seasonId}/playing11`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${fbToken}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(payloadData)
            });

            if (res.ok) {
                setMsg('Saved Successfully!');
                // Refresh Data to View Mode
                const data = await res.json();
                // Reconstruct full player objects from local slots instead of using API provided string IDs
                const updatedPlayingXI = Object.values(slots).filter(p => p !== null);
                setPlaying11(updatedPlayingXI);
                setCaptain(data.captain);
                setViceCaptain(data.viceCaptain);
                setReplacementNotices((prev) => ({
                    lineupReviewRequired: false,
                    lineupReviewReason: null,
                    captainReassignmentRequired: data.captain ? false : prev.captainReassignmentRequired,
                    viceCaptainReassignmentRequired: data.viceCaptain ? false : prev.viceCaptainReassignmentRequired
                }));
                setIsEditMode(false);
                setShowCaptainModal(false);
                setTimeout(() => setMsg(''), 3000);
            } else {
                const data = await res.json();
                setError(data.message || 'Save failed');
                setTimeout(() => setError(''), 3000);
            }
        } catch {
            setError('Network error');
            setTimeout(() => setError(''), 3000);
        }
        finally { setSaving(false); }
    };

    // --- RENDER HELPERS ---
    const isMyTeam = selectedTeam === myTeamCode;

    if (loading && !squad.length && !allTeams.length) return <div className="min-h-screen flex items-center justify-center text-gray-400">Loading...</div>;


    // View Mode Data
    const benchPlayers = squad.filter(p => !playing11.find(xi => xi._id === p._id));

    // Edit Mode Data
    const assignedIds = Object.values(slots).filter(p => p).map(p => p._id);
    const availableForEdit = squad.filter(p => !assignedIds.includes(p._id));

    // Group players for sidebar visibly by category
    const groupedAvailable = {
        'Opener': [],
        'Middle Order': [],
        'Lower Middle': [],
        'Tail': [],
        'Other': []
    };

    availableForEdit.forEach(p => {
        if (p.battingPositionGroup === 1) groupedAvailable['Opener'].push(p);
        else if (p.battingPositionGroup === 2) groupedAvailable['Middle Order'].push(p);
        else if (p.battingPositionGroup === 3) groupedAvailable['Lower Middle'].push(p);
        else if (p.battingPositionGroup === 4) groupedAvailable['Tail'].push(p);
        else groupedAvailable['Other'].push(p);
    });

    // Sort alphabetically within each group
    Object.keys(groupedAvailable).forEach(key => {
        groupedAvailable[key].sort((a, b) => a.name.localeCompare(b.name));
    });

    // Pre-compute drawer data (avoids IIFE inside JSX which Babel cannot parse)
    const allSquadPlayers = [...playing11, ...benchPlayers];
    const drawerPlayer = expandedPlayerId ? allSquadPlayers.find(p => p._id === expandedPlayerId) : null;
    const drawerBd = expandedPlayerId ? scoring?.playerBreakdown?.[expandedPlayerId] : null;

    return (
        <>
            <div className="max-w-7xl mx-auto p-4 md:p-8">
                {/* Header & Controls */}
                <header className="mb-6 flex flex-col gap-3">
                    <div>
                        <div className="flex flex-wrap items-center gap-2">
                            <h1 className="text-2xl md:text-3xl font-black text-gray-900 flex items-center gap-3">
                                <User className="text-blue-600" size={28} />
                                Playing XI
                            </h1>
                            {seasonMeta.tournamentName && (
                                <span className="px-2.5 py-0.5 rounded-full bg-blue-50 text-blue-700 text-xs font-bold border border-blue-200">
                                    {seasonMeta.tournamentName}
                                </span>
                            )}
                            {seasonMeta.seasonName && (
                                <span className="px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-xs font-bold border border-emerald-200">
                                    {seasonMeta.seasonName}
                                </span>
                            )}
                        </div>
                        <p className="text-sm text-gray-500">
                            {isReadOnlySeason
                                ? 'Historical season view — Playing XI, Captain & Vice-Captain are preserved in read-only mode.'
                                : 'View and manage squad lineups.'}
                        </p>
                    </div>

                    {isReadOnlySeason && (
                        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-semibold flex items-center gap-2">
                            <Lock size={15} className="text-amber-600 shrink-0" />
                            <span>
                                This season is {seasonMeta.seasonPhase === 'SEASON_ENDED' ? 'ended' : String(seasonMeta.status || 'closed').toLowerCase()} (read-only). Saved Playing XI, Captain &amp; Vice-Captain remain viewable for history; editing is disabled.
                            </span>
                        </div>
                    )}

                    {isMyTeam && !isReadOnlySeason && (replacementNotices.lineupReviewRequired || replacementNotices.captainReassignmentRequired || replacementNotices.viceCaptainReassignmentRequired) && (
                        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-semibold flex items-start gap-2">
                            <AlertTriangle size={15} className="text-amber-600 shrink-0 mt-0.5" />
                            <div className="space-y-0.5">
                                <p>{replacementNotices.lineupReviewReason || 'Your squad changed due to an admin player replacement. Please review your Playing XI.'}</p>
                                {(replacementNotices.captainReassignmentRequired || replacementNotices.viceCaptainReassignmentRequired) && (
                                    <p className="text-[11px] font-bold text-red-700">
                                        {replacementNotices.captainReassignmentRequired && replacementNotices.viceCaptainReassignmentRequired
                                            ? 'Captain and Vice-Captain must be reassigned before saving.'
                                            : replacementNotices.captainReassignmentRequired
                                                ? 'Captain must be reassigned before saving.'
                                                : 'Vice-Captain must be reassigned before saving.'}
                                    </p>
                                )}
                            </div>
                        </div>
                    )}

                    <div className="flex flex-wrap items-center gap-3">
                        {/* Team Selector */}
                        <div className="relative flex-1 min-w-[160px]">
                            <select
                                value={selectedTeam || ''}
                                onChange={(e) => setSelectedTeam(e.target.value)}
                                className="w-full appearance-none bg-white border border-gray-200 pl-4 pr-10 py-2 rounded-xl font-bold text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                            >
                                {allTeams.map(t => (
                                    <option key={t.id} value={t.id}>{t.name} {t.id === myTeamCode ? '(You)' : ''}</option>
                                ))}
                            </select>
                            <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" size={16} />
                        </div>

                        <div className="flex gap-2 shrink-0">
                            {isLocked && !isReadOnlySeason && (
                                <div className="flex items-center gap-2 px-3 py-1.5 bg-red-50 text-red-600 rounded-xl text-sm font-bold border border-red-200">
                                    <Lock size={14} /> Locked
                                </div>
                            )}
                            {isMyTeam && !isEditMode && !isLocked && !isReadOnlySeason && (
                                <button
                                    onClick={() => setIsEditMode(true)}
                                    className="flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 text-white px-3.5 py-2 rounded-xl font-bold transition-colors text-xs sm:text-sm"
                                >
                                    <Edit2 size={15} /> {playing11.length === 0 ? 'Create XI' : 'Edit XI'}
                                </button>
                            )}
                        </div>

                        {isEditMode && (
                            <button
                                onClick={() => {
                                    setIsEditMode(false);
                                    setShowCaptainModal(false);
                                }}
                                className="hidden md:flex items-center gap-2 bg-gray-100 hover:bg-gray-200 text-gray-600 px-4 py-2 rounded-xl font-bold transition-colors text-sm shrink-0"
                            >
                                <X size={16} /> Cancel
                            </button>
                        )}
                    </div>
                </header>

                {error && <div className="fixed top-20 right-4 left-4 sm:left-auto sm:right-8 z-50 bg-red-100 border-l-4 border-red-500 text-red-700 p-3 sm:p-4 rounded-xl shadow-lg text-xs sm:text-sm font-semibold">{error}</div>}
                {msg && <div className="fixed top-20 right-4 left-4 sm:left-auto sm:right-8 z-50 bg-green-100 border-l-4 border-green-500 text-green-700 p-3 sm:p-4 rounded-xl shadow-lg text-xs sm:text-sm font-semibold">{msg}</div>}

                {/* --- VIEW MODE --- */}
                {!isEditMode && (
                    <div className="space-y-5 sm:space-y-7 animate-in fade-in">

                        {/* — Official Team Points Summary Bar (hides Live +0 in completed historical seasons) — */}
                        {scoring && (
                            <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-3 sm:p-4 space-y-2.5 sm:space-y-0 sm:flex sm:flex-wrap sm:gap-6 sm:items-center">
                                <div className={cn(
                                    'grid gap-2 sm:flex sm:gap-6 sm:items-center',
                                    (!isReadOnlySeason || scoring.livePoints > 0) ? 'grid-cols-3' : 'grid-cols-2'
                                )}>
                                    <div className="bg-blue-50/60 sm:bg-transparent rounded-xl p-2 sm:p-0 text-center sm:text-left">
                                        <span className="text-[9px] sm:text-[10px] font-black uppercase tracking-wider text-gray-400 block">Total</span>
                                        <div className="text-lg sm:text-2xl font-black text-blue-600 tabular-nums leading-tight">
                                            {scoring.totalPoints}
                                        </div>
                                    </div>
                                    <div className="bg-gray-50 sm:bg-transparent rounded-xl p-2 sm:p-0 text-center sm:text-left">
                                        <span className="text-[9px] sm:text-[10px] font-black uppercase tracking-wider text-gray-400 block">Finalized</span>
                                        <div className="text-base sm:text-lg font-bold text-gray-900 tabular-nums leading-tight">
                                            {scoring.finalizedTotal}
                                        </div>
                                    </div>
                                    {(!isReadOnlySeason || scoring.livePoints > 0) && (
                                        <div className="bg-green-50/60 sm:bg-transparent rounded-xl p-2 sm:p-0 text-center sm:text-left">
                                            <span className="text-[9px] sm:text-[10px] font-black uppercase tracking-wider text-gray-400 block">Live</span>
                                            <div className="text-base sm:text-lg font-bold text-green-600 tabular-nums leading-tight">
                                                +{scoring.livePoints}
                                            </div>
                                        </div>
                                    )}
                                </div>

                                <div className="sm:ml-auto grid grid-cols-4 sm:flex items-center gap-1 bg-gray-50 p-1 rounded-xl border border-gray-100">
                                    {POINT_FILTERS.map(f => (
                                        <button
                                            key={f.key}
                                            onClick={() => setPointsFilter(f.key)}
                                            className={cn(
                                                "px-2 sm:px-3 py-1 rounded-lg text-[11px] sm:text-xs font-bold transition-all",
                                                pointsFilter === f.key ? "bg-white text-blue-600 shadow-sm border border-blue-100" : "text-gray-400 hover:text-gray-600"
                                            )}
                                        >
                                            {f.label.replace(' Points', '')}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}

                        {playing11.length === 0 ? (
                            loading ? (
                                <div className="text-center py-10 bg-gray-50 rounded-2xl border border-dashed border-gray-200 flex flex-col items-center justify-center">
                                    <div className="animate-spin rounded-full h-10 w-10 border-t-2 border-b-2 border-blue-600 mb-4" />
                                    <h3 className="text-base font-bold text-gray-500">Fetching Lineup...</h3>
                                </div>
                            ) : (
                                <div className="text-center py-10 px-4 bg-gray-50 rounded-2xl border border-dashed border-gray-300">
                                    <Shield size={40} className="mx-auto text-gray-300 mb-3" />
                                    <h3 className="text-lg font-bold text-gray-900">No Playing XI Selected</h3>
                                    <p className="text-xs sm:text-sm text-gray-500 mt-1">
                                        {isMyTeam && !isLocked && !isReadOnlySeason
                                            ? 'Tap Create XI above to select your 11 players, Captain, and Vice-Captain.'
                                            : isMyTeam
                                            ? "You haven't finalized a Playing XI."
                                            : "This team hasn't announced their Playing XI."}
                                    </p>
                                </div>
                            )
                        ) : (
                            <div>
                                {/* Playing XI Header with Points Dropdown */}
                                <div className="flex items-center justify-between gap-2 mb-4">
                                    <div className="flex items-center gap-2">
                                        <Shield className="text-green-600" />
                                        <h2 className="text-xl font-bold text-gray-800">Final 11</h2>
                                    </div>

                                    {/* Points Filter Dropdown */}
                                    <div className="relative">
                                        <button
                                            onClick={() => setShowPointsDropdown(v => !v)}
                                            className={cn(
                                                "flex items-center gap-2 px-3 py-1.5 rounded-xl border text-sm font-bold transition-colors",
                                                activeFilter.bg, activeFilter.border, activeFilter.color
                                            )}
                                        >
                                            <Star size={13} />
                                            {activeFilter.label}
                                            <ChevronDown size={13} className={cn("transition-transform", showPointsDropdown && "rotate-180")} />
                                        </button>
                                        {showPointsDropdown && (
                                            <div className="absolute right-0 mt-2 w-48 bg-white border border-gray-100 rounded-2xl shadow-xl z-30 overflow-hidden animate-in fade-in zoom-in-95 duration-150">
                                                {POINT_FILTERS.map(f => (
                                                    <button
                                                        key={f.key}
                                                        onClick={() => { setPointsFilter(f.key); setShowPointsDropdown(false); }}
                                                        className={cn(
                                                            "w-full text-left px-4 py-2.5 text-sm font-semibold transition-colors",
                                                            pointsFilter === f.key ? `${f.bg} ${f.color}` : "hover:bg-gray-50 text-gray-700"
                                                        )}
                                                    >
                                                        {f.label}
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                                    {playing11.map((p, i) => (
                                        <div key={p._id} className="bg-white p-4 rounded-xl border border-blue-100 shadow-sm relative overflow-hidden group hover:shadow-md transition-shadow">
                                            <div className="absolute top-0 left-0 bg-blue-600 text-white text-xs font-bold px-3 py-1 rounded-br-lg">
                                                #{i + 1}
                                            </div>
                                            {/* Points badge — unchanged: still shows This Week */}
                                            <div className={cn("absolute top-0 right-0 text-xs font-black px-3 py-1 rounded-bl-lg", activeFilter.bg, activeFilter.color)}>
                                                {getPlayerPoints(p, pointsFilter, scoring)} pts
                                            </div>
                                            <div className="flex items-center gap-3 mt-3">
                                                <PlayerAvatar
                                                    src={p.image}
                                                    alt={p.name}
                                                    className="w-12 h-12 rounded-full bg-gray-100 border border-gray-200"
                                                    iconSize={20}
                                                />
                                                <div className="flex-1 min-w-0">
                                                    <div className="flex items-start gap-1.5 justify-between">
                                                        <div className="flex items-center gap-1 flex-wrap min-w-0">
                                                            <span className="text-sm font-bold text-gray-900 leading-snug break-words flex items-center gap-1 flex-wrap">
                                                                <span>{p.name}</span>
                                                                {p.isOverseas && <Plane size={13} className="text-blue-500 fill-blue-50 shrink-0" />}
                                                                {activeLiveTeams.includes(p.orgIPLTeam26) && (
                                                                    <span className="w-1.5 h-1.5 bg-red-500 rounded-full animate-pulse shadow-[0_0_5px_rgba(239,68,68,0.6)]" title="Playing Today" />
                                                                )}
                                                            </span>
                                                            {p._id === captain && <span className="bg-orange-100 text-orange-700 border border-orange-200 text-[10px] font-black px-1.5 py-0.5 rounded shrink-0">C</span>}
                                                            {p._id === viceCaptain && <span className="bg-blue-100 text-blue-700 border border-blue-200 text-[10px] font-black px-1.5 py-0.5 rounded shrink-0">VC</span>}
                                                        </div>
                                                        {/* ⓘ Info — easy mobile tap target */}
                                                        {scoring?.playerBreakdown && (
                                                            <button
                                                                type="button"
                                                                onClick={() => setExpandedPlayerId(prev => prev === p._id ? null : p._id)}
                                                                title="View full points breakdown"
                                                                aria-label={`View points breakdown for ${p.name}`}
                                                                className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-full text-gray-400 hover:text-blue-600 hover:bg-blue-50 active:bg-blue-100 transition-colors shrink-0 -mr-1"
                                                            >
                                                                <Info size={16} />
                                                            </button>
                                                        )}
                                                    </div>
                                                    <p className="text-[11px] font-bold text-gray-500 uppercase mt-0.5">{p.role}</p>
                                                </div>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        {/* Bench Section */}
                        {benchPlayers.length > 0 && (
                            <div>
                                <div className="flex items-center gap-2 mb-4 mt-8">
                                    <Users className="text-gray-400" />
                                    <h2 className="text-xl font-bold text-gray-800">Bench ({benchPlayers.length})</h2>
                                </div>
                                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
                                    {benchPlayers.map(p => (
                                        <div key={p._id} className="bg-slate-50/90 p-3 rounded-xl border border-dashed border-slate-300 hover:bg-white hover:border-slate-400 transition-colors">
                                            <div className="flex items-center gap-3">
                                                <PlayerAvatar
                                                    src={p.image}
                                                    alt={p.name}
                                                    className="w-10 h-10 rounded-full bg-white border border-slate-200"
                                                    iconSize={16}
                                                />
                                                <div className="flex-1 min-w-0">
                                                    <h4 className="font-bold text-sm text-slate-800 leading-snug break-words flex items-center gap-1 flex-wrap">
                                                        <span>{p.name}</span>
                                                        {p.isOverseas && <Plane size={11} className="text-blue-500 shrink-0" />}
                                                    </h4>
                                                    <p className="text-[10px] font-bold text-slate-500 uppercase">{p.role}</p>
                                                </div>
                                                <div className="flex items-center gap-1 shrink-0">
                                                    <span className={cn("text-xs font-black px-2 py-0.5 rounded-lg tabular-nums", activeFilter.bg, activeFilter.color)}>
                                                        {getPlayerPoints(p, pointsFilter, scoring)} pts
                                                    </span>
                                                    {scoring?.playerBreakdown && (
                                                        <button
                                                            type="button"
                                                            onClick={() => setExpandedPlayerId(prev => prev === p._id ? null : p._id)}
                                                            title="View full points breakdown"
                                                            aria-label={`View points breakdown for ${p.name}`}
                                                            className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-full text-slate-500 hover:text-blue-600 hover:bg-blue-50 transition-colors"
                                                        >
                                                            <Info size={15} />
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                )}


                {/* --- EDIT MODE --- */}
                {isEditMode && (
                    <div className="animate-in slide-in-from-bottom-4 space-y-3 sm:space-y-4 pb-16 md:pb-0">
                        {/* Compact Requirement Counters */}
                        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-2.5 sm:p-4 grid grid-cols-4 gap-1.5 sm:gap-3">
                            <div className={cn("p-2 sm:p-3 rounded-xl border text-center sm:text-left sm:flex sm:items-center sm:justify-between", stats.count === 11 ? "bg-green-50 border-green-200" : "bg-gray-50 border-gray-200")}>
                                <div>
                                    <span className="text-[9px] sm:text-xs font-bold uppercase text-gray-400 block">Players</span>
                                    <span className={cn("font-black text-sm sm:text-lg tabular-nums", stats.count === 11 ? "text-green-700" : "text-gray-900")}>{stats.count}/11</span>
                                </div>
                                {stats.count === 11 ? <Check size={16} className="hidden sm:block text-green-600" /> : <Shield size={16} className="hidden sm:block text-gray-300" />}
                            </div>
                            <div className={cn("p-2 sm:p-3 rounded-xl border text-center sm:text-left sm:flex sm:items-center sm:justify-between", stats.overseas <= 4 ? "bg-green-50 border-green-200" : "bg-red-50 border-red-200")}>
                                <div>
                                    <span className="text-[9px] sm:text-xs font-bold uppercase text-gray-400 block">OS</span>
                                    <span className={cn("font-black text-sm sm:text-lg tabular-nums", stats.overseas > 4 ? "text-red-600" : "text-gray-900")}>{stats.overseas}/4</span>
                                </div>
                                {stats.overseas <= 4 ? <Check size={16} className="hidden sm:block text-green-600" /> : <AlertTriangle size={16} className="hidden sm:block text-red-600" />}
                            </div>
                            <div className={cn("p-2 sm:p-3 rounded-xl border text-center sm:text-left sm:flex sm:items-center sm:justify-between", stats.wks >= 1 ? "bg-green-50 border-green-200" : "bg-orange-50 border-orange-200")}>
                                <div>
                                    <span className="text-[9px] sm:text-xs font-bold uppercase text-gray-400 block">WK</span>
                                    <span className={cn("font-black text-sm sm:text-lg tabular-nums", stats.wks >= 1 ? "text-green-700" : "text-gray-900")}>{stats.wks}/1+</span>
                                </div>
                                {stats.wks >= 1 ? <Check size={16} className="hidden sm:block text-green-600" /> : <AlertCircle size={16} className="hidden sm:block text-orange-500" />}
                            </div>
                            <div className={cn("p-2 sm:p-3 rounded-xl border text-center sm:text-left sm:flex sm:items-center sm:justify-between", stats.bowlers >= 5 ? "bg-green-50 border-green-200" : "bg-orange-50 border-orange-200")}>
                                <div>
                                    <span className="text-[9px] sm:text-xs font-bold uppercase text-gray-400 block">Bowl/AR</span>
                                    <span className={cn("font-black text-sm sm:text-lg tabular-nums", stats.bowlers >= 5 ? "text-green-700" : "text-gray-900")}>{stats.bowlers}/5+</span>
                                </div>
                                {stats.bowlers >= 5 ? <Check size={16} className="hidden sm:block text-green-600" /> : <AlertCircle size={16} className="hidden sm:block text-orange-500" />}
                            </div>
                        </div>

                        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 sm:gap-5">
                            {/* Available Squad */}
                            <div className="lg:col-span-4 order-2 lg:order-1">
                                <div className="bg-white p-3 sm:p-4 rounded-2xl shadow-sm border border-gray-100 lg:sticky lg:top-24 max-h-64 lg:max-h-[calc(100vh-8rem)] overflow-y-auto">
                                    <h2 className="font-bold text-sm sm:text-base text-gray-800 mb-3">Available Squad ({availableForEdit.length})</h2>
                                    <div className="space-y-3">
                                        {Object.entries(groupedAvailable).map(([groupName, players]) => {
                                            if (players.length === 0) return null;
                                            return (
                                                <div key={groupName} className="space-y-1.5">
                                                    <h3 className="text-[11px] font-bold uppercase text-gray-500 bg-gray-50 px-2.5 py-1 rounded-lg border border-gray-100">{groupName} ({players.length})</h3>
                                                    {players.map(p => (
                                                        <div
                                                            key={p._id}
                                                            onClick={() => handleAssign(p)}
                                                            draggable
                                                            onDragStart={(e) => handleDragStart(e, p, null)}
                                                            className={cn(
                                                                "p-2.5 border rounded-xl flex items-center gap-2.5 transition-all",
                                                                draggedPlayer?._id === p._id ? "opacity-50 ring-2 ring-blue-500 cursor-grabbing bg-blue-50" : "hover:bg-blue-50 bg-white border-gray-100 cursor-pointer hover:shadow-sm"
                                                            )}
                                                        >
                                                            <div className="w-8 h-8 rounded-full bg-gray-200 overflow-hidden shrink-0 pointer-events-none">
                                                                {p.image ? <img src={p.image} className="w-full h-full object-cover" /> : <User className="w-full h-full p-2 text-gray-300" />}
                                                            </div>
                                                            <div className="pointer-events-none min-w-0">
                                                                <div className="text-xs sm:text-sm font-bold flex items-center gap-1 min-w-0">
                                                                    <span className="truncate">{p.name}</span>
                                                                    {p.isOverseas && <Plane size={12} className="text-blue-500 fill-blue-500 shrink-0" />}
                                                                    {activeLiveTeams.includes(p.orgIPLTeam26) && (
                                                                        <span className="w-1.5 h-1.5 bg-red-500 rounded-full animate-pulse shrink-0" title="Playing Today" />
                                                                    )}
                                                                </div>
                                                                <div className="text-[11px] text-gray-500">{p.role}</div>
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            </div>

                            {/* Compact 2-column numbered batting order slots */}
                            <div className="lg:col-span-8 order-1 lg:order-2">
                                <div className="grid grid-cols-2 gap-2 sm:gap-3">
                                    {[...Array(11)].map((_, i) => {
                                        const pos = i + 1;
                                        const p = slots[pos];
                                        const isExecutivesLocked = isCaptaincyLocked && p && (p._id === captain || p._id === viceCaptain);

                                        return (
                                            <div
                                                key={pos}
                                                onDragOver={handleDragOver}
                                                onDrop={(e) => handleDrop(e, pos)}
                                                className={cn(
                                                    "relative px-2 py-2.5 sm:p-3 rounded-xl sm:rounded-2xl border-2 min-h-[64px] sm:min-h-[78px] flex items-center transition-all",
                                                    p ? "bg-white border-blue-500 shadow-sm" : "bg-gray-50 border-dashed border-gray-200",
                                                    draggedPlayer && !p ? "border-blue-400 bg-blue-50/50" : ""
                                                )}
                                            >
                                                <span className="absolute top-0 left-0 bg-blue-600 text-white text-[10px] font-black px-1.5 py-0.5 rounded-br-lg rounded-tl-md leading-none">{pos}</span>
                                                {p ? (
                                                    <div
                                                        className={cn("w-full pl-3.5 sm:pl-5 flex justify-between items-center gap-1 min-w-0", draggedPlayer?._id === p._id ? "opacity-30 cursor-grabbing" : isExecutivesLocked ? "cursor-not-allowed" : "cursor-grab")}
                                                        draggable={!isExecutivesLocked}
                                                        onDragStart={!isExecutivesLocked ? ((e) => handleDragStart(e, p, pos)) : undefined}
                                                    >
                                                        <div className="flex items-center gap-1.5 sm:gap-2.5 pointer-events-none min-w-0">
                                                            <div className="hidden sm:block w-9 h-9 rounded-full bg-gray-100 overflow-hidden shrink-0">
                                                                {p.image ? <img src={p.image} className="w-full h-full object-cover" /> : <User className="w-full h-full p-2 text-gray-300" />}
                                                            </div>
                                                            <div className="min-w-0">
                                                                <div className="font-bold text-[11px] sm:text-sm leading-tight flex items-center gap-1 min-w-0">
                                                                    <span className="truncate">{p.name}</span>
                                                                    {p.isOverseas && <Plane size={10} className="text-blue-500 fill-blue-500 shrink-0" />}
                                                                </div>
                                                                <div className="text-[9px] sm:text-[11px] text-gray-500 truncate">{p.role}</div>
                                                            </div>
                                                        </div>
                                                        {isExecutivesLocked ? (
                                                            <div className="p-1 text-gray-400 shrink-0">
                                                                <Lock size={12} />
                                                            </div>
                                                        ) : (
                                                            <button
                                                                type="button"
                                                                aria-label={`Remove ${p.name}`}
                                                                onClick={(e) => { e.stopPropagation(); handleRemove(pos); }}
                                                                className="p-1 hover:bg-red-50 text-red-500 rounded-full shrink-0"
                                                            >
                                                                <X size={14} />
                                                            </button>
                                                        )}
                                                    </div>
                                                ) : (
                                                    <div className="w-full text-center text-[9px] sm:text-xs text-gray-400 font-bold uppercase tracking-wide pl-3 pointer-events-none leading-tight">
                                                        {getBattingGroupLabel(getRequiredGroupForPos(pos))}
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>

                                {/* Sticky Save/Cancel bar clearing mobile bottom nav */}
                                <div className="sticky md:static bottom-[calc(57px+env(safe-area-inset-bottom))] z-20 mt-4 bg-white/95 backdrop-blur-md md:bg-transparent border border-gray-200 md:border-0 rounded-2xl p-2.5 md:p-0 shadow-lg md:shadow-none space-y-2">
                                    {!stats.isValid && (
                                        <div className="flex flex-wrap gap-1.5 text-[10px] font-bold text-amber-800">
                                            {stats.count !== 11 && (
                                                <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200">
                                                    Need {11 - stats.count} more player{11 - stats.count === 1 ? '' : 's'}
                                                </span>
                                            )}
                                            {stats.overseas > 4 && (
                                                <span className="px-2 py-0.5 rounded-full bg-red-50 border border-red-200 text-red-700">
                                                    Max 4 overseas ({stats.overseas} selected)
                                                </span>
                                            )}
                                            {stats.wks < 1 && (
                                                <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200">
                                                    Min 1 Wicket Keeper
                                                </span>
                                            )}
                                            {stats.bowlers < 5 && (
                                                <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200">
                                                    Need {5 - stats.bowlers} more Bowler/AR
                                                </span>
                                            )}
                                        </div>
                                    )}
                                    <div className="flex items-center gap-2 md:justify-end">
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setIsEditMode(false);
                                                setShowCaptainModal(false);
                                            }}
                                            className="md:hidden px-3.5 py-2.5 rounded-xl bg-gray-100 text-gray-700 font-bold text-xs shrink-0"
                                        >
                                            Cancel
                                        </button>
                                        <button
                                            type="button"
                                            onClick={handleProceedToCaptainModal}
                                            disabled={!stats.isValid || saving || isReadOnlySeason || isLocked}
                                            className="flex-1 md:flex-none bg-blue-600 hover:bg-blue-700 transition-colors text-white px-5 py-2.5 sm:py-3 rounded-xl font-bold text-xs sm:text-sm shadow-md disabled:opacity-50 disabled:cursor-not-allowed"
                                        >
                                            {isCaptaincyLocked ? 'Save Playing XI' : 'Select Captain & VC'}
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {/* Captaincy Selection Modal */}
                {isEditMode && showCaptainModal && (
                    <div className="fixed inset-0 z-50 bg-gray-900/60 backdrop-blur-sm flex items-center justify-center p-4">
                        <div className="bg-white rounded-3xl w-full max-w-2xl max-h-[90vh] overflow-hidden flex flex-col shadow-2xl animate-in fade-in zoom-in-95 duration-200">
                            <div className="p-6 border-b border-gray-100 flex justify-between items-center">
                                <div>
                                    <h2 className="text-2xl font-black text-gray-900">Select Leadership</h2>
                                    <p className="text-gray-500 text-sm mt-1">Choose your Captain (C) and Vice-Captain (VC) from your selected 11.</p>
                                </div>
                                <button onClick={() => setShowCaptainModal(false)} className="p-2 hover:bg-gray-100 rounded-full text-gray-400 object-top">
                                    <X size={24} />
                                </button>
                            </div>

                            <div className="p-6 overflow-y-auto flex-1">
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                    {Object.values(slots).filter(p => p !== null).map(p => (
                                        <div key={p._id} className={cn(
                                            "p-3 rounded-xl border-2 flex items-center justify-between cursor-pointer transition-colors",
                                            tempCaptain === p._id ? "border-orange-500 bg-orange-50" : tempViceCaptain === p._id ? "border-blue-500 bg-blue-50" : "border-gray-100 hover:border-gray-300"
                                        )}>
                                            <div className="flex items-center gap-3">
                                                <div className="w-10 h-10 rounded-full overflow-hidden bg-gray-100 shrink-0">
                                                    {p.image ? <img src={p.image} className="w-full h-full object-cover" /> : <User className="w-full h-full p-2 text-gray-300" />}
                                                </div>
                                                <div className="min-w-0">
                                                    <div className="font-bold text-sm truncate flex items-center gap-1">{p.name} {p.isOverseas && <Plane size={13} className="text-blue-500 fill-blue-500 shrink-0" />}</div>
                                                    <div className="text-xs text-gray-500">{p.role}</div>
                                                </div>
                                            </div>
                                            <div className="flex gap-2">
                                                <button
                                                    onClick={() => {
                                                        if (tempViceCaptain === p._id) setTempViceCaptain(null);
                                                        setTempCaptain(tempCaptain === p._id ? null : p._id);
                                                    }}
                                                    className={cn("w-8 h-8 rounded-full font-black text-xs flex items-center justify-center transition-colors", tempCaptain === p._id ? "bg-orange-500 text-white shadow-md shadow-orange-500/30" : "bg-gray-100 text-gray-400 hover:bg-orange-100 hover:text-orange-600")}
                                                >
                                                    C
                                                </button>
                                                <button
                                                    onClick={() => {
                                                        if (tempCaptain === p._id) setTempCaptain(null);
                                                        setTempViceCaptain(tempViceCaptain === p._id ? null : p._id);
                                                    }}
                                                    className={cn("w-8 h-8 rounded-full font-black text-xs flex items-center justify-center transition-colors", tempViceCaptain === p._id ? "bg-blue-600 text-white shadow-md shadow-blue-600/30" : "bg-gray-100 text-gray-400 hover:bg-blue-100 hover:text-blue-600")}
                                                >
                                                    VC
                                                </button>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>

                            <div className="p-6 bg-gray-50 border-t border-gray-100 flex justify-end gap-4">
                                <button
                                    onClick={() => setShowCaptainModal(false)}
                                    className="px-6 py-2.5 font-bold text-gray-500 hover:bg-gray-200 rounded-xl transition-colors"
                                >
                                    Back
                                </button>
                                <button
                                    onClick={handleSaveFinal}
                                    disabled={!tempCaptain || !tempViceCaptain || saving || isReadOnlySeason || isLocked}
                                    className="px-8 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl shadow-lg border border-blue-500 flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
                                >
                                    {saving ? 'Saving...' : 'Confirm & Save'} <Check size={18} />
                                </button>
                            </div>
                        </div>
                    </div>
                )}
            </div>

            {/* â”€â”€ PLAYER BREAKDOWN SIDE DRAWER â”€â”€ */}
            {drawerPlayer && (
                <>
                    {/* Backdrop */}
                    <div
                        className="fixed inset-0 z-40 bg-black/30 backdrop-blur-[2px] animate-in fade-in duration-200"
                        onClick={() => setExpandedPlayerId(null)}
                    />

                    {/* Mobile Bottom Sheet / Desktop Side Drawer */}
                    <div
                        role="dialog"
                        aria-modal="true"
                        aria-label={`${drawerPlayer.name} points details`}
                        className="fixed z-50 bg-white shadow-2xl flex flex-col overflow-hidden inset-x-0 bottom-0 max-h-[88dvh] rounded-t-3xl md:inset-x-auto md:top-0 md:right-0 md:bottom-0 md:w-full md:max-w-sm md:max-h-full md:rounded-none animate-in slide-in-from-bottom md:slide-in-from-right duration-200"
                    >

                        {/* Drawer Header */}
                        <div className="flex items-center gap-3 p-4 sm:p-5 bg-gradient-to-r from-blue-600 to-indigo-600 text-white shrink-0">
                            <PlayerAvatar
                                src={drawerPlayer.image}
                                alt={drawerPlayer.name}
                                className="w-12 h-12 sm:w-14 sm:h-14 rounded-full bg-white/20 border-2 border-white/40"
                                iconSize={24}
                                iconClassName="text-white/70"
                            />
                            <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                    <h3 className="font-black text-base sm:text-lg leading-tight break-words">{drawerPlayer.name}</h3>
                                    {drawerPlayer._id === captain && <span className="bg-orange-400 text-white text-[10px] font-black px-2 py-0.5 rounded-full">C</span>}
                                    {drawerPlayer._id === viceCaptain && <span className="bg-white/30 text-white text-[10px] font-black px-2 py-0.5 rounded-full">VC</span>}
                                    {drawerPlayer.isOverseas && <Plane size={13} className="fill-white text-white shrink-0" />}
                                </div>
                                <p className="text-blue-100 text-[11px] font-bold uppercase tracking-wider mt-0.5">
                                    {drawerPlayer.role}
                                    {drawerBd?.isReplacement && drawerBd?.replacementEffectiveWeek != null
                                        ? ` · Joined W${drawerBd.replacementEffectiveWeek}`
                                        : drawerBd?.isReplaced
                                            ? ' · Replaced Out'
                                            : ''}
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setExpandedPlayerId(null)}
                                aria-label="Close player details"
                                className="shrink-0 min-w-[36px] min-h-[36px] flex items-center justify-center hover:bg-white/20 rounded-full transition-colors"
                            >
                                <X size={20} />
                            </button>
                        </div>

                        {/* Scrollable Content */}
                        <div className="flex-1 overflow-y-auto overflow-x-hidden p-4 sm:p-5 pb-safe space-y-5">
                            {!drawerBd ? (
                                <div className="text-center py-12 text-gray-400">
                                    <Info size={32} className="mx-auto mb-3 opacity-30" />
                                    <p className="text-sm">Detailed history not recorded yet.</p>
                                </div>
                            ) : (
                                <>
                                    {/* Summary Cards Grid */}
                                    <div className="grid grid-cols-2 gap-3">
                                        <div className="rounded-2xl p-3.5 bg-gradient-to-br from-slate-50 to-slate-100 border border-slate-200">
                                            <p className="text-[10px] font-black uppercase text-slate-500 tracking-wider mb-1">IPL Season Total</p>
                                            <p className="text-2xl sm:text-3xl font-black text-slate-900 leading-none tabular-nums">{drawerBd.seasonTotal ?? '—'}</p>
                                            <p className="text-[11px] text-slate-500 mt-1">All IPL matches</p>
                                        </div>
                                        <div className="rounded-2xl p-3.5 bg-gradient-to-br from-green-50 to-emerald-100 border border-green-200">
                                            <p className="text-[10px] font-black uppercase text-emerald-700 tracking-wider mb-1">Contributed</p>
                                            <p className="text-2xl sm:text-3xl font-black text-emerald-800 leading-none tabular-nums">{drawerBd.contributed ?? '—'}</p>
                                            <p className="text-[11px] text-emerald-700 mt-1">
                                                To {allTeams.find((t) => String(t.id).toUpperCase() === String(selectedTeam || '').toUpperCase())?.id || selectedTeam || 'Team'}
                                            </p>
                                        </div>
                                        {drawerBd.benched > 0 && (
                                            <div className="rounded-2xl p-3.5 bg-gradient-to-br from-red-50 to-rose-100 border border-red-200">
                                                <p className="text-[10px] font-black uppercase text-red-500 tracking-wider mb-1">Benched</p>
                                                <p className="text-2xl sm:text-3xl font-black text-red-600 leading-none tabular-nums">{drawerBd.benched}</p>
                                                <p className="text-[11px] text-red-500 mt-1">Not counted</p>
                                            </div>
                                        )}
                                        {drawerBd.preJoinPoints > 0 && (
                                            <div className="rounded-2xl p-3.5 bg-gradient-to-br from-amber-50 to-yellow-100 border border-amber-200">
                                                <p className="text-[10px] font-black uppercase text-amber-700 tracking-wider mb-1">Pre-Join</p>
                                                <p className="text-2xl sm:text-3xl font-black text-amber-800 leading-none tabular-nums">{drawerBd.preJoinPoints}</p>
                                                <p className="text-[11px] text-amber-700 mt-1">Excluded from franchise</p>
                                            </div>
                                        )}
                                        {(!isReadOnlySeason || drawerBd.livePoints > 0) && drawerBd.livePoints > 0 && (
                                            <div className="rounded-2xl p-3.5 bg-gradient-to-br from-orange-50 to-amber-100 border border-orange-200">
                                                <p className="text-[10px] font-black uppercase text-orange-600 tracking-wider mb-1">This Week</p>
                                                <p className="text-2xl sm:text-3xl font-black text-orange-700 leading-none tabular-nums">+{drawerBd.livePoints}</p>
                                                <p className="text-[11px] text-orange-600 mt-1">Live points</p>
                                            </div>
                                        )}
                                    </div>

                                    {/* Week-by-Week Timeline */}
                                    {drawerBd.weekBreakdown?.length > 0 && (
                                        <div>
                                            <h4 className="text-xs font-black uppercase text-gray-400 tracking-widest mb-3">📅 Week by Week</h4>
                                            <div className="space-y-2">
                                                {drawerBd.weekBreakdown.map(w => (
                                                    <div key={w.week} className={cn(
                                                        "flex items-center gap-3 p-3 rounded-xl border",
                                                        w.inXI === null
                                                            ? "bg-gray-50 border-gray-100"
                                                            : w.inXI
                                                                ? "bg-green-50 border-green-100"
                                                                : "bg-red-50 border-red-100"
                                                    )}>
                                                        {/* Week Badge */}
                                                        <div className={cn(
                                                            "w-9 h-9 rounded-full flex items-center justify-center font-black text-xs shrink-0",
                                                            w.inXI === null ? "bg-gray-200 text-gray-500" :
                                                                w.inXI ? "bg-green-500 text-white" : "bg-red-300 text-white"
                                                        )}>
                                                            W{w.week}
                                                        </div>

                                                        {/* Status */}
                                                        <div className="flex-1 min-w-0">
                                                            <div className={cn(
                                                                "font-bold text-sm",
                                                                w.inXI === null ? "text-gray-400" :
                                                                    w.inXI ? "text-green-700" : "text-red-500"
                                                            )}>
                                                                {w.inXI === null ? 'No History Data'
                                                                    : w.role === 'Pre-join' ? 'Pre-join (Excluded)'
                                                                    : w.inXI ? `Playing · ${w.role}`
                                                                        : 'Benched'}
                                                            </div>
                                                            {w.inXI && w.role !== 'Player' && (
                                                                <div className="text-[11px] text-green-600 font-semibold">
                                                                    {w.role === 'Captain' ? '2× Captain Bonus Applied' : '1.5× VC Bonus Applied'}
                                                                </div>
                                                            )}
                                                        </div>

                                                        {/* Points */}
                                                        <div className="text-right shrink-0">
                                                            {w.inXI === null ? (
                                                                <span className="text-gray-300 text-sm font-bold">—</span>
                                                            ) : w.role === 'Pre-join' ? (
                                                                <div>
                                                                    <div className="font-bold text-amber-600 text-base">{w.rawPoints} pts</div>
                                                                    <div className="text-[10px] text-amber-500">pre-join</div>
                                                                </div>
                                                            ) : w.inXI ? (
                                                                <div>
                                                                    <div className="font-black text-green-700 text-base">{w.withBonus} pts</div>
                                                                    {w.withBonus !== w.rawPoints && (
                                                                        <div className="text-[10px] text-gray-400">{w.rawPoints} raw</div>
                                                                    )}
                                                                </div>
                                                            ) : (
                                                                <div>
                                                                    <div className="font-bold text-red-400 text-base">{w.rawPoints} pts</div>
                                                                    <div className="text-[10px] text-red-300">not counted</div>
                                                                </div>
                                                            )}
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </>
                            )}
                        </div>
                    </div>
                </>
            )}
        </>
    );
};

export default SelectPlayingXI;
