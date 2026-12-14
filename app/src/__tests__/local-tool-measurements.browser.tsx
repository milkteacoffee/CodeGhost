import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { LocalToolMeasurements } from '../components/LocalToolMeasurements';
import { annotationEvent, finishEvent, journalOf, measurementFixture, startEvent } from './local-tool-measurement.fixture';
import '../styles/local-tools.css';
import '../styles/local-tool-library.css';

declare global { interface Window {
  localToolMeasurementsFixture: ReturnType<typeof measurementFixture> & { errors: string[] };
} }
export function mountLocalToolMeasurementsFixture(empty = false) {
  const setup = measurementFixture(empty ? journalOf() : journalOf(startEvent(), finishEvent(),
    startEvent({ id: 'start-failure', activityId: 'failed-activity', at: 400, phase: 'maintenance', version: 2 }),
    finishEvent({ id: 'finish-failure', activityId: 'failed-activity', at: 500, status: 'failed', version: 2, sourceId: 'native-failure' }),
    annotationEvent({ id: 'failed-annotation', activityId: 'failed-activity', at: 600, correctness: 'incorrect',
      independence: 'assisted', modelBasis: 'invoice', modelCny: 2, helpMinutes: 1 })));
  setup.fixture.now = Date.now();
  const previous = window.localToolMeasurementsFixture;
  window.localToolMeasurementsFixture = { ...setup, errors: previous?.errors ?? [] };
  if (!previous) {
    window.addEventListener('error', event => window.localToolMeasurementsFixture.errors.push(event.message));
    window.addEventListener('unhandledrejection', event => window.localToolMeasurementsFixture.errors.push(String(event.reason)));
  }
  const host = document.createElement('div'); host.id = 'measurements-fixture'; document.body.append(host);
  const root = createRoot(host);
  root.render(<StrictMode><LocalToolMeasurements controller={setup.controller} onClose={() => { root.unmount(); host.remove(); }} /></StrictMode>);
}
