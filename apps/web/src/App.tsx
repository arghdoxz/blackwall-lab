import { AppShell } from './shell/AppShell';
import { useConsole } from './useConsole';

/** Layout router: all state lives in useConsole, the desktop shell decides what to show. */
export function App() {
  const c = useConsole();
  return <AppShell c={c} />;
}
