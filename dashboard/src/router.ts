import { useEffect, useState } from 'react';

/**
 * Minimal hash routing: "#/transactions/<id>" → ["transactions", "<id>"].
 * Pages keep their place on refresh and the browser's back button works, with no server configuration.
 */
const parse = () => window.location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);

export function useRoute(): string[] {
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const onChange = () => setRoute(parse());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

export const navigate = (...parts: string[]) => { window.location.hash = `/${parts.map(encodeURIComponent).join('/')}`; };
