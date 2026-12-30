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
type Store = () => Pick<Storage, 'getItem' | 'setItem'>;

export function loadTheme(store: Store = () => localStorage): Theme {
  try {
    const saved = store().getItem(KEY);
    return THEMES.find((t) => t.id === saved)?.id ?? 'amber';
  } catch {
    return 'amber';
  }
}

export function saveTheme(theme: Theme, store: Store = () => localStorage) {
  try {
    store().setItem(KEY, theme);
  } catch {
    // Storage is blocked or full: the choice still holds until reload.
  }
}
