// Guitar looks and what the finger dots say. Like the themes, the colours live in styles.css, one block per skin id.
import { loadChoice, saveChoice, type Store } from './themes.ts';

export const SKINS = [
  { id: 'electric', name: 'Electric' },
  { id: 'acoustic', name: 'Acoustic' },
] as const;
export type Skin = (typeof SKINS)[number]['id'];

export const LABELS = [
  { id: 'finger', name: 'Finger' },
  { id: 'fret', name: 'Fret' },
  { id: 'note', name: 'Note' },
] as const;
export type DotLabel = (typeof LABELS)[number]['id'];

export const loadSkin = (store?: Store) => loadChoice<Skin>('fretwise-skin', SKINS, store);
export const saveSkin = (skin: Skin, store?: Store) => saveChoice('fretwise-skin', skin, store);
export const loadDotLabel = (store?: Store) => loadChoice<DotLabel>('fretwise-dots', LABELS, store);
export const saveDotLabel = (label: DotLabel, store?: Store) => saveChoice('fretwise-dots', label, store);
