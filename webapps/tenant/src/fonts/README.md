# Fonts

Font files of this app, loaded with `next/font/local` by `index.ts` so that `next build` needs no
network. Copied unchanged from the published npm packages below (the files Fontsource takes from
Google Fonts), one file per subset; the code lists which subsets are preloaded.

- `@fontsource-variable/roboto` 5.3.1: Roboto 3.015, variable wght, the `*-wght-normal` files

Licence: SIL Open Font License 1.1, the packages' own `LICENSE` text beside the files (OFL-Roboto.txt).

These files are HINTED (they carry TrueType instructions); the files Google served to the
build before were unhinted. Outlines and metrics are the same; hinted TrueType may rasterise
slightly differently in Chrome on Windows at small sizes.

`fallback.css` declares the metric-adjusted Arial each family falls back to (for a character no
subset has and while the files load). Its four values per face (`ascent-override`,
`descent-override`, `line-gap-override`, `size-adjust`) are copied from the CSS that
`next/font/google` wrote for the build of `nas` db16b727 (next 14.2.26); `next/font/local` cannot be
given them. If a font file here is ever replaced, take them again.

| file | bytes | sha256 |
| --- | ---: | --- |
| roboto-cyrillic-ext-wght-normal.woff2 | 36652 | 01f94d674db55952c35898fa4da22c3e7065c3cc4dbbcc9cb7beb8b6b017fbc9 |
| roboto-cyrillic-wght-normal.woff2 | 23664 | 481dd0c01e6bbb129fd147eb5d8571016193cba141c4627ca60ceabdb5a46ea8 |
| roboto-greek-ext-wght-normal.woff2 | 4348 | ec7769b089813996276482bbe7017adfffdd6c7543fd1f76244e2ffc1138ed86 |
| roboto-greek-wght-normal.woff2 | 17624 | 97fbf7bd0b4579e632392a4f483acdae73cbf59ad90c1e5d2c5ec4044c377fce |
| roboto-latin-ext-wght-normal.woff2 | 29392 | cedb374b05a35034cf96db185db4eeb8f8ce49e1a56197673702ff11b5533d6e |
| roboto-latin-wght-normal.woff2 | 43136 | 1404ca348bd75ef836f4dd8b6f2cc719458642d1237c368296b2fc652dca47dc |
| roboto-math-wght-normal.woff2 | 41348 | 7cb4281a0ccc84cc18617842c639fc66541cbef94a9dd245c754700210b4fcec |
| roboto-symbols-wght-normal.woff2 | 20556 | 2addf2d86d7a5778653b36d551e97a39da52855f82fac7461cfc1bd86d460aed |
| roboto-vietnamese-wght-normal.woff2 | 14340 | 0b60bbe04e9c479444b31270a72179f53e400beee57b7dd176c08e5e2e716831 |
