import { useEffect, useState } from 'react';

export interface HashRoute {
  path: string;
  params: URLSearchParams;
}

/** The part after # as a path and query, e.g. "#/employee?token=…". Secrets in links stay in the fragment, which is never sent to the server. */
export function readHash(hash: string = window.location.hash): HashRoute {
  const raw = hash.replace(/^#/, '');
  const [path, query = ''] = raw.split('?');
  return { path: path || '/', params: new URLSearchParams(query) };
}

export function useHashRoute(): HashRoute {
  const [route, setRoute] = useState(() => readHash());
  useEffect(() => {
    const on = () => setRoute(readHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

/** Moves to a hash route. replace drops the current entry, so a used link's token leaves the history. */
export function goHash(path: string, replace = false) {
  const url = `${window.location.pathname}${window.location.search}${path ? `#${path}` : ''}`;
  if (replace) {
    window.history.replaceState(null, '', url);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else window.location.hash = path;
}
