import { createRoot } from 'react-dom/client';
import { SessionProjectPicker } from '../components/SessionProjectPicker';

export function mountProjectPickerFixture() {
  const host = document.createElement('div');
  document.getElementById('app')!.append(host);
  const root = createRoot(host);
  const fixture = { browseFailure: false, confirmFailure: false, applied: false, dismissed: 0, browses: 0, confirms: 0 };
  root.render(<SessionProjectPicker projects={[]}
    onBrowse={async () => { fixture.browses++; if (fixture.browseFailure) throw Error('合成浏览失败'); return 'D:/fixture/isolated'; }}
    onConfirm={async () => { fixture.confirms++; if (fixture.confirmFailure) throw Error('合成归属失败'); return fixture.applied; }}
    onDismiss={() => { fixture.dismissed++; }} />);
  return { fixture, dispose: () => { root.unmount(); host.remove(); } };
}
