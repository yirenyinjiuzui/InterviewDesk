import { useSyncExternalStore } from 'react';

// Explicit offline-review copies share the OS clipboard. A previous write
// may settle after its source dialog/session is gone, so its lock must not
// be tied to that component's lifetime. Never queue a stale copy or retry it
// automatically. The next attempt starts only from a new user click.
type CopyState = { readonly busy: boolean; readonly attempt: number };
let state: CopyState = { busy: false, attempt: 0 };
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const snapshot = () => state;
const update = (next: CopyState) => {
  state = next;
  for (const listener of listeners) listener();
};
export const useReviewClipboard = () => useSyncExternalStore(subscribe, snapshot, snapshot);

export function beginReviewCopy(): { attempt: number; finish: () => void } | null {
  if (state.busy) return null;
  const attempt = state.attempt + 1;
  update({ busy: true, attempt });
  return { attempt, finish: () => {
    if (state.attempt === attempt && state.busy) update({ busy: false, attempt });
  } };
}
