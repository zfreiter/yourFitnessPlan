const listeners = new Set<(ownerId: string) => void>();

export function subscribeTemplateLibraryChanges(ownerId: string, reload: () => void) {
  const listener = (changedOwner: string) => { if (ownerId === changedOwner) reload(); };
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Announce committed SQLite changes to the library. This event has no remote listeners. */
export function notifyTemplateLibraryChanged(ownerId: string) {
  for (const listener of listeners) listener(ownerId);
}
