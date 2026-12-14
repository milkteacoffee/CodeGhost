import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider, useAppDispatch } from '../store/store';
import { LocalToolMaintenance } from '../components/LocalToolMaintenance';
import { maintenanceFixture } from './local-tool-maintenance.fixture';

declare global { interface Window { localToolMaintenanceFixture: ReturnType<typeof maintenanceFixture> & { errors: string[]; mounts: number } } }
export function mountLocalToolMaintenanceFixture() {
  function SyntheticModel() {
    const dispatch = useAppDispatch();
    useEffect(() => { dispatch({ type: 'SET', payload: { providerId: 'synthetic', model: 'synthetic-model' } }); }, [dispatch]);
    return null;
  }
  const setup = maintenanceFixture();
  const previous = window.localToolMaintenanceFixture;
  window.localToolMaintenanceFixture = { ...setup, errors: previous?.errors ?? [], mounts: (previous?.mounts ?? 0) + 1 };
  if (!previous) {
    window.addEventListener('error', event => window.localToolMaintenanceFixture.errors.push(event.message));
    window.addEventListener('unhandledrejection', event => window.localToolMaintenanceFixture.errors.push(String(event.reason)));
  }
  const host = document.createElement('div'); host.id = 'maintenance-fixture'; document.body.append(host);
  const root = createRoot(host);
  root.render(<StrictMode><AppProvider><SyntheticModel /><LocalToolMaintenance registrationId={setup.fixture.view.baseline.id} controller={setup.controller}
    onClose={() => { root.unmount(); host.remove(); }} /></AppProvider></StrictMode>);
}
