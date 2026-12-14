export interface ReducerStore<State, Action> {
  getSnapshot: () => State;
  subscribe: (listener: () => void) => () => void;
  dispatch: (action: Action) => void;
}

export function createReducerStore<State, Action>(
  reducer: (state: State, action: Action) => State,
  initial: State,
): ReducerStore<State, Action> {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispatch(action) {
      const next = reducer(state, action);
      if (Object.is(state, next)) { return; }
      state = next;
      for (const listener of [...listeners]) { listener(); }
    },
  };
}

export function selectSnapshot<State, Selection>(
  getState: () => State,
  select: (state: State) => Selection,
  equal: (previous: Selection, next: Selection) => boolean = Object.is,
): () => Selection {
  let initialized = false;
  let previousState: State;
  let selection: Selection;
  return () => {
    const state = getState();
    if (initialized && Object.is(previousState, state)) { return selection; }
    const next = select(state);
    if (!initialized || !equal(selection, next)) { selection = next; }
    previousState = state;
    initialized = true;
    return selection;
  };
}
