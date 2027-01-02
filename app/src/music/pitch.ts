// Pitch names, shared by the neck, the highway and the chord lookup.
const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
/** Chords whose own notes are written with flats: flat roots, F, C7 and its extensions, and minor or diminished chords on C, D, F and G. */
const FLAT_CHORD = /^([A-G]b|F(?!#)|C(?=7|9|1)|[CDFG](m(?!aj)|dim))/;

export const pitchName = (midi: number, chord?: string | null) => (chord && FLAT_CHORD.test(chord) ? FLATS : SHARPS)[((midi % 12) + 12) % 12];

/** "Bb" -> 10. */
export const pitchClass = (name: string) => ('C D EF G A B'.indexOf(name[0]) + (name[1] === '#' ? 1 : name[1] === 'b' ? 11 : 0)) % 12;
