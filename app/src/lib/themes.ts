// The colours themselves are custom properties in styles.css, one block per id.
export const THEMES = [
  { id: 'amber', name: 'Classic Amber' },
  { id: 'teal', name: 'Midnight Teal' },
  { id: 'violet', name: 'Violet Amp' },
  { id: 'graphite', name: 'Graphite Ice' },
] as const;
export type Theme = (typeof THEMES)[number]['id'];

const KEY = 'fretwise-theme';
/** A function, because even reading `localStorage` can throw when storage is blocked. */
export type Store = () => Pick<Storage, 'getItem' | 'setItem'>;

/** A saved choice, or the first option when nothing valid is stored. */
export function loadChoice<T extends string>(key: string, options: readonly { id: T }[], store: Store = () => localStorage): T {
  try {
    const saved = store().getItem(key);
    return (options.find((o) => o.id === saved) ?? options[0]).id;
  } catch {
    return options[0].id;
  }
}

export function saveChoice(key: string, id: string, store: Store = () => localStorage) {
  try {
    store().setItem(key, id);
  } catch {
    // Storage is blocked or full: the choice still holds until reload.
  }
}

export const loadTheme = (store?: Store) => loadChoice<Theme>(KEY, THEMES, store);
export const saveTheme = (theme: Theme, store?: Store) => saveChoice(KEY, theme, store);
