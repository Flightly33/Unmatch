// Every user-facing brand string lives here so the working title can be swapped in one place.
// "UNMATCH" is a working title only (see README "Branding risk"): it riffs on another game's
// name and is close to an existing board-game brand, so clear it before any public launch.

export interface TeamBrand {
  name: string;
  short: string;
  /** Shirt colour. */
  primary: string;
  /** Trim / numbers. */
  secondary: string;
  shorts: string;
  socks: string;
  /** HUD accent. */
  ui: string;
  /** Shirt pattern painted on the kit. */
  pattern: 'pinstripe' | 'sash' | 'hoops' | 'zigzag';
  /** Invented shirt sponsor (fictional). */
  sponsor: string;
}

export const BRAND = {
  name: 'UNMATCH',
  tagline: 'Third-person arcade soccer. No install, just play.',
  arenaName: 'NEON YARD',
  teams: [
    {
      name: 'Azure',
      short: 'AZR',
      primary: '#2a6df4',
      secondary: '#f2f6ff',
      shorts: '#13224a',
      socks: '#2a6df4',
      ui: '#4d8dff',
      pattern: 'pinstripe',
      sponsor: 'ZEPHYRA',
    },
    {
      name: 'Blaze',
      short: 'BLZ',
      primary: '#f4572a',
      secondary: '#fff4ec',
      shorts: '#3b1409',
      socks: '#f4572a',
      ui: '#ff7a45',
      pattern: 'sash',
      sponsor: 'KORVEX',
    },
  ] as [TeamBrand, TeamBrand],
  /** Invented sponsor names for the arena boards (fictional; not real companies). */
  sponsors: ['ZEPHYRA', 'KORVEX', 'BLUMIX', 'QUILLON', 'VANTRIQ', 'FIZZBOLT', 'TIDEWELL', 'MARRAKO'],
  botNames: [
    'Rook', 'Vega', 'Tano', 'Juno', 'Kase', 'Mila', 'Odin', 'Pace', 'Rhea', 'Sol',
    'Tib', 'Ura', 'Vic', 'Wren', 'Yara', 'Zed', 'Ari', 'Bo', 'Cruz', 'Dax',
  ],
} as const;

export const STORAGE_PREFIX = 'unmatch';
