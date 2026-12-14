import { lazy, Suspense, useCallback, useState, type ReactNode } from 'react';
import { type RequestRow } from '@nexus/shared/browser';
import Layout, { type Tab } from './layout/Layout';
import { AuthScreen } from './pages/AuthScreen';
import { ChangePassword } from './pages/ChangePassword';
import { EmployeePortal } from './pages/EmployeePortal';
import { PublicPortal } from './pages/PublicPortal';
import { ResetPassword } from './pages/ResetPassword';
import { useHashRoute } from './state/useHash';
import { LiveProvider } from './state/live';
import { useSession } from './state/session';
import { LoadingBar } from './ui/bits';
import { Icons } from './ui/icons';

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
  return <div className="min-h-screen flex flex-col items-center justify-center bg-[#FDFBF7] p-8 text-center">{children}</div>;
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
  const [showAuth, setShowAuth] = useState(false);
  const route = useHashRoute();

  // Links from emails open these screens whoever is signed in; the secret is in the fragment.
  if (route.path === '/reset-password') return <ResetPassword token={route.params.get('token') ?? ''} />;
  if (route.path === '/employee') return <EmployeePortal token={route.params.get('token')} />;

  if (checking) {
    return (
      <FullScreen>
        <Icons.History className="w-12 h-12 animate-spin text-slate-900 mb-6" />
        <p className="text-[10px] font-black uppercase tracking-[0.4em] text-slate-400">Loading Nexus</p>
      </FullScreen>
    );
  }
  if (bootError) {
    return (
      <FullScreen>
        <div className="max-w-xl w-full bg-white p-12 rounded-[48px] border-2 border-dashed border-rose-200 shadow-xl" role="alert">
          <Icons.Alert className="w-10 h-10 text-rose-500 mx-auto mb-6" />
          <h2 className="text-2xl font-black text-slate-900 mb-3">Can't reach the server</h2>
          <p className="text-sm text-slate-500 mb-6">{bootError}</p>
          <button type="button" onClick={retry} className="px-8 py-3 bg-[#2C2C2C] text-white rounded-2xl text-xs font-black uppercase tracking-widest">
            Try again
          </button>
        </div>
      </FullScreen>
    );
  }
  if (user) return <SignedIn />;
  // After a session ends, go straight to the sign-in screen with the notice (issue M8).
  if (showAuth || notice) return <AuthScreen onClose={() => setShowAuth(false)} />;
  return <PublicPortal onAdmin={() => setShowAuth(true)} />;
}
