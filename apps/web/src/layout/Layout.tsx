import { useEffect, useState, type ReactNode } from 'react';
import { hasRootPowers, UserRole, type UserDto } from '@nexus/shared/browser';
import { Icons } from '../ui/icons';
import { useTheme } from './useTheme';

export type Tab = 'dashboard' | 'inventory' | 'requests' | 'loans' | 'history' | 'scrap' | 'employees' | 'offboarding' | 'revisions' | 'users' | 'activity';

interface LayoutProps {
  user: UserDto;
  onLogout: () => void;
  onChangePassword: () => void;
  children: ReactNode;
  activeTab: Tab;
  setActiveTab: (tab: Tab) => void;
}

type NavItem = { id: Tab; label: string; icon: typeof Icons.Laptop; visible: boolean };

export function BrandMark() {
  return (
    <span className="w-9 h-9 rounded-[10px] shrink-0 inline-flex items-center justify-center bg-accent text-white shadow-sm" aria-hidden="true">
      <Icons.Laptop className="w-[18px] h-[18px]" />
    </span>
  );
}

export function SunMoon({ isDark }: { isDark: boolean }) {
  return isDark ? (
    <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
    </svg>
  ) : (
    <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
    </svg>
  );
}

const Layout = ({ user, onLogout, onChangePassword, children, activeTab, setActiveTab }: LayoutProps) => {
  const isRoot = hasRootPowers(user.role);
  const isAdmin = user.role === UserRole.ADMIN || isRoot;
  const roleLabel = user.role === UserRole.SUPER_ADMIN ? 'Super Admin' : user.role === UserRole.ROOT ? 'Root admin' : 'Admin';
  const [isDark, setIsDark] = useTheme();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileMenuOpen]);

  const groups: { label: string; items: NavItem[] }[] = [
    { label: 'Overview', items: [{ id: 'dashboard', label: 'Dashboard', icon: Icons.Clipboard, visible: true }] },
    {
      label: 'Work',
      items: [
        { id: 'requests', label: 'Requests', icon: Icons.Clipboard, visible: isAdmin },
        { id: 'inventory', label: 'Devices', icon: Icons.Laptop, visible: isAdmin },
        { id: 'loans', label: 'On loan', icon: Icons.Clock, visible: isAdmin },
        { id: 'employees', label: 'Employees', icon: Icons.Users, visible: isAdmin },
        { id: 'offboarding', label: 'Offboarding', icon: Icons.Return, visible: isAdmin },
      ],
    },
    {
      label: 'Records',
      items: [
        { id: 'history', label: 'History', icon: Icons.History, visible: isAdmin },
        { id: 'scrap', label: 'Scrapped', icon: Icons.Trash, visible: isAdmin },
        { id: 'revisions', label: 'Edit approvals', icon: Icons.Edit, visible: isRoot },
        { id: 'users', label: 'Staff accounts', icon: Icons.Key, visible: isRoot },
        { id: 'activity', label: 'Activity log', icon: Icons.Eye, visible: isRoot },
      ],
    },
  ];

  const nav = (onPick?: () => void) => (
    <nav className="flex-1 overflow-y-auto px-3 py-4" aria-label="Main">
      {groups.map((g) => {
        const items = g.items.filter((i) => i.visible);
        if (!items.length) return null;
        return (
          <div key={g.label} className="mb-5 last:mb-0">
            <p className="px-3 mb-1.5 text-xs font-medium text-ink-3">{g.label}</p>
            <ul className="space-y-0.5">
              {items.map((item) => {
                const isActive = activeTab === item.id;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      data-testid={`nav-${item.id}`}
                      aria-current={isActive ? 'page' : undefined}
                      onClick={() => {
                        setActiveTab(item.id);
                        onPick?.();
                      }}
                      className={`w-full flex items-center gap-3 h-10 lg:h-9 px-3 rounded-lg text-sm text-left transition-colors duration-150 ${
                        isActive ? 'bg-accent-soft text-accent-text font-medium' : 'text-ink-2 hover:bg-subtle hover:text-ink'
                      }`}
                    >
                      <item.icon className={`w-[18px] h-[18px] shrink-0 ${isActive ? 'text-accent-text' : 'text-ink-3'}`} />
                      <span className="truncate">{item.label}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );

  const account = (onPick?: () => void) => (
    <div className="border-t border-line p-3 space-y-2">
      <button
        type="button"
        onClick={() => setIsDark((d) => !d)}
        aria-label="Toggle theme"
        className="w-full flex items-center gap-3 h-10 lg:h-9 px-3 rounded-lg text-sm text-ink-2 hover:bg-subtle hover:text-ink transition-colors duration-150"
      >
        <span className="w-[18px] flex justify-center text-ink-3">
          <SunMoon isDark={isDark} />
        </span>
        {isDark ? 'Light theme' : 'Dark theme'}
      </button>
      <div className="flex items-center gap-2 pl-3">
        <span className="w-8 h-8 shrink-0 rounded-full bg-slate-100 text-ink text-sm font-medium inline-flex items-center justify-center" aria-hidden="true">
          {user.name.charAt(0)}
        </span>
        <div className="flex-1 min-w-0 ml-1">
          <p className="text-sm font-medium text-ink truncate">{user.name}</p>
          <p className="text-xs text-ink-3 truncate">{roleLabel}</p>
        </div>
        <button
          type="button"
          onClick={() => {
            onChangePassword();
            onPick?.();
          }}
          aria-label="Change password"
          title="Change password"
          className="w-9 h-9 rounded-lg inline-flex items-center justify-center text-ink-3 hover:bg-subtle hover:text-ink transition-colors duration-150"
        >
          <Icons.Key className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => {
            onLogout();
            onPick?.();
          }}
          aria-label="Sign out"
          title="Sign out"
          className="w-9 h-9 rounded-lg inline-flex items-center justify-center text-ink-3 hover:bg-rose-50 hover:text-rose-600 transition-colors duration-150"
        >
          <Icons.LogOut className="w-4 h-4" />
        </button>
      </div>
    </div>
  );

  const brand = (
    <div className="flex items-center gap-3 min-w-0">
      <BrandMark />
      <div className="min-w-0">
        <p className="text-[15px] font-semibold text-ink leading-5 truncate">Nexus Inventory</p>
        <p className="text-xs text-ink-3 leading-4 truncate">IT asset management</p>
      </div>
    </div>
  );

  return (
    <div className="min-h-dvh lg:h-dvh lg:flex bg-canvas text-ink">
      {/* Desktop: a fixed sidebar with labels */}
      <aside className="hidden lg:flex w-64 shrink-0 flex-col border-r border-line bg-surface">
        <div className="h-16 shrink-0 flex items-center px-5 border-b border-line">{brand}</div>
        {nav()}
        {account()}
      </aside>

      {/* Phone and tablet: a top bar and a menu that slides in */}
      <header className="lg:hidden sticky top-0 z-40 h-14 flex items-center justify-between gap-3 px-4 sm:px-6 border-b border-line bg-surface">
        {brand}
        <button
          type="button"
          onClick={() => setMobileMenuOpen(true)}
          aria-label="Open menu"
          aria-expanded={mobileMenuOpen}
          className="w-11 h-11 -mr-2 rounded-lg inline-flex items-center justify-center text-ink-2 hover:bg-subtle"
        >
          <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
            <path d="M4 7h16M4 12h16M4 17h16" />
          </svg>
        </button>
      </header>

      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 bg-ink/40 animate-[fadeIn_0.15s_ease-out]" onClick={() => setMobileMenuOpen(false)} />
          <div className="absolute inset-y-0 left-0 w-[86%] max-w-[320px] flex flex-col bg-surface border-r border-line shadow-xl animate-[slideIn_0.22s_cubic-bezier(0.22,1,0.36,1)]">
            <div className="h-14 shrink-0 flex items-center justify-between gap-3 px-4 border-b border-line">
              {brand}
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close menu"
                className="w-11 h-11 -mr-2 rounded-lg inline-flex items-center justify-center text-ink-2 hover:bg-subtle"
              >
                <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
              </button>
            </div>
            {nav(() => setMobileMenuOpen(false))}
            {account(() => setMobileMenuOpen(false))}
          </div>
        </div>
      )}

      <main className="flex-1 min-w-0 lg:overflow-y-auto">
        <div className="mx-auto w-full max-w-[1440px] px-4 sm:px-6 lg:px-8 py-5 sm:py-6 lg:py-8">{children}</div>
      </main>
    </div>
  );
};

export default Layout;
