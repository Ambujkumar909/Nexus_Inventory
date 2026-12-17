import { lazy, Suspense, useCallback, useState, type ReactNode } from 'react';
import { type RequestRow } from '@nexus/shared/browser';
import Layout, { BrandMark, type Tab } from './layout/Layout';
import { AuthScreen } from './pages/AuthScreen';
import { ChangePassword } from './pages/ChangePassword';
import { EmployeePortal } from './pages/EmployeePortal';
import { Home } from './pages/Home';
import { ResetPassword } from './pages/ResetPassword';
import { goHash, useHashRoute } from './state/useHash';
import { LiveProvider } from './state/live';
import { useSession } from './state/session';
import { LoadingBar } from './ui/bits';
import { Icons } from './ui/icons';
import { primaryButton } from './ui/styles';

// Each admin page is its own chunk; the charts library loads only with the dashboard.
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Inventory = lazy(() => import('./pages/inventory/Inventory'));
const Queue = lazy(() => import('./pages/Queue'));
const Loans = lazy(() => import('./pages/Loans'));
const History = lazy(() => import('./pages/History'));
const Scrap = lazy(() => import('./pages/Scrap'));
const Revisions = lazy(() => import('./pages/Revisions'));
const Users = lazy(() => import('./pages/Users'));
const Employees = lazy(() => import('./pages/Employees'));
const Offboarding = lazy(() => import('./pages/Offboarding'));
const Activity = lazy(() => import('./pages/Activity'));

function FullScreen({ children }: { children: ReactNode }) {
  return <div className="min-h-dvh flex flex-col items-center justify-center bg-canvas p-6 text-center">{children}</div>;
}

function SignedIn() {
  const { user, isRoot, signOut, endSession } = useSession();
  const [tab, setTab] = useState<Tab>('dashboard');
  const [assigning, setAssigning] = useState<RequestRow | null>(null);
  const [changingPassword, setChangingPassword] = useState(false);
  const onSignedOut = useCallback((reason: string) => endSession(reason), [endSession]);

  if (!user) return null;
  // A Root-only page is never shown to an Admin, even if the tab was set earlier.
  const current: Tab = !isRoot && (tab === 'revisions' || tab === 'users' || tab === 'activity') ? 'dashboard' : tab;

  const goTab = (t: Tab) => {
    // Leaving the registry ends an assignment in progress (issue M2).
    if (t !== 'inventory') setAssigning(null);
    setTab(t);
  };

  return (
    <LiveProvider onSignedOut={onSignedOut}>
      <Layout user={user} activeTab={current} setActiveTab={goTab} onLogout={() => void signOut()} onChangePassword={() => setChangingPassword(true)}>
        <Suspense fallback={<LoadingBar show />}>
          {current === 'dashboard' && <Dashboard />}
          {current === 'inventory' && (
            <Inventory
              assigning={assigning}
              onAssigned={() => {
                setAssigning(null);
                setTab('requests');
              }}
              onCancelAssign={() => {
                setAssigning(null);
                setTab('requests');
              }}
            />
          )}
          {current === 'requests' && (
            <Queue
              onAssign={(r) => {
                setAssigning(r);
                setTab('inventory');
              }}
            />
          )}
          {current === 'loans' && <Loans />}
          {current === 'history' && <History />}
          {current === 'scrap' && <Scrap />}
          {current === 'revisions' && isRoot && <Revisions />}
          {current === 'employees' && <Employees />}
          {current === 'offboarding' && <Offboarding />}
          {current === 'users' && isRoot && <Users />}
          {current === 'activity' && isRoot && <Activity />}
        </Suspense>
      </Layout>
      {changingPassword && <ChangePassword onClose={() => setChangingPassword(false)} />}
    </LiveProvider>
  );
}

export default function App() {
  const { user, checking, bootError, retry, notice } = useSession();
  const route = useHashRoute();

  // Links from emails open these screens whoever is signed in; the secret is in the fragment.
  if (route.path === '/reset-password') return <ResetPassword token={route.params.get('token') ?? ''} />;
  if (route.path === '/employee') return <EmployeePortal token={route.params.get('token')} />;

  if (checking) {
    return (
      <FullScreen>
        <BrandMark />
        <p className="mt-4 text-sm text-ink-3">Loading</p>
      </FullScreen>
    );
  }
  if (bootError) {
    return (
      <FullScreen>
        <div className="max-w-md w-full bg-surface p-6 sm:p-8 rounded-2xl border border-line shadow-lg" role="alert">
          <Icons.Alert className="w-8 h-8 text-rose-600 mx-auto mb-4" />
          <h2 className="text-lg font-semibold text-ink mb-2">Can't reach the server</h2>
          <p className="text-sm text-ink-2 mb-6">{bootError}</p>
          <button type="button" onClick={retry} className={primaryButton}>
            Try again
          </button>
        </div>
      </FullScreen>
    );
  }
  // The sign-in page opens for signed-in staff too (the Employee tab); after a session ends it shows the notice (issue M8).
  if (route.path === '/sign-in' || (!user && notice)) {
    return (
      <AuthScreen
        // A staff session that ended opens on the Staff tab, where they signed in.
        initialTab={route.params.get('as') === 'staff' || route.path !== '/sign-in' ? 'staff' : 'employee'}
        onClose={() => goHash('')}
      />
    );
  }
  if (user) return <SignedIn />;
  return <Home />;
}
