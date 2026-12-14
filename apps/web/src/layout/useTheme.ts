import { useEffect, useState } from 'react';

const KEY = 'nexus-theme';

function initial(): boolean {
  if (typeof document === 'undefined') return false;
  // theme-init.js already applied the saved choice before the first paint.
  return document.body.classList.contains('dark');
}

/** Dark mode that is remembered between visits (issue L1). */
export function useTheme(): [boolean, (v: boolean | ((d: boolean) => boolean)) => void] {
  const [isDark, setIsDark] = useState(initial);
  useEffect(() => {
    document.body.classList.toggle('dark', isDark);
    try {
      localStorage.setItem(KEY, isDark ? 'dark' : 'light');
    } catch {
      /* storage blocked: the choice lasts until the tab closes */
    }
  }, [isDark]);
  return [isDark, setIsDark];
}
