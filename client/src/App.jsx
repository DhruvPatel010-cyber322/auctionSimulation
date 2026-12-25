import React, { Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { SocketProvider } from './context/SocketContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import ErrorBoundary from './components/ErrorBoundary';
import RequireAuth from './components/RequireAuth';
import RequireAdmin from './components/RequireAdmin';
import RequireSeasonContext from './components/RequireSeasonContext';
import RouteFallback from './components/RouteFallback';
import NetworkStatusBanner from './components/NetworkStatusBanner';
import { lazyWithRetry } from './utils/lazyWithRetry';
import { resolveRootEntryDestination } from './utils/authRouting';

// Layouts & Entry Flows (code-split by portal so regular/admin/fantasy shells only download when entered)
const MainLayout = lazyWithRetry(() => import('./layouts/MainLayout'), 'MainLayout');
const FantasyLayout = lazyWithRetry(() => import('./layouts/FantasyLayout'), 'FantasyLayout');
const AdminLayout = lazyWithRetry(() => import('./components/admin/AdminLayout'), 'AdminLayout');

const EmailLoginPage = lazyWithRetry(() => import('./pages/EmailLoginPage'), 'EmailLoginPage');
const LoginPage = lazyWithRetry(() => import('./pages/LoginPage'), 'LoginPage');
const MainMenuPage = lazyWithRetry(() => import('./pages/MainMenuPage'), 'MainMenuPage');
const TournamentSelectPage = lazyWithRetry(() => import('./pages/TournamentSelectPage'), 'TournamentSelectPage');
const TournamentTeamSelector = lazyWithRetry(() => import('./pages/TournamentTeamSelector'), 'TournamentTeamSelector');

// User Portal Routes
const DashboardPage = lazyWithRetry(() => import('./pages/DashboardPage'), 'DashboardPage');
const AuctionPage = lazyWithRetry(() => import('./pages/AuctionPage'), 'AuctionPage');
const PlayerListPage = lazyWithRetry(() => import('./pages/PlayerListPage'), 'PlayerListPage');
const TeamsPage = lazyWithRetry(() => import('./pages/TeamsPage'), 'TeamsPage');
const RulesPage = lazyWithRetry(() => import('./pages/RulesPage'), 'RulesPage');
const SelectPlayingXI = lazyWithRetry(() => import('./pages/SelectPlayingXI'), 'SelectPlayingXI');
const PointsTablePage = lazyWithRetry(() => import('./pages/PointsTablePage'), 'PointsTablePage');
const TradePage = lazyWithRetry(() => import('./pages/TradePage'), 'TradePage');
const MatchCentrePage = lazyWithRetry(() => import('./pages/MatchCentrePage'), 'MatchCentrePage');
const ProfilePage = lazyWithRetry(() => import('./pages/ProfilePage'), 'ProfilePage');
const PlayerPointsPage = lazyWithRetry(() => import('./pages/PlayerPointsPage'), 'PlayerPointsPage');
const RetentionPage = lazyWithRetry(() => import('./pages/RetentionPage'), 'RetentionPage');

// Admin Management Routes
const AdminPage = lazyWithRetry(() => import('./pages/AdminPage'), 'AdminPage');
const AdminDashboardPage = lazyWithRetry(() => import('./pages/AdminDashboardPage'), 'AdminDashboardPage');
const AdminTournamentsPage = lazyWithRetry(() => import('./pages/AdminTournamentsPage'), 'AdminTournamentsPage');
const AdminTournamentSeasonsPage = lazyWithRetry(() => import('./pages/AdminTournamentSeasonsPage'), 'AdminTournamentSeasonsPage');
const ManageSeasonPage = lazyWithRetry(() => import('./pages/ManageSeasonPage'), 'ManageSeasonPage');
const UserManagementPage = lazyWithRetry(() => import('./pages/admin/UserManagementPage'), 'UserManagementPage');
const TeamManagementPage = lazyWithRetry(() => import('./pages/admin/TeamManagementPage'), 'TeamManagementPage');
const AuctionManagementPage = lazyWithRetry(() => import('./pages/admin/AuctionManagementPage'), 'AuctionManagementPage');
const GlobalPlayersPage = lazyWithRetry(() => import('./pages/admin/GlobalPlayersPage'), 'GlobalPlayersPage');
const RetentionRtmPage = lazyWithRetry(() => import('./pages/admin/RetentionRtmPage'), 'RetentionRtmPage');
const TradeMonitorPage = lazyWithRetry(() => import('./pages/admin/TradeMonitorPage'), 'TradeMonitorPage');
const PointsLeaderboardPage = lazyWithRetry(() => import('./pages/admin/PointsLeaderboardPage'), 'PointsLeaderboardPage');
const MatchSchedulePage = lazyWithRetry(() => import('./pages/admin/MatchSchedulePage'), 'MatchSchedulePage');
const ActivityLogsPage = lazyWithRetry(() => import('./pages/admin/ActivityLogsPage'), 'ActivityLogsPage');
const AdminSettingsPage = lazyWithRetry(() => import('./pages/admin/AdminSettingsPage'), 'AdminSettingsPage');

// Fantasy Module Routes (Dream11 — kept independent)
const FantasyMatchesPage = lazyWithRetry(() => import('./pages/FantasyMatchesPage'), 'FantasyMatchesPage');
const TeamBuilderPage = lazyWithRetry(() => import('./pages/TeamBuilderPage'), 'TeamBuilderPage');
const MyFantasyTeamsPage = lazyWithRetry(() => import('./pages/MyFantasyTeamsPage'), 'MyFantasyTeamsPage');
const LeaderboardPage = lazyWithRetry(() => import('./pages/LeaderboardPage'), 'LeaderboardPage');
const AllMyFantasyTeamsPage = lazyWithRetry(() => import('./pages/AllMyFantasyTeamsPage'), 'AllMyFantasyTeamsPage');
const LivePointsPage = lazyWithRetry(() => import('./pages/LivePointsPage'), 'LivePointsPage');

const RootRedirect = () => {
  const { user, loading, isAuthenticated } = useAuth();
  const destination = resolveRootEntryDestination({ loading, isAuthenticated, user });
  if (!destination) {
    return <RouteFallback label="Restoring session..." />;
  }
  return <Navigate to={destination} replace />;
};

const RouterScopedShell = ({ children }) => {
  const location = useLocation();
  return <ErrorBoundary resetKey={location.pathname}>{children}</ErrorBoundary>;
};

function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <Toaster
          position="top-right"
          gutter={8}
          containerStyle={{ top: 16, right: 16, zIndex: 9999 }}
          toastOptions={{
            duration: 4000,
            style: {
              borderRadius: '12px',
              fontSize: '13px',
              fontWeight: 600,
              boxShadow: '0 10px 25px -5px rgba(15, 23, 42, 0.12)'
            }
          }}
        />
        <NetworkStatusBanner />
        <BrowserRouter>
          <SocketProvider>
            <RouterScopedShell>
            <Suspense fallback={<RouteFallback />}>
              <Routes>
                <Route path="/" element={<RootRedirect />} />
                <Route path="/email-login" element={<EmailLoginPage />} />
                <Route path="/main-menu" element={<MainMenuPage />} />
                <Route path="/tournaments" element={<TournamentSelectPage />} />
                <Route path="/tournaments/:tournamentId/seasons" element={<TournamentSelectPage />} />
                <Route path="/tournaments/:id/teams" element={<TournamentTeamSelector />} />
                <Route path="/seasons/:id/teams" element={<TournamentTeamSelector />} />
                <Route path="/login" element={<LoginPage />} />

                <Route element={<RequireAdmin><AdminLayout /></RequireAdmin>}>
                  <Route path="/admin" element={<AdminDashboardPage />} />
                  <Route path="/admin/tournaments" element={<AdminTournamentsPage />} />
                  <Route path="/admin/tournaments/:id/seasons" element={<AdminTournamentSeasonsPage />} />
                  <Route path="/admin/seasons/:id" element={<ManageSeasonPage />} />
                  <Route path="/admin/tournaments/:id/season" element={<ManageSeasonPage />} />
                  <Route path="/admin/operations" element={<AdminPage />} />
                  <Route path="/admin/users" element={<UserManagementPage />} />
                  <Route path="/admin/teams" element={<TeamManagementPage />} />
                  <Route path="/admin/players" element={<GlobalPlayersPage />} />
                  <Route path="/admin/auction" element={<AuctionManagementPage />} />
                  <Route path="/admin/retention" element={<RetentionRtmPage />} />
                  <Route path="/admin/trades" element={<TradeMonitorPage />} />
                  <Route path="/admin/points" element={<PointsLeaderboardPage />} />
                  <Route path="/admin/schedule" element={<MatchSchedulePage />} />
                  <Route path="/admin/logs" element={<ActivityLogsPage />} />
                  <Route path="/admin/settings" element={<AdminSettingsPage />} />
                </Route>

                {/* Protected Routes */}
                <Route element={<RequireAuth />}>
                  <Route element={<RequireSeasonContext />}>
                    <Route element={<MainLayout />}>
                      <Route path="/dashboard" element={<DashboardPage />} />
                      <Route path="/auction" element={<AuctionPage />} />
                      <Route path="/players" element={<PlayerListPage />} />
                      <Route path="/teams" element={<TeamsPage />} />
                      <Route path="/trade" element={<TradePage />} />
                      <Route path="/rules" element={<RulesPage />} />
                      <Route path="/select-playing-xi" element={<SelectPlayingXI />} />
                      <Route path="/points-table" element={<PointsTablePage />} />
                      <Route path="/match-centre" element={<MatchCentrePage />} />
                      <Route path="/profile" element={<ProfilePage />} />
                      <Route path="/player-points" element={<PlayerPointsPage />} />
                      <Route path="/retention" element={<RetentionPage />} />
                    </Route>
                  </Route>

                  {/* Fantasy Routes (Dream11) */}
                  <Route path="/fantasy" element={<FantasyLayout />}>
                    <Route index element={<FantasyMatchesPage />} />
                    <Route path="match-centre" element={<MatchCentrePage />} />
                    <Route path="my-teams" element={<AllMyFantasyTeamsPage />} />
                    <Route path="live-points" element={<LivePointsPage />} />
                    <Route path=":matchId/team" element={<TeamBuilderPage />} />
                    <Route path=":matchId/my-teams" element={<MyFantasyTeamsPage />} />
                    <Route path=":matchId/leaderboard" element={<LeaderboardPage />} />
                  </Route>
                </Route>

                {/* Fallback */}
                <Route path="*" element={<div className="p-10 text-center"><h1>404 - Page Not Found</h1><a href="/login" className="text-blue-500">Go Home</a></div>} />
              </Routes>
            </Suspense>
            </RouterScopedShell>
          </SocketProvider>
        </BrowserRouter>
      </AuthProvider>
    </ErrorBoundary>
  );
}

export default App;
