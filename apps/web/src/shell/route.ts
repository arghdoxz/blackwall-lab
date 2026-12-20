import { useEffect, useState } from 'react';

export const ROUTES = ['sim', 'setup', 'results', 'research', 'saves', 'providers', 'settings', 'welcome'] as const;
export type Route = (typeof ROUTES)[number];

const parse = (): Route => {
  const name = location.hash.replace(/^#\/?/, '').split(/[/?]/)[0];
  return (ROUTES as readonly string[]).includes(name ?? '') ? (name as Route) : 'sim';
};

export function go(route: Route) { if (parse() !== route || !location.hash.startsWith('#/')) location.hash = `#/${route}`; }

/** Hash router. Legacy anchors (#run-setup, #run-files, #provider-settings) map to their pages. */
export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(parse);
  useEffect(() => {
    const legacy: Record<string, Route> = { 'run-setup': 'setup', 'run-files': 'saves', 'provider-settings': 'providers' };
    const update = () => {
      const target = legacy[location.hash.slice(1)];
      if (target) { location.hash = `#/${target}`; return; }
      setRoute(parse());
    };
    update();
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  return route;
}
