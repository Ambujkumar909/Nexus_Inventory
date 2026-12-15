import { useState, type ReactNode } from 'react';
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

const Layout = ({ user, onLogout, onChangePassword, children, activeTab, setActiveTab }: LayoutProps) => {
  const isRoot = hasRootPowers(user.role);
  const isAdmin = user.role === UserRole.ADMIN || isRoot;
  const [isDark, setIsDark] = useTheme();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const navItems: { id: Tab; label: string; icon: typeof Icons.Laptop; visible: boolean }[] = [
    { id: 'dashboard', label: 'Dashboard', icon: Icons.Clipboard, visible: true },
    { id: 'inventory', label: 'Asset Hub', icon: Icons.Laptop, visible: isAdmin },
    { id: 'requests', label: 'Deployment Queue', icon: Icons.Clipboard, visible: isAdmin },
    { id: 'loans', label: 'Active Loans', icon: Icons.History, visible: isAdmin },
    { id: 'history', label: 'History Ledger', icon: Icons.History, visible: isAdmin },
    { id: 'scrap', label: 'Scrap Ledger', icon: Icons.Trash, visible: isAdmin },
    { id: 'employees', label: 'Employees', icon: Icons.Users, visible: isAdmin },
    { id: 'offboarding', label: 'Offboarding', icon: Icons.Return, visible: isAdmin },
    { id: 'revisions', label: 'Revision Queue', icon: Icons.History, visible: isRoot },
    { id: 'users', label: 'Identity Access', icon: Icons.Key, visible: isRoot },
    { id: 'activity', label: 'Audit Log', icon: Icons.Eye, visible: isRoot },
  ];

  const rootBg = isDark
    ? 'bg-[radial-gradient(ellipse_120%_120%_at_top_left,_#4338ca_0%,_#1e1b4b_28%,_#0b1220_60%,_#000000_100%)] text-slate-200'
    : 'bg-[#FDFBF7] text-slate-800';

  const sidebarBg = isDark
    ? 'bg-slate-950/70 backdrop-blur-xl border-slate-800/60'
    : 'bg-white border-[#EAE3D5]';

  const headerBorder = isDark ? 'border-slate-800/60' : 'border-[#EAE3D5]';

  const footerBg = isDark
    ? 'border-slate-800/60 bg-slate-950/40'
    : 'border-[#EAE3D5] bg-[#FDFBF7]/60';

  const subtleText = isDark ? 'text-slate-500' : 'text-slate-400';

  return (
    <div className={`h-screen w-screen flex overflow-hidden relative ${rootBg}`}>

      {/* Hidden SVG gradient defs — referenced by chart fills in dark mode */}
      <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true">
        <defs>
          <linearGradient id="nexusBarGradient" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#a5b4fc" stopOpacity="0.95" />
            <stop offset="55%" stopColor="#6366f1" stopOpacity="0.85" />
            <stop offset="100%" stopColor="#312e81" stopOpacity="0.7" />
          </linearGradient>
          <linearGradient id="nexusBarEmerald" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#6ee7b7" stopOpacity="0.95" />
            <stop offset="60%" stopColor="#10b981" stopOpacity="0.85" />
            <stop offset="100%" stopColor="#064e3b" stopOpacity="0.7" />
          </linearGradient>
          <linearGradient id="nexusBarRose" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#fda4af" stopOpacity="0.95" />
            <stop offset="60%" stopColor="#f43f5e" stopOpacity="0.85" />
            <stop offset="100%" stopColor="#881337" stopOpacity="0.7" />
          </linearGradient>
          {/* Multi-color palette for varied bars in dark mode */}
          <linearGradient id="nexusBarPurple" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#d8b4fe" stopOpacity="0.95" />
            <stop offset="60%" stopColor="#a855f7" stopOpacity="0.85" />
            <stop offset="100%" stopColor="#581c87" stopOpacity="0.7" />
          </linearGradient>
          <linearGradient id="nexusBarCyan" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#a5f3fc" stopOpacity="0.95" />
            <stop offset="60%" stopColor="#06b6d4" stopOpacity="0.85" />
            <stop offset="100%" stopColor="#164e63" stopOpacity="0.7" />
          </linearGradient>
          <linearGradient id="nexusBarAmber" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#fde68a" stopOpacity="0.95" />
            <stop offset="60%" stopColor="#f59e0b" stopOpacity="0.85" />
            <stop offset="100%" stopColor="#78350f" stopOpacity="0.7" />
          </linearGradient>
          <linearGradient id="nexusBarPink" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#fbcfe8" stopOpacity="0.95" />
            <stop offset="60%" stopColor="#ec4899" stopOpacity="0.85" />
            <stop offset="100%" stopColor="#831843" stopOpacity="0.7" />
          </linearGradient>
          <linearGradient id="nexusBarTeal" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#99f6e4" stopOpacity="0.95" />
            <stop offset="60%" stopColor="#14b8a6" stopOpacity="0.85" />
            <stop offset="100%" stopColor="#134e4a" stopOpacity="0.7" />
          </linearGradient>
        </defs>
      </svg>

      {/* Dulling overlay for gradient (dark mode) — lighter so gradient stays vivid */}
      {isDark && (
        <div className="pointer-events-none absolute inset-0 bg-black/10 z-0" />
      )}

      {/* Spacer to reserve rail width in flow — desktop only */}
      <div className="hidden md:block w-20 shrink-0" />

      {/* ================= SIDEBAR (sliding/hover) — DESKTOP ONLY ================= */}
      <aside className={`group absolute top-0 bottom-0 left-0 w-20 hover:w-72 focus-within:w-72 ${sidebarBg} border-r hidden md:flex flex-col z-50 overflow-hidden transition-[width] duration-300 ease-in-out hover:shadow-2xl focus-within:shadow-2xl`}>

        {/* Header — icon slot 80px (centers identically with nav + footer) */}
        <div className={`flex items-center border-b shrink-0 h-[88px] ${headerBorder}`}>
          <div className="w-20 flex items-center justify-center shrink-0">
            <div className="bg-[#2C2C2C] p-2.5 rounded-2xl text-white shadow">
              <Icons.Laptop className="w-6 h-6" />
            </div>
          </div>
          <div className="hidden group-hover:block group-focus-within:block whitespace-nowrap pr-4">
            <h1 className="text-xl font-extrabold tracking-tight">
              Nexus Asset
            </h1>
            <p className={`text-[10px] font-bold uppercase tracking-[0.2em] ${subtleText}`}>
              Enterprise ERP
            </p>
          </div>
        </div>

        {/* NAV — SCROLLABLE */}
        <nav className="flex-1 overflow-y-auto overflow-x-hidden py-4 space-y-1">
          {navItems.filter(i => i.visible).map(item => {
            const isActive = activeTab === item.id;
            const activeCls = isDark
              ? 'bg-white/5 text-white font-semibold'
              : 'bg-[#F9F6F0] text-[#2C2C2C] font-semibold';
            const idleCls = isDark
              ? 'text-slate-500 hover:bg-white/5 hover:text-slate-200'
              : 'text-slate-400 hover:bg-slate-50 hover:text-slate-600';
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`nav-${item.id}`}
                title={item.label}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center h-12 transition-colors duration-200 relative ${isActive ? activeCls : idleCls}`}
              >
                {/* Active indicator bar (left edge) */}
                {isActive && (
                  <span className={`absolute left-0 top-2 bottom-2 w-1 rounded-r-full ${isDark ? 'bg-white' : 'bg-[#2C2C2C]'}`} />
                )}
                {/* Icon slot — same w-20 as header/footer */}
                <div className="w-20 flex items-center justify-center shrink-0">
                  <item.icon
                    className={`w-5 h-5 ${
                      isActive
                        ? (isDark ? 'text-white' : 'text-[#2C2C2C]')
                        : (isDark ? 'text-slate-500' : 'text-slate-300')
                    }`}
                  />
                </div>
                <span className="text-sm whitespace-nowrap hidden group-hover:inline group-focus-within:inline">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* FOOTER — icon slot 80px */}
        <div className={`flex items-center border-t shrink-0 h-[88px] ${footerBg}`}>
          <div className="w-20 flex items-center justify-center shrink-0">
            <div className="w-10 h-10 rounded-2xl bg-[#2C2C2C] flex items-center justify-center text-white font-bold text-xs">
              {user.name.charAt(0)}
            </div>
          </div>
          <div className="hidden group-hover:flex group-focus-within:flex flex-1 items-center gap-2 pr-4 min-w-0">
            <div className="flex-1 overflow-hidden whitespace-nowrap">
              <p className="text-xs font-bold truncate">{user.name}</p>
              <p className={`text-[10px] font-bold uppercase tracking-wider ${subtleText}`}>
                {user.role}
              </p>
            </div>
            <button
              type="button"
              onClick={onChangePassword}
              aria-label="Change password"
              title="Change password"
              className={`p-2 hover:text-slate-900 ${isDark ? 'text-slate-500 hover:text-white' : 'text-slate-300'}`}
            >
              <Icons.Key className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={onLogout}
              aria-label="Sign out"
              title="Sign out"
              className={`p-2 hover:text-rose-500 ${isDark ? 'text-slate-500' : 'text-slate-300'}`}
            >
              <Icons.LogOut className="w-5 h-5" />
            </button>
          </div>
        </div>
      </aside>

      {/* ================= DESKTOP THEME TOGGLE (top-right) ================= */}
      <button
        onClick={() => setIsDark(d => !d)}
        aria-label="Toggle theme"
        className={`hidden md:flex absolute top-3 right-3 z-50 w-7 h-7 rounded-full items-center justify-center shadow border transition-all duration-300 ${
          isDark
            ? 'bg-slate-900/70 backdrop-blur border-slate-700 text-amber-300 hover:bg-slate-800/80'
            : 'bg-white border-[#EAE3D5] text-slate-700 hover:bg-slate-50'
        }`}
      >
        {isDark ? (
          <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
          </svg>
        ) : (
          <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
          </svg>
        )}
      </button>

      {/* ================= MOBILE TOP BAR + HAMBURGER ================= */}
      <div className={`md:hidden fixed top-0 left-0 right-0 z-40 flex items-center justify-between px-4 h-14 border-b ${isDark ? 'bg-slate-950/85 backdrop-blur-xl border-slate-800/60' : 'bg-white/90 backdrop-blur-xl border-[#EAE3D5]'}`}>
        <div className="flex items-center gap-3">
          <div className="bg-[#2C2C2C] p-2 rounded-xl text-white shadow">
            <Icons.Laptop className="w-4 h-4" />
          </div>
          <div>
            <h1 className="text-sm font-extrabold tracking-tight leading-none">Nexus Asset</h1>
            <p className={`text-[8px] font-bold uppercase tracking-[0.2em] mt-0.5 ${subtleText}`}>Enterprise ERP</p>
          </div>
        </div>
        <button
          onClick={() => setMobileMenuOpen(true)}
          aria-label="Open menu"
          className={`w-10 h-10 rounded-xl flex items-center justify-center border ${isDark ? 'bg-slate-900/70 border-slate-700 text-slate-200' : 'bg-white border-[#EAE3D5] text-slate-700'}`}
        >
          <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="3" y1="6" x2="21" y2="6" />
            <line x1="3" y1="12" x2="21" y2="12" />
            <line x1="3" y1="18" x2="21" y2="18" />
          </svg>
        </button>
      </div>

      {/* ================= MOBILE DRAWER ================= */}
      {mobileMenuOpen && (
        <div className="md:hidden fixed top-0 left-0 right-0 bottom-0 z-[60]" role="dialog" aria-modal="true">
          {/* Backdrop */}
          <div
            className="absolute top-0 left-0 right-0 bottom-0 bg-black/60 backdrop-blur-sm"
            onClick={() => setMobileMenuOpen(false)}
          />
          {/* Panel */}
          <div className={`absolute top-0 right-0 bottom-0 w-[82%] max-w-[340px] flex flex-col shadow-2xl ${isDark ? 'bg-slate-950 border-l border-slate-800/60 text-slate-200' : 'bg-white border-l border-[#EAE3D5] text-slate-800'} animate-[slideIn_0.25s_ease-out]`}>
            {/* Drawer header */}
            <div className={`flex items-center justify-between px-5 py-4 border-b ${headerBorder}`}>
              <div className="flex items-center gap-3">
                <div className="bg-[#2C2C2C] p-2 rounded-xl text-white shadow">
                  <Icons.Laptop className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-base font-extrabold tracking-tight leading-none">Menu</h2>
                  <p className={`text-[9px] font-bold uppercase tracking-[0.2em] mt-1 ${subtleText}`}>Navigation</p>
                </div>
              </div>
              <button
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close menu"
                className={`w-9 h-9 rounded-xl flex items-center justify-center ${isDark ? 'text-slate-400 hover:bg-slate-800' : 'text-slate-500 hover:bg-slate-100'}`}
              >
                <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>

            {/* Nav items */}
            <nav className="flex-1 overflow-y-auto p-3 space-y-1">
              {navItems.filter(i => i.visible).map(item => {
                const isActive = activeTab === item.id;
                const activeCls = isDark
                  ? 'bg-white/10 text-white font-semibold'
                  : 'bg-[#F9F6F0] text-[#2C2C2C] font-semibold';
                const idleCls = isDark
                  ? 'text-slate-400 hover:bg-white/5'
                  : 'text-slate-500 hover:bg-slate-50';
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`nav-${item.id}`}
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => { setActiveTab(item.id); setMobileMenuOpen(false); }}
                    className={`w-full flex items-center gap-3 px-4 py-3.5 rounded-2xl transition-colors text-left ${isActive ? activeCls : idleCls}`}
                  >
                    <item.icon className={`w-5 h-5 shrink-0 ${isActive ? (isDark ? 'text-white' : 'text-[#2C2C2C]') : ''}`} />
                    <span className="text-sm flex-1">{item.label}</span>
                    {/* active state already shown via background + bold text; no dot needed */}
                  </button>
                );
              })}
            </nav>

            {/* Theme toggle row */}
            <div className={`px-3 py-3 border-t ${headerBorder}`}>
              <button
                onClick={() => setIsDark(d => !d)}
                className={`w-full flex items-center justify-between gap-3 px-4 py-3 rounded-2xl border transition-all ${isDark ? 'bg-slate-900/80 border-slate-800 text-white hover:bg-slate-900' : 'bg-[#F8F5EE] border-[#EAE3D5] text-slate-800 hover:bg-[#F4EFE4]'}`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${isDark ? 'bg-amber-400/10 text-amber-300' : 'bg-white text-slate-700 border border-[#EAE3D5]'}`}>
                    {isDark ? (
                      <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <circle cx="12" cy="12" r="4" />
                        <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
                      </svg>
                    ) : (
                      <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                      </svg>
                    )}
                  </div>
                  <div className="min-w-0 text-left">
                    <p className="text-[13px] font-black tracking-tight">{isDark ? 'Light Mode' : 'Dark Mode'}</p>
                    <p className={`text-[9px] font-bold uppercase tracking-[0.18em] ${subtleText}`}>Theme</p>
                  </div>
                </div>
                <div className={`w-6 h-3 rounded-full flex items-center px-[2px] transition-colors shrink-0 ${isDark ? 'bg-indigo-500 justify-end' : 'bg-slate-300 justify-start'}`}>
                  <span className="w-2 h-2 rounded-full bg-white shadow-sm transition-all" />
                </div>
              </button>
            </div>

            {/* User + logout */}
            <div className={`px-3 py-3 border-t ${headerBorder}`}>
              <div className={`flex items-center gap-3 px-4 py-3 rounded-2xl ${isDark ? 'bg-white/5' : 'bg-slate-50'}`}>
                <div className="w-10 h-10 rounded-2xl bg-[#2C2C2C] flex items-center justify-center text-white font-bold text-xs shrink-0">
                  {user.name.charAt(0)}
                </div>
                <div className="flex-1 overflow-hidden">
                  <p className="text-xs font-bold truncate">{user.name}</p>
                  <p className={`text-[10px] font-bold uppercase tracking-wider ${subtleText}`}>{user.role}</p>
                </div>
                <button
                  type="button"
                  onClick={() => { onChangePassword(); setMobileMenuOpen(false); }}
                  aria-label="Change password"
                  className={`p-2 rounded-lg ${isDark ? 'text-slate-400' : 'text-slate-500'}`}
                >
                  <Icons.Key className="w-5 h-5" />
                </button>
                <button
                  type="button"
                  onClick={() => { onLogout(); setMobileMenuOpen(false); }}
                  aria-label="Log out"
                  className={`p-2 rounded-lg hover:text-rose-500 ${isDark ? 'text-slate-400' : 'text-slate-500'}`}
                >
                  <Icons.LogOut className="w-5 h-5" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= MAIN CONTENT ================= */}
      <main className="flex-1 overflow-y-auto px-4 sm:px-8 lg:px-12 pt-20 md:pt-4 lg:pt-8 pb-6 sm:pb-6 lg:pb-8 relative z-10">
        {children}
      </main>
    </div>
  );
};

export default Layout;
