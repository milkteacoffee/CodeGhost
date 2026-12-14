import { useEffect, useRef, useState } from 'react';
import { createModelCatalogDiscovery, modelCatalogDraftIdentity } from '../api/modelCatalogDiscovery';
import type { ModelCatalogDraft, ModelCatalogEntry, ModelCatalogState } from '../api/modelCatalogDiscovery';

const INITIAL_STATE: ModelCatalogState = { phase: 'waiting', message: '填写地址与密钥后自动获取模型' };

export function useModelCatalogDiscovery(draft: ModelCatalogDraft | null,
  onCatalog: (entries: ModelCatalogEntry[]) => void) {
  const [snapshot, setSnapshot] = useState({ identity: '', state: INITIAL_STATE, revision: 0, checkedAt: 0 });
  const controller = useRef<ReturnType<typeof createModelCatalogDiscovery> | null>(null);
  const latest = useRef({ draft, onCatalog });
  latest.current = { draft, onCatalog };
  const identity = modelCatalogDraftIdentity(draft);
  useEffect(() => {
    const discovery = createModelCatalogDiscovery({
      onState: (state, source) => {
        const sourceIdentity = modelCatalogDraftIdentity(source);
        if (sourceIdentity === modelCatalogDraftIdentity(latest.current.draft)) {
          const checkedAt = state.phase === 'ready' || state.phase === 'error' ? Date.now() : 0;
          setSnapshot(prior => ({ ...prior, identity: sourceIdentity, state, checkedAt }));
        }
      },
      onCatalog: (entries, source) => {
        if (modelCatalogDraftIdentity(source) === modelCatalogDraftIdentity(latest.current.draft)) {
          latest.current.onCatalog(entries);
        }
      },
    });
    controller.current = discovery;
    discovery.update(latest.current.draft);
    return () => { discovery.dispose(); controller.current = null; };
  }, []);
  useEffect(() => { controller.current?.update(latest.current.draft); }, [identity]);
  return { state: snapshot.identity === identity ? snapshot.state : INITIAL_STATE,
    revision: snapshot.revision, checkedAt: snapshot.identity === identity ? snapshot.checkedAt : 0,
    refresh: () => {
      setSnapshot(prior => ({ ...prior, revision: prior.revision + 1 }));
      controller.current?.refresh();
    } };
}
