// The fonts are files of this repository, so `next build` downloads nothing (next/font/google
// fetched them from Google at build time and a failed download failed the deploy).
//
// What the build served before, kept face for face: every subset Google has for the family
// (a name typed in Cyrillic still renders in Manrope), the unicode-range of each subset, the
// same weights, `display: swap`, latin / latin-ext / greek preloaded. next/font/local gives
// every call its own family and copies `declarations` onto every face of that call, so a
// subset cannot share one family with the others: each subset is its own family and
// `fontSans` / `fontMono` list them in the order the browser searched the single family
// before (the face declared last first, latin first), and last the metric-adjusted Arial of
// fallback.css (placed before them it would take every Greek letter).
import localFont from 'next/font/local';

const manropeLatin = localFont({
  src: [
    { path: './manrope-latin-wght-normal.woff2', weight: '300' },
    { path: './manrope-latin-wght-normal.woff2', weight: '400' },
    { path: './manrope-latin-wght-normal.woff2', weight: '500' },
    { path: './manrope-latin-wght-normal.woff2', weight: '600' }
  ],
  style: 'normal',
  display: 'swap',
  adjustFontFallback: false,
  declarations: [
    {
      prop: 'unicode-range',
      value:
        'U+00??, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD'
    }
  ]
});

const manropeLatinExt = localFont({
  src: [
    { path: './manrope-latin-ext-wght-normal.woff2', weight: '300' },
    { path: './manrope-latin-ext-wght-normal.woff2', weight: '400' },
    { path: './manrope-latin-ext-wght-normal.woff2', weight: '500' },
    { path: './manrope-latin-ext-wght-normal.woff2', weight: '600' }
  ],
  style: 'normal',
  display: 'swap',
  adjustFontFallback: false,
  declarations: [
    {
      prop: 'unicode-range',
      value:
        'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF'
    }
  ]
});

const manropeVietnamese = localFont({
  src: [
    { path: './manrope-vietnamese-wght-normal.woff2', weight: '300' },
    { path: './manrope-vietnamese-wght-normal.woff2', weight: '400' },
    { path: './manrope-vietnamese-wght-normal.woff2', weight: '500' },
    { path: './manrope-vietnamese-wght-normal.woff2', weight: '600' }
  ],
  style: 'normal',
  display: 'swap',
  preload: false,
  adjustFontFallback: false,
  declarations: [
    {
      prop: 'unicode-range',
      value:
        'U+0102-0103, U+0110-0111, U+0128-0129, U+0168-0169, U+01A0-01A1, U+01AF-01B0, U+0300-0301, U+0303-0304, U+0308-0309, U+0323, U+0329, U+1EA0-1EF9, U+20AB'
    }
  ]
});

const manropeGreek = localFont({
  src: [
    { path: './manrope-greek-wght-normal.woff2', weight: '300' },
    { path: './manrope-greek-wght-normal.woff2', weight: '400' },
    { path: './manrope-greek-wght-normal.woff2', weight: '500' },
    { path: './manrope-greek-wght-normal.woff2', weight: '600' }
  ],
  style: 'normal',
  display: 'swap',
  adjustFontFallback: false,
  declarations: [
    {
      prop: 'unicode-range',
      value:
        'U+0370-0377, U+037A-037F, U+0384-038A, U+038C, U+038E-03A1, U+03A3-03FF'
    }
  ]
});

const manropeCyrillic = localFont({
  src: [
    { path: './manrope-cyrillic-wght-normal.woff2', weight: '300' },
    { path: './manrope-cyrillic-wght-normal.woff2', weight: '400' },
    { path: './manrope-cyrillic-wght-normal.woff2', weight: '500' },
    { path: './manrope-cyrillic-wght-normal.woff2', weight: '600' }
  ],
  style: 'normal',
  display: 'swap',
  preload: false,
  adjustFontFallback: false,
  declarations: [
    {
      prop: 'unicode-range',
      value: 'U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116'
    }
  ]
});

const manropeCyrillicExt = localFont({
  src: [
    { path: './manrope-cyrillic-ext-wght-normal.woff2', weight: '300' },
    { path: './manrope-cyrillic-ext-wght-normal.woff2', weight: '400' },
    { path: './manrope-cyrillic-ext-wght-normal.woff2', weight: '500' },
    { path: './manrope-cyrillic-ext-wght-normal.woff2', weight: '600' }
  ],
  style: 'normal',
  display: 'swap',
  preload: false,
  adjustFontFallback: false,
  declarations: [
    {
      prop: 'unicode-range',
      value:
        'U+0460-052F, U+1C80-1C8A, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F'
    }
  ]
});

const plexMonoLatin = localFont({
  src: [
    { path: './ibm-plex-mono-latin-400-normal.woff2', weight: '400' },
    { path: './ibm-plex-mono-latin-500-normal.woff2', weight: '500' }
  ],
  style: 'normal',
  display: 'swap',
  adjustFontFallback: false,
  declarations: [
    {
      prop: 'unicode-range',
      value:
        'U+00??, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD'
    }
  ]
});

const plexMonoLatinExt = localFont({
  src: [
    { path: './ibm-plex-mono-latin-ext-400-normal.woff2', weight: '400' },
    { path: './ibm-plex-mono-latin-ext-500-normal.woff2', weight: '500' }
  ],
  style: 'normal',
  display: 'swap',
  adjustFontFallback: false,
  declarations: [
    {
      prop: 'unicode-range',
      value:
        'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF'
    }
  ]
});

const plexMonoVietnamese = localFont({
  src: [
    { path: './ibm-plex-mono-vietnamese-400-normal.woff2', weight: '400' },
    { path: './ibm-plex-mono-vietnamese-500-normal.woff2', weight: '500' }
  ],
  style: 'normal',
  display: 'swap',
  preload: false,
  adjustFontFallback: false,
  declarations: [
    {
      prop: 'unicode-range',
      value:
        'U+0102-0103, U+0110-0111, U+0128-0129, U+0168-0169, U+01A0-01A1, U+01AF-01B0, U+0300-0301, U+0303-0304, U+0308-0309, U+0323, U+0329, U+1EA0-1EF9, U+20AB'
    }
  ]
});

const plexMonoSymbols2 = localFont({
  src: [
    { path: './ibm-plex-mono-symbols2-400-normal.woff2', weight: '400' },
    { path: './ibm-plex-mono-symbols2-500-normal.woff2', weight: '500' }
  ],
  style: 'normal',
  display: 'swap',
  preload: false,
  adjustFontFallback: false,
  declarations: [
    {
      prop: 'unicode-range',
      value: 'U+2000-2001, U+2004-2008, U+200A, U+23B8-23BD, U+2500-259F'
    }
  ]
});

const plexMonoCyrillic = localFont({
  src: [
    { path: './ibm-plex-mono-cyrillic-400-normal.woff2', weight: '400' },
    { path: './ibm-plex-mono-cyrillic-500-normal.woff2', weight: '500' }
  ],
  style: 'normal',
  display: 'swap',
  preload: false,
  adjustFontFallback: false,
  declarations: [
    {
      prop: 'unicode-range',
      value: 'U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116'
    }
  ]
});

const plexMonoCyrillicExt = localFont({
  src: [
    { path: './ibm-plex-mono-cyrillic-ext-400-normal.woff2', weight: '400' },
    { path: './ibm-plex-mono-cyrillic-ext-500-normal.woff2', weight: '500' }
  ],
  style: 'normal',
  display: 'swap',
  preload: false,
  adjustFontFallback: false,
  declarations: [
    {
      prop: 'unicode-range',
      value:
        'U+0460-052F, U+1C80-1C8A, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F'
    }
  ]
});

const [plexMonoLatinFamily, plexMonoFallback] =
  plexMonoLatin.style.fontFamily.split(', ');

export const fontSans = [
  manropeLatin.style.fontFamily,
  manropeLatinExt.style.fontFamily,
  manropeVietnamese.style.fontFamily,
  manropeGreek.style.fontFamily,
  manropeCyrillic.style.fontFamily,
  manropeCyrillicExt.style.fontFamily,
  "'__Manrope_Fallback'"
].join(', ');

export const fontMono = [
  plexMonoLatin.style.fontFamily,
  plexMonoLatinExt.style.fontFamily,
  plexMonoVietnamese.style.fontFamily,
  plexMonoSymbols2.style.fontFamily,
  plexMonoCyrillic.style.fontFamily,
  plexMonoCyrillicExt.style.fontFamily,
  "'__IBM_Plex_Mono_Fallback'"
].join(', ');
