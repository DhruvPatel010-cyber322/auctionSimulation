/**
 * Automated Mocked Verification Suite for the Hierarchical Multi-Tournament & Multi-Season System.
 * Uses in-memory stubs and an isolated Express server on 127.0.0.1 (no production/Dream11 DB writes).
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'season-mgmt-test-secret';

import Tournament from '../models/Tournament.js';
import Season from '../models/Season.js';
import TournamentUser from '../models/TournamentUser.js';
import SeasonTeam from '../models/SeasonTeam.js';
import SeasonPlayer from '../models/SeasonPlayer.js';
import SeasonAuctionState from '../models/SeasonAuctionState.js';
import AuctionState from '../models/AuctionState.js';
import Team from '../models/Team.js';
import Player from '../models/Player.js';
import User from '../models/User.js';
import SeasonUserInteraction from '../models/SeasonUserInteraction.js';
import seasonManagementRoutes from '../routes/seasonManagementRoutes.js';
import { protect } from '../middleware/auth.js';
import { setupSocket } from '../socketHandler.js';
import { getSeasonContext, resolveControllerContext } from '../utils/seasonContext.js';
import { planHierarchyMigration } from '../scripts/migrate_hierarchy_to_seasons.mjs';
import {
    SEASON_PHASES,
    TOURNAMENT_STATUSES,
    TOURNAMENT_OPERATIONS,
    assertTournamentWritable,
    TournamentPolicyError
} from '../utils/tournamentPolicy.js';
import { detectAutomaticIplMatchStatus, computeEffectiveDisplayStatus } from '../services/seasonMatchStatusService.js';
import {
    validateAndResolveSiblingLinks,
    updateParentTournamentMetadata,
    updateSeasonMetadata,
    transitionSeasonPhase,
    validateClosureReadiness,
    endSeasonWorkflow,
    getAdminParentTournamentsOverview,
    getAdminParentTournamentDetail,
    getAuthorizedParentTournamentsForUser,
    getAuthorizedSeasonsUnderTournamentForUser,
    getSeasonEntryStatusForUser,
    recordSeasonEndedPromptAction,
    SeasonManagementError
} from '../services/seasonManagementService.js';

function makeDoc(obj) {
    const doc = { ...obj };
    doc.save = async function save() {
        return doc;
    };
    return doc;
}

describe('1. Automatic IPL Match Status Detection (Layer C)', () => {
    test('detects TOURNAMENT LIVE when at least one relevant match is live', async () => {
        const seasonDoc = { _id: new mongoose.Types.ObjectId(), seasonNumber: 2, seasonPhase: 'TOURNAMENT_IN_PROGRESS', status: 'RUNNING' };
        const status = await detectAutomaticIplMatchStatus(seasonDoc, {
            now: '2026-04-10T15:00:00Z',
            fetchExternalMatches: async () => ([
                { match_id: 1, match_name: 'MI vs CSK', status: 'Completed' },
                { match_id: 2, match_name: 'RCB vs KKR', status: 'Live' },
                { match_id: 3, match_name: 'DC vs RR', status: 'Upcoming' }
            ])
        });
        assert.equal(status.available, true);
        assert.equal(status.derivedMatchStatus, 'TOURNAMENT LIVE');
        assert.equal(status.counts.live, 1);
        assert.equal(status.counts.completed, 1);
        assert.equal(status.counts.upcoming, 1);
    });

    test('detects TOURNAMENT IN PROGRESS when started matches exist and none is live', async () => {
        const status = await detectAutomaticIplMatchStatus(null, {
            fetchExternalMatches: async () => ([
                { match_id: 1, match_name: 'M1', status: 'Completed' },
                { match_id: 2, match_name: 'M2', status: 'Postponed' },
                { match_id: 3, match_name: 'M3', status: 'Upcoming' }
            ])
        });
        assert.equal(status.available, true);
        assert.equal(status.derivedMatchStatus, 'TOURNAMENT IN PROGRESS');
        assert.equal(status.counts.postponed, 1);

        const effective = computeEffectiveDisplayStatus(
            { seasonNumber: 2, seasonPhase: 'TOURNAMENT_UPCOMING', status: 'RUNNING' },
            status
        );
        assert.equal(effective.displayLabel, 'Tournament In Progress');
        assert.equal(effective.isReadOnly, false);
    });

    test('detects TOURNAMENT COMPLETED when all matches completed or abandoned without closing season', async () => {
        const seasonDoc = { seasonNumber: 2, seasonPhase: 'TOURNAMENT_IN_PROGRESS', status: 'RUNNING' };
        const status = await detectAutomaticIplMatchStatus(seasonDoc, {
            fetchExternalMatches: async () => ([
                { match_id: 1, status: 'Completed' },
                { match_id: 2, status: 'Abandoned' }
            ])
        });
        assert.equal(status.available, true);
        assert.equal(status.derivedMatchStatus, 'TOURNAMENT COMPLETED');
        assert.equal(status.counts.abandoned, 1);
        assert.equal(seasonDoc.status, 'RUNNING');
        assert.equal(seasonDoc.seasonPhase, 'TOURNAMENT_IN_PROGRESS');
    });

    test('returns STATUS_UNAVAILABLE on external API failure without false LIVE state', async () => {
        const seasonDoc = { seasonNumber: 2, seasonPhase: 'TOURNAMENT_UPCOMING', status: 'RUNNING' };
        const status = await detectAutomaticIplMatchStatus(seasonDoc, {
            fetchExternalMatches: async () => {
                throw new Error('Upstream timeout');
            }
        });
        assert.equal(status.available, false);
        assert.equal(status.derivedMatchStatus, 'STATUS_UNAVAILABLE');

        const effective = computeEffectiveDisplayStatus(seasonDoc, status);
        assert.equal(effective.isLive, false);
        assert.equal(effective.matchApiUnavailable, true);
        assert.equal(effective.displayLabel, 'Tournament Upcoming');
    });
});

describe('2. Parent Tournament -> Child Season Hierarchy, Context & Phase Transitions', () => {
    test('separates Legacy IPL Season 1 from isolated World Cup Fantasy Season 1 in seasonContext', async () => {
        const iplParentId = new mongoose.Types.ObjectId();
        const wcParentId = new mongoose.Types.ObjectId();
        const iplS1Id = new mongoose.Types.ObjectId();
        const wcS1Id = new mongoose.Types.ObjectId();

        const parents = new Map([
            [String(iplParentId), { _id: iplParentId, name: 'IPL Fantasy League', status: 'ACTIVE', isParentTournament: true }],
            [String(wcParentId), { _id: wcParentId, name: 'World Cup Fantasy', status: 'ACTIVE', isParentTournament: true }]
        ]);
        const seasons = new Map([
            [String(iplS1Id), { _id: iplS1Id, tournamentId: iplParentId, seasonNumber: 1, seasonName: 'Season 1', isDefaultLegacy: true, usesLegacyCollections: true, status: 'OPEN' }],
            [String(wcS1Id), { _id: wcS1Id, tournamentId: wcParentId, seasonNumber: 1, seasonName: 'Season 1', isDefaultLegacy: false, usesLegacyCollections: false, status: 'OPEN' }]
        ]);

        const deps = {
            Tournament: { findById: (id) => ({ lean: async () => parents.get(String(id)) || null }) },
            Season: { findById: async (id) => seasons.get(String(id)) || null }
        };

        const legacyCtx = await getSeasonContext(iplS1Id, deps);
        assert.equal(legacyCtx.usesLegacyCollections, true);
        assert.equal(legacyCtx.isSeasonOne, true);
        assert.equal(legacyCtx.models.Team, Team);
        assert.deepEqual(legacyCtx.scopeFilter, {});
        assert.equal(legacyCtx.retentionSupported, false);
        assert.equal(String(legacyCtx.parentTournamentId), String(iplParentId));
        assert.equal(String(legacyCtx.seasonId), String(iplS1Id));

        // New Parent Tournament's Season 1 uses isolated Season* collections scoped by seasonId!
        const wcCtx = await getSeasonContext(wcS1Id, deps);
        assert.equal(wcCtx.usesLegacyCollections, false);
        assert.equal(wcCtx.isSeasonOne, false);
        assert.equal(wcCtx.models.Team, SeasonTeam);
        assert.equal(wcCtx.models.Player, SeasonPlayer);
        assert.equal(wcCtx.models.AuctionState, SeasonAuctionState);
        assert.equal(String(wcCtx.scopeFilter.seasonId), String(wcS1Id));
        assert.equal(wcCtx.retentionSupported, false); // Season 1 does not run Season 2+ retention
        assert.equal(String(wcCtx.parentTournamentId), String(wcParentId));

        // resolveControllerContext prefers JWT seasonId even when parent tournamentId is also present in JWT
        const resolvedFromJwt = await resolveControllerContext(
            { user: { userId: 'u1', seasonId: String(wcS1Id), tournamentId: String(wcParentId), role: 'team' } },
            {},
            deps
        );
        assert.equal(String(resolvedFromJwt.seasonId), String(wcS1Id));
        assert.equal(resolvedFromJwt.usesLegacyCollections, false);
    });

    test('rejects self-link, wrong season ordering, cross-tournament link, chain hijacking, and circular links', async () => {
        const iplParentId = new mongoose.Types.ObjectId();
        const wcParentId = new mongoose.Types.ObjectId();
        const id1 = new mongoose.Types.ObjectId();
        const id2 = new mongoose.Types.ObjectId();
        const id3 = new mongoose.Types.ObjectId();
        const idOther = new mongoose.Types.ObjectId();
        const idWc1 = new mongoose.Types.ObjectId();

        const dbMap = new Map([
            [String(id1), makeDoc({ _id: id1, tournamentId: iplParentId, seasonName: 'S1', seasonNumber: 1, previousSeasonId: null, nextSeasonId: id2 })],
            [String(id2), makeDoc({ _id: id2, tournamentId: iplParentId, seasonName: 'S2', seasonNumber: 2, previousSeasonId: id1, nextSeasonId: id3 })],
            [String(id3), makeDoc({ _id: id3, tournamentId: iplParentId, seasonName: 'S3', seasonNumber: 3, previousSeasonId: id2, nextSeasonId: null })],
            [String(idOther), makeDoc({ _id: idOther, tournamentId: iplParentId, seasonName: 'Other S2', seasonNumber: 2, previousSeasonId: null, nextSeasonId: null })],
            [String(idWc1), makeDoc({ _id: idWc1, tournamentId: wcParentId, seasonName: 'WC S1', seasonNumber: 1, previousSeasonId: null, nextSeasonId: null })]
        ]);

        const MockSeason = {
            findById: (id) => ({
                select: () => dbMap.get(String(id)) || null,
                then: (resolve) => resolve(dbMap.get(String(id)) || null)
            })
        };

        // Self-link
        await assert.rejects(
            () => validateAndResolveSiblingLinks(dbMap.get(String(id2)), String(id2), null, 2, { Season: MockSeason }),
            SeasonManagementError
        );

        // Cross-tournament link prohibited
        await assert.rejects(
            () => validateAndResolveSiblingLinks(dbMap.get(String(id2)), String(idWc1), null, 2, { Season: MockSeason }),
            /Cross-tournament season linking is prohibited/
        );

        // Wrong season ordering
        await assert.rejects(
            () => validateAndResolveSiblingLinks(dbMap.get(String(id2)), String(idOther), null, 2, { Season: MockSeason }),
            /lower season number/
        );

        // Next hijacking: trying to set id3 as next of idOther while id3.previousSeasonId === id2
        await assert.rejects(
            () => validateAndResolveSiblingLinks(dbMap.get(String(idOther)), null, String(id3), 2, { Season: MockSeason }),
            /already links backward/
        );

        // Circular link attempt
        dbMap.get(String(id1)).previousSeasonId = id3;
        await assert.rejects(
            () => validateAndResolveSiblingLinks(dbMap.get(String(id2)), String(id1), String(id3), 2, { Season: MockSeason }),
            /Circular season relationship/
        );
    });

    test('editing Season 2 never mutates Season 1 or Season 3 or other parent tournaments & enforces RBAC', async () => {
        const iplParentId = new mongoose.Types.ObjectId();
        const id1 = new mongoose.Types.ObjectId();
        const id2 = new mongoose.Types.ObjectId();
        const id3 = new mongoose.Types.ObjectId();
        const adminId = new mongoose.Types.ObjectId();

        const parentStore = new Map([
            [String(iplParentId), makeDoc({ _id: iplParentId, name: 'IPL Fantasy League', status: 'ACTIVE', auditLog: [] })]
        ]);
        const seasonStore = new Map([
            [String(id1), makeDoc({ _id: id1, tournamentId: iplParentId, seasonName: 'Season 1', seasonNumber: 1, status: 'CLOSED', seasonPhase: 'SEASON_ENDED', auditLog: [] })],
            [String(id2), makeDoc({ _id: id2, tournamentId: iplParentId, seasonName: 'Season 2', seasonNumber: 2, status: 'OPEN', seasonPhase: 'NOT_STARTED', selectionMode: 'USER_CHOICE', auditLog: [] })],
            [String(id3), makeDoc({ _id: id3, tournamentId: iplParentId, seasonName: 'Season 3', seasonNumber: 3, status: 'OPEN', seasonPhase: 'NOT_STARTED', auditLog: [] })]
        ]);

        const MockTournament = {
            findById: async (id) => parentStore.get(String(id)) || null,
            findOne: () => ({ select: async () => null })
        };
        const MockSeason = {
            findById: async (id) => seasonStore.get(String(id)) || null,
            findOne: () => ({ select: async () => null }),
            findByIdAndUpdate: async () => null,
            findOneAndUpdate: async () => null
        };
        const emptyModel = { find: () => ({ lean: async () => [], select: () => ({ lean: async () => [] }) }), findOne: () => ({ lean: async () => null }) };

        const updatedParent = await updateParentTournamentMetadata(
            iplParentId,
            { description: 'Official IPL League', reason: 'Update league info' },
            { role: 'admin', userId: adminId },
            { Tournament: MockTournament }
        );
        assert.equal(updatedParent.description, 'Official IPL League');
        assert.equal(updatedParent.auditLog.length, 1);

        const updatedSeason = await updateSeasonMetadata(
            id2,
            { seasonName: 'IPL 2027 Mega Auction', description: 'Mega Auction', reason: 'Schedule update' },
            { role: 'admin', userId: adminId },
            { Season: MockSeason, SeasonAuctionState: emptyModel, SeasonTeam: emptyModel, SeasonPlayer: emptyModel }
        );

        assert.equal(updatedSeason.seasonName, 'IPL 2027 Mega Auction');
        assert.equal(updatedSeason.auditLog.length, 1);
        assert.equal(seasonStore.get(String(id1)).seasonName, 'Season 1');
        assert.equal(seasonStore.get(String(id3)).seasonName, 'Season 3');

        await assert.rejects(
            () => updateSeasonMetadata(id2, { seasonName: 'Hacked' }, { role: 'user', userId: adminId }, { Season: MockSeason }),
            { statusCode: 403 }
        );

        await assert.rejects(
            () => updateSeasonMetadata(id1, { seasonName: 'Rewrite S1' }, { role: 'admin', userId: adminId }, { Season: MockSeason }),
            TournamentPolicyError
        );
    });

    test('rejects invalid phase transitions & maps phases to technical lifecycle status accurately', async () => {
        const iplParentId = new mongoose.Types.ObjectId();
        const id2 = new mongoose.Types.ObjectId();
        const adminId = new mongoose.Types.ObjectId();

        const seasonDoc = makeDoc({
            _id: id2,
            tournamentId: iplParentId,
            seasonName: 'Season 2',
            seasonNumber: 2,
            status: 'OPEN',
            seasonPhase: 'NOT_STARTED',
            retentionLocked: false,
            retentionConfig: { maxRetentions: 3, baseRtmCards: 2 },
            weekData: [],
            phaseHistory: [],
            auditLog: []
        });

        let auctionStateDoc = { status: 'WAITING', currentPlayer: null, rtmState: { active: false, phase: 'NONE' } };
        const deps = {
            Season: { findById: async () => seasonDoc },
            SeasonAuctionState: { findOne: () => ({ lean: async () => auctionStateDoc }) },
            SeasonTeam: { find: () => ({ lean: async () => [{ code: 'MI', remainingPurse: 120, totalPoints: 0, retainedPlayers: [] }] }) },
            SeasonPlayer: { find: () => ({ select: () => ({ lean: async () => [] }) }) }
        };

        await assert.rejects(
            () => transitionSeasonPhase(id2, SEASON_PHASES.SEASON_ENDED, { role: 'admin', userId: adminId }, {}, deps),
            { statusCode: 409 }
        );

        const r1 = await transitionSeasonPhase(id2, SEASON_PHASES.RETENTION_STARTED, { role: 'admin', userId: adminId }, {}, deps);
        assert.equal(r1.toPhase, 'RETENTION_STARTED');
        assert.equal(r1.toStatus, 'OPEN');

        await assert.rejects(
            () => transitionSeasonPhase(id2, SEASON_PHASES.RETENTION_ENDED, { role: 'admin', userId: adminId }, {}, deps),
            /must be locked/
        );

        seasonDoc.retentionLocked = true;
        await transitionSeasonPhase(id2, SEASON_PHASES.RETENTION_ENDED, { role: 'admin', userId: adminId }, {}, deps);
        const r3 = await transitionSeasonPhase(id2, SEASON_PHASES.AUCTION_STARTED, { role: 'admin', userId: adminId }, {}, deps);
        assert.equal(r3.toStatus, 'ACTIVE');

        auctionStateDoc.rtmState = { active: true, phase: 'AWAITING_FORMER_DECISION_1' };
        await assert.rejects(
            () => transitionSeasonPhase(id2, SEASON_PHASES.AUCTION_ENDED, { role: 'admin', userId: adminId }, {}, deps),
            /RTM decision is pending/
        );

        auctionStateDoc.rtmState = { active: false, phase: 'NONE' };
        await transitionSeasonPhase(id2, SEASON_PHASES.AUCTION_ENDED, { role: 'admin', userId: adminId }, {}, deps);
        const r4 = await transitionSeasonPhase(id2, SEASON_PHASES.TOURNAMENT_UPCOMING, { role: 'admin', userId: adminId }, {}, deps);
        assert.equal(r4.toStatus, 'RUNNING');
    });
});

describe('3. End Season Validation, Closure & Read-Only Enforcement', () => {
    test('blocks End Season on pending RTM, unresolved auction, or unfinalized week, then closes cleanly', async () => {
        const parentId = new mongoose.Types.ObjectId();
        const id2 = new mongoose.Types.ObjectId();
        const adminId = new mongoose.Types.ObjectId();
        const seasonDoc = makeDoc({
            _id: id2,
            tournamentId: parentId,
            seasonName: 'IPL S2',
            seasonNumber: 2,
            status: 'RUNNING',
            seasonPhase: 'TOURNAMENT_COMPLETED',
            retentionLocked: true,
            retentionConfig: { maxRetentions: 3, baseRtmCards: 2 },
            weekData: [{ week: 1, startTime: new Date(), isFinalized: false }],
            phaseHistory: [],
            auditLog: []
        });

        let auctionDoc = { status: 'ACTIVE', currentPlayer: new mongoose.Types.ObjectId(), rtmState: { active: true, phase: 'AWAITING_HIGHEST_BIDDER_COUNTER' } };
        const teams = [{ code: 'MI', remainingPurse: 100, totalPoints: 250 }];
        const players = [{ status: 'SOLD', points: { total: 120 } }];

        const deps = {
            Season: { findById: async () => seasonDoc },
            SeasonAuctionState: { findOne: () => ({ lean: async () => auctionDoc }) },
            SeasonTeam: { find: () => ({ lean: async () => teams }) },
            SeasonPlayer: { find: () => ({ select: () => ({ lean: async () => players }) }) }
        };

        const blocked = await validateClosureReadiness(seasonDoc, deps);
        assert.equal(blocked.ready, false);
        assert.ok(blocked.blockers.some(b => b.includes('active auction')));
        assert.ok(blocked.blockers.some(b => b.includes('Pending RTM')));
        assert.ok(blocked.blockers.some(b => b.includes('Unfinalized week')));

        await assert.rejects(() => endSeasonWorkflow(id2, { role: 'admin', userId: adminId }, {}, deps), { statusCode: 409 });

        auctionDoc = { status: 'WAITING', currentPlayer: null, rtmState: { active: false, phase: 'NONE' } };
        seasonDoc.weekData[0].isFinalized = true;

        const closed = await endSeasonWorkflow(id2, { role: 'admin', userId: adminId }, { reason: 'IPL S2 Complete' }, deps);
        assert.equal(closed.season.seasonPhase, 'SEASON_ENDED');
        assert.equal(closed.season.status, 'CLOSED');
        assert.ok(closed.season.endedAt instanceof Date);
        assert.equal(String(closed.season.endedBy), String(adminId));
        assert.equal(teams.length, 1);
        assert.equal(players.length, 1);

        for (const op of [
            TOURNAMENT_OPERATIONS.AUCTION_BID,
            TOURNAMENT_OPERATIONS.RTM,
            TOURNAMENT_OPERATIONS.TRADE,
            TOURNAMENT_OPERATIONS.PLAYING_XI,
            TOURNAMENT_OPERATIONS.WEEK_MANAGE,
            TOURNAMENT_OPERATIONS.TEAM_ASSIGNMENT,
            TOURNAMENT_OPERATIONS.RETENTION_CONFIG,
            TOURNAMENT_OPERATIONS.RETENTION_SELECT,
            TOURNAMENT_OPERATIONS.DELETE_TOURNAMENT
        ]) {
            assert.throws(
                () => assertTournamentWritable(closed.season, op, { userRole: 'team' }),
                TournamentPolicyError
            );
        }
        assert.doesNotThrow(() => assertTournamentWritable(closed.season, TOURNAMENT_OPERATIONS.READ, { userRole: 'team' }));

        // Default legacy Season 1 cannot be deleted even by admin
        assert.throws(
            () => assertTournamentWritable({ isDefaultLegacy: true, usesLegacyCollections: true, seasonNumber: 1, status: 'OPEN' }, TOURNAMENT_OPERATIONS.DELETE_TOURNAMENT, { userRole: 'admin' }),
            TournamentPolicyError
        );
    });
});

describe('4. Hierarchical User Selector (Tournament -> Season), Cross-Tournament Isolation & Ended Popup', () => {
    test('separates IPL and World Cup seasons, keeps Ended popup scoped to same parent tournament, and avoids team carry-over', async () => {
        const iplParentId = new mongoose.Types.ObjectId();
        const wcParentId = new mongoose.Types.ObjectId();
        const privParentId = new mongoose.Types.ObjectId();

        const iplS1Id = new mongoose.Types.ObjectId();
        const iplS2Id = new mongoose.Types.ObjectId();
        const wcS1Id = new mongoose.Types.ObjectId();
        const iplS3ClosedId = new mongoose.Types.ObjectId();

        const userA = { userId: new mongoose.Types.ObjectId(), role: 'user' };
        const userB = { userId: new mongoose.Types.ObjectId(), role: 'user' };

        const otherAllowedUserId = new mongoose.Types.ObjectId();
        const parents = [
            { _id: iplParentId, name: 'IPL Fantasy League', slug: 'ipl-fantasy-league', status: 'ACTIVE', isActive: true, createdAt: new Date() },
            { _id: wcParentId, name: 'World Cup Fantasy', slug: 'world-cup-fantasy', status: 'ACTIVE', isActive: true, createdAt: new Date() },
            { _id: privParentId, name: 'Private League', slug: 'private-league', status: 'ACTIVE', isActive: true, allowedUserIds: [otherAllowedUserId] }
        ];

        const seasons = [
            { _id: iplS1Id, tournamentId: iplParentId, seasonNumber: 1, seasonName: 'Season 1', status: 'CLOSED', seasonPhase: 'SEASON_ENDED', nextSeasonId: iplS2Id, endedAt: new Date() },
            { _id: iplS2Id, tournamentId: iplParentId, seasonNumber: 2, seasonName: 'Season 2', status: 'OPEN', seasonPhase: 'NOT_STARTED', previousSeasonId: iplS1Id, nextSeasonId: null },
            { _id: iplS3ClosedId, tournamentId: iplParentId, seasonNumber: 3, seasonName: 'Season 3 (Ended)', status: 'CLOSED', seasonPhase: 'SEASON_ENDED', previousSeasonId: null, nextSeasonId: null },
            { _id: wcS1Id, tournamentId: wcParentId, seasonNumber: 1, seasonName: 'World Cup S1', status: 'OPEN', seasonPhase: 'NOT_STARTED', previousSeasonId: null, nextSeasonId: null }
        ];

        const memberships = [
            { tournament: iplParentId, seasonId: iplS1Id, user: userA.userId, teamCode: 'MI' },
            { tournament: iplParentId, seasonId: iplS1Id, user: userB.userId, teamCode: 'CSK' },
            { tournament: iplParentId, seasonId: iplS3ClosedId, user: userA.userId, teamCode: 'MI' }
        ];

        const interactions = new Map();

        const MockTournament = {
            find: () => ({ sort: () => ({ lean: async () => parents }) }),
            findById: (id) => ({ lean: async () => parents.find(p => String(p._id) === String(id)) || null })
        };

        const MockSeason = {
            find: (q = {}) => ({
                sort: () => ({
                    lean: async () => q.tournamentId
                        ? seasons.filter(s => String(s.tournamentId) === String(q.tournamentId))
                        : seasons
                })
            }),
            findById: (id) => ({ lean: async () => seasons.find(s => String(s._id) === String(id)) || null }),
            findOne: (q = {}) => ({
                lean: async () => seasons.find(s =>
                    (!q.tournamentId || String(s.tournamentId) === String(q.tournamentId)) &&
                    (!q.previousSeasonId || String(s.previousSeasonId) === String(q.previousSeasonId))
                ) || null
            })
        };

        const MockTournamentUser = {
            find: (q) => ({
                lean: async () => memberships.filter(m =>
                    (!q.user || String(m.user) === String(q.user)) &&
                    (!q.tournament || String(m.tournament) === String(q.tournament))
                )
            }),
            findOne: (q) => ({
                lean: async () => memberships.find(m =>
                    (!q.seasonId || String(m.seasonId) === String(q.seasonId)) &&
                    (!q.user || String(m.user) === String(q.user))
                ) || null
            })
        };

        const MockInteraction = {
            find: (q) => ({
                lean: async () => Array.from(interactions.values()).filter(i =>
                    (!q.userId || String(i.userId) === String(q.userId)) &&
                    (!q.tournamentId || String(i.tournamentId) === String(q.tournamentId))
                )
            }),
            findOne: (q) => ({
                lean: async () => interactions.get(`${q.userId}:${q.seasonId}`) || null
            }),
            findOneAndUpdate: (q, update) => ({
                lean: async () => {
                    const key = `${q.userId}:${q.seasonId}`;
                    if (!interactions.has(key)) {
                        interactions.set(key, { ...update.$setOnInsert });
                    }
                    return interactions.get(key);
                }
            })
        };

        const deps = {
            Tournament: MockTournament,
            Season: MockSeason,
            TournamentUser: MockTournamentUser,
            SeasonUserInteraction: MockInteraction,
            skipMatchApi: true
        };

        // 1. Admin overview & detail show true Parent -> Child grouping
        const adminOverview = await getAdminParentTournamentsOverview({ ...deps, includeMatchStatus: false });
        assert.equal(adminOverview.tournaments.length, 3);
        const adminIpl = adminOverview.tournaments.find(t => t.name === 'IPL Fantasy League');
        assert.equal(adminIpl.seasonsCount, 3);
        const adminIplDetail = await getAdminParentTournamentDetail(iplParentId, { ...deps, includeMatchStatus: false });
        assert.equal(adminIplDetail.seasons.length, 3);
        assert.ok(!adminIplDetail.seasons.some(s => String(s._id) === String(wcS1Id)));

        // 2. User Step 1 sees IPL & World Cup parents, NOT Private League
        const step1 = await getAuthorizedParentTournamentsForUser(userA, deps);
        assert.equal(step1.tournaments.length, 2);
        assert.ok(!step1.tournaments.some(p => String(p._id) === String(privParentId)));

        // 3. User Step 2 under IPL shows ONLY IPL seasons; under World Cup shows ONLY World Cup seasons
        const step2Ipl = await getAuthorizedSeasonsUnderTournamentForUser(iplParentId, userA, deps);
        assert.equal(step2Ipl.seasons.length, 3);
        assert.ok(step2Ipl.seasons.every(s => String(s.tournamentId) === String(iplParentId)));

        const step2Wc = await getAuthorizedSeasonsUnderTournamentForUser(wcParentId, userA, deps);
        assert.equal(step2Wc.seasons.length, 1);
        assert.equal(String(step2Wc.seasons[0]._id), String(wcS1Id));

        // 4. Unauthorized user cannot inspect restricted tournament seasons
        await assert.rejects(
            () => getAuthorizedSeasonsUnderTournamentForUser(privParentId, userA, deps),
            { statusCode: 403 }
        );

        // 5. Offline user A & B both see first-time popup for ended IPL S1 -> nextSeason is IPL S2 (never WC S1)
        const entryA1 = await getSeasonEntryStatusForUser(iplS1Id, userA, deps);
        const entryB1 = await getSeasonEntryStatusForUser(iplS1Id, userB, deps);
        assert.equal(entryA1.shouldShowEndedPopup, true);
        assert.equal(entryB1.shouldShowEndedPopup, true);
        assert.equal(String(entryA1.nextSeason._id), String(iplS2Id));
        assert.equal(String(entryA1.parentTournament._id), String(iplParentId));

        // Concurrent submission for User A creates only 1 interaction and does NOT carry over team MI to S2
        const [p1, p2] = await Promise.all([
            recordSeasonEndedPromptAction(iplS1Id, 'ENTER_NEW_SEASON', userA, deps),
            recordSeasonEndedPromptAction(iplS1Id, 'ENTER_NEW_SEASON', userA, deps)
        ]);
        assert.equal(p1.interaction.selectedAction, 'ENTER_NEW_SEASON');
        assert.equal(p2.interaction.selectedAction, 'ENTER_NEW_SEASON');
        assert.equal(String(p1.nextSeason._id), String(iplS2Id));
        assert.equal(p1.nextSeasonHasTeam, false);

        const entryA1After = await getSeasonEntryStatusForUser(iplS1Id, userA, deps);
        assert.equal(entryA1After.shouldShowEndedPopup, false);

        // User B chooses VIEW_PREVIOUS_SEASON independently
        const pB = await recordSeasonEndedPromptAction(iplS1Id, 'VIEW_PREVIOUS_SEASON', userB, deps);
        assert.equal(pB.viewMode, 'READ_ONLY');

        // 6. Ended season with NO next season inside SAME parent rejects 409 (even though WC S1 is open in another tournament!)
        await assert.rejects(
            () => recordSeasonEndedPromptAction(iplS3ClosedId, 'ENTER_NEW_SEASON', userA, deps),
            { statusCode: 409 }
        );
        const entryA3 = await getSeasonEntryStatusForUser(iplS3ClosedId, userA, deps);
        assert.equal(entryA3.shouldShowEndedPopup, true);
    });
});

describe('5. Non-Destructive Idempotent Hierarchy Migration Planner', () => {
    test('maps legacy flat Tournament docs into Parent Tournaments + Child Seasons preserving IDs and idempotency', () => {
        const s1Id = new mongoose.Types.ObjectId();
        const s2Id = new mongoose.Types.ObjectId();
        const wcId = new mongoose.Types.ObjectId();

        const flatDocs = [
            {
                _id: s1Id,
                name: 'IPL Fantasy Season 1',
                season: 1,
                isDefaultLegacy: true,
                status: 'CLOSED',
                seasonPhase: 'SEASON_ENDED',
                nextTournamentId: s2Id,
                accessCode: 'IPL1',
                createdAt: new Date('2025-03-01')
            },
            {
                _id: s2Id,
                name: 'IPL Fantasy Season 2',
                season: 2,
                status: 'OPEN',
                seasonPhase: 'AUCTION_STARTED',
                previousTournamentId: s1Id,
                accessCode: 'IPL2',
                retentionConfig: { maxRetentions: 3, baseRtmCards: 2, pricingMode: 'PREDEFINED_SLOTS', predefinedSlotPrices: [16, 14, 12] },
                createdAt: new Date('2026-01-01')
            },
            {
                _id: wcId,
                name: 'World Cup Fantasy',
                season: 1,
                isDefaultLegacy: false,
                status: 'OPEN',
                seasonPhase: 'NOT_STARTED',
                accessCode: 'WC1',
                createdAt: new Date('2026-06-01')
            }
        ];

        const plan1 = planHierarchyMigration(flatDocs, [], []);
        assert.equal(plan1.parentInserts.length, 2);
        assert.equal(plan1.seasonInserts.length, 3);
        assert.equal(plan1.childBackfills.length, 3);

        const s1Plan = plan1.seasonInserts.find(s => String(s._id) === String(s1Id));
        const s2Plan = plan1.seasonInserts.find(s => String(s._id) === String(s2Id));
        const wcPlan = plan1.seasonInserts.find(s => String(s._id) === String(wcId));

        assert.ok(s1Plan && s2Plan && wcPlan);
        assert.equal(String(s1Plan.tournamentId), String(s2Plan.tournamentId));
        assert.notEqual(String(s1Plan.tournamentId), String(wcPlan.tournamentId));
        assert.equal(s1Plan.usesLegacyCollections, true);
        assert.equal(s2Plan.usesLegacyCollections, false);
        assert.equal(wcPlan.usesLegacyCollections, false);
        assert.equal(String(s1Plan.nextSeasonId), String(s2Id));
        assert.equal(String(s2Plan.previousSeasonId), String(s1Id));

        // Second run against already-migrated DB creates ZERO duplicates (idempotent!)
        const plan2 = planHierarchyMigration(
            flatDocs,
            plan1.parentInserts,
            plan1.seasonInserts
        );
        assert.equal(plan2.parentInserts.length, 0);
        assert.equal(plan2.seasonInserts.length, 0);
    });
});

describe('6. Express Hierarchical Routes, JWT Dual Context & Socket Scoping', () => {
    test('routes enforce admin RBAC, mint dual seasonId+tournamentId JWTs, and isolate Socket.IO rooms to season:${seasonId}', async () => {
        const parentId = new mongoose.Types.ObjectId();
        const s2Id = new mongoose.Types.ObjectId();
        const adminId = new mongoose.Types.ObjectId();
        const userId = new mongoose.Types.ObjectId();

        const parentDoc = makeDoc({
            _id: parentId,
            name: 'IPL Fantasy League',
            slug: 'ipl-fantasy-league',
            status: 'ACTIVE',
            isParentTournament: true,
            createdAt: new Date()
        });
        const seasonDoc = makeDoc({
            _id: s2Id,
            tournamentId: parentId,
            seasonName: 'Season 2',
            seasonNumber: 2,
            status: 'ACTIVE',
            seasonPhase: 'AUCTION_ENDED',
            retentionLocked: true,
            retentionConfig: { maxRetentions: 0, baseRtmCards: 0 },
            weekData: [],
            phaseHistory: [],
            auditLog: []
        });

        const origTournamentFind = Tournament.find;
        const origTournamentFindById = Tournament.findById;
        const origSeasonFind = Season.find;
        const origSeasonFindById = Season.findById;
        const origAuctionFind = SeasonAuctionState.findOne;
        const origTeamFind = SeasonTeam.find;
        const origPlayerFind = SeasonPlayer.find;
        const origTuitionFind = TournamentUser.find;
        const origTuitionFindOne = TournamentUser.findOne;
        const origInteractionFind = SeasonUserInteraction.find;
        const origInteractionFindOne = SeasonUserInteraction.findOne;
        const origUserFindById = User.findById;
        const origLegacyAuctionFind = AuctionState.findOne;
        const origLegacyTeamFind = Team.find;

        Tournament.find = () => ({ sort: () => ({ lean: async () => [parentDoc] }) });
        Tournament.findById = (id) => {
            const val = String(id) === String(parentId) ? parentDoc : null;
            return { lean: async () => val, select: () => val, then: (res) => res(val) };
        };
        Season.find = () => ({ sort: () => ({ lean: async () => [seasonDoc] }) });
        Season.findById = (id) => {
            const val = String(id) === String(s2Id) ? seasonDoc : null;
            return { lean: async () => val, select: () => val, then: (res) => res(val) };
        };
        SeasonAuctionState.findOne = () => ({ lean: async () => ({ status: 'WAITING', rtmState: { active: false, phase: 'NONE' } }), populate: async () => null });
        SeasonTeam.find = () => ({ lean: async () => [], then: (res) => res([]) });
        SeasonPlayer.find = () => ({ select: () => ({ lean: async () => [] }) });
        TournamentUser.find = () => ({ lean: async () => [{ tournament: parentId, seasonId: s2Id, user: userId, teamCode: 'MI' }] });
        TournamentUser.findOne = () => ({ lean: async () => ({ tournament: parentId, seasonId: s2Id, user: userId, teamCode: 'MI' }) });
        SeasonUserInteraction.find = () => ({ lean: async () => [] });
        SeasonUserInteraction.findOne = () => ({ lean: async () => null });
        User.findById = () => ({ select: () => ({ lean: async () => ({ username: 'player1', firebaseUid: 'fb-1' }) }) });
        AuctionState.findOne = () => ({ populate: async () => null });
        Team.find = async () => [];

        const emittedEvents = [];
        const app = express();
        app.use(express.json());
        app.use((req, res, next) => {
            req.io = {
                to: (room) => ({
                    emit: (event, payload) => emittedEvents.push({ room, event, payload })
                })
            };
            next();
        });
        app.use('/api/v2/auth', seasonManagementRoutes);
        app.get('/api/v2/auth/test-protect', protect, (req, res) => res.json({ user: req.user }));

        const server = app.listen(0);
        const base = `http://127.0.0.1:${server.address().port}`;
        const adminToken = jwt.sign({ userId: String(adminId), role: 'admin', teamCode: null }, process.env.JWT_SECRET);
        const userToken = jwt.sign({ userId: String(userId), role: 'user', teamCode: null }, process.env.JWT_SECRET);

        try {
            // Non-admin blocked from hierarchical admin routes
            const rUnauth = await fetch(`${base}/api/v2/auth/admin/parent-tournaments`, {
                headers: { Authorization: `Bearer ${userToken}` }
            });
            assert.equal(rUnauth.status, 403);

            // User Step 1 & Step 2 routes return Parent Tournaments and Child Seasons
            const rUserParents = await fetch(`${base}/api/v2/auth/user/tournaments?skipMatchApi=true`, {
                headers: { Authorization: `Bearer ${userToken}` }
            });
            assert.equal(rUserParents.status, 200);
            const parentsBody = await rUserParents.json();
            assert.equal(parentsBody.tournaments.length, 1);

            const rUserSeasons = await fetch(`${base}/api/v2/auth/user/tournaments/${parentId}/seasons?skipMatchApi=true`, {
                headers: { Authorization: `Bearer ${userToken}` }
            });
            assert.equal(rUserSeasons.status, 200);
            const seasonsBody = await rUserSeasons.json();
            assert.equal(seasonsBody.seasons.length, 1);

            // Admin can change phase and Socket.IO broadcasts ONLY to season:${s2Id}
            const rPhase = await fetch(`${base}/api/v2/auth/admin/seasons/${s2Id}/phase`, {
                method: 'PUT',
                headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ seasonPhase: 'TOURNAMENT_UPCOMING', reason: 'Auction finished' })
            });
            assert.equal(rPhase.status, 200);
            assert.equal(emittedEvents.length, 1);
            assert.equal(emittedEvents[0].room, `season:${s2Id}`);
            assert.equal(emittedEvents[0].event, 'season:phase_changed');
            assert.equal(String(emittedEvents[0].payload.seasonId), String(s2Id));
            assert.equal(String(emittedEvents[0].payload.tournamentId), String(parentId));

            // Close season and verify historical entry mints dual seasonId + tournamentId JWT preserved by protect
            seasonDoc.status = 'CLOSED';
            seasonDoc.seasonPhase = 'SEASON_ENDED';
            const rHist = await fetch(`${base}/api/v2/auth/seasons/${s2Id}/enter-historical`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${userToken}` }
            });
            assert.equal(rHist.status, 200);
            const histBody = await rHist.json();
            assert.equal(String(histBody.team.seasonId), String(s2Id));
            assert.equal(String(histBody.team.tournamentId), String(parentId));

            const rProtect = await fetch(`${base}/api/v2/auth/test-protect`, {
                headers: { Authorization: `Bearer ${histBody.token}` }
            });
            assert.equal(rProtect.status, 200);
            const protectBody = await rProtect.json();
            assert.equal(String(protectBody.user.seasonId), String(s2Id));
            assert.equal(String(protectBody.user.tournamentId), String(parentId));

            // Socket handler verifies season:join_admin_room allows admins only
            let connHandler = null;
            const joinedRooms = [];
            setupSocket({
                use: () => {},
                to: () => ({ emit: () => {} }),
                on: (ev, fn) => { if (ev === 'connection') connHandler = fn; }
            });
            const mockSocketUser = {
                id: 'sock-user',
                user: { role: 'team', teamCode: 'MI', seasonId: String(s2Id), tournamentId: String(parentId) },
                seasonId: String(s2Id),
                tournamentId: String(s2Id),
                tournamentRoom: `season:${s2Id}`,
                handlers: {},
                join: () => {},
                emit: () => {},
                on: (ev, fn) => { mockSocketUser.handlers[ev] = fn; }
            };
            await connHandler(mockSocketUser);
            mockSocketUser.handlers['season:join_admin_room'](String(s2Id));
            assert.equal(joinedRooms.length, 0);

            const mockSocketAdmin = {
                id: 'sock-admin',
                user: { role: 'admin' },
                tournamentRoom: 'tournament:season1',
                handlers: {},
                join: (r) => joinedRooms.push(r),
                emit: () => {},
                on: (ev, fn) => { mockSocketAdmin.handlers[ev] = fn; }
            };
            await connHandler(mockSocketAdmin);
            mockSocketAdmin.handlers['season:join_admin_room'](String(s2Id));
            assert.ok(joinedRooms.includes(`season:${s2Id}`));
        } finally {
            server.close();
            Tournament.find = origTournamentFind;
            Tournament.findById = origTournamentFindById;
            Season.find = origSeasonFind;
            Season.findById = origSeasonFindById;
            SeasonAuctionState.findOne = origAuctionFind;
            SeasonTeam.find = origTeamFind;
            SeasonPlayer.find = origPlayerFind;
            TournamentUser.find = origTuitionFind;
            TournamentUser.findOne = origTuitionFindOne;
            SeasonUserInteraction.find = origInteractionFind;
            SeasonUserInteraction.findOne = origInteractionFindOne;
            User.findById = origUserFindById;
            AuctionState.findOne = origLegacyAuctionFind;
            Team.find = origLegacyTeamFind;
        }
    });
});
