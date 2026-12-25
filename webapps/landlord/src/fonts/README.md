# Fonts

Font files of this app, loaded with `next/font/local` by `index.js` so that `next build` needs no
network. Copied unchanged from the published npm packages below (the files Fontsource takes from
Google Fonts), one file per subset; the code lists which subsets are preloaded.

- `@fontsource-variable/manrope` 5.3.2: Manrope 4.505, variable wght, the `*-wght-normal` files
- `@fontsource/ibm-plex-mono` 5.3.2: IBM Plex Mono 2.3, weights 400 and 500

Licence: SIL Open Font License 1.1, the packages' own `LICENSE` text beside the files (OFL-Manrope.txt, OFL-IBMPlexMono.txt).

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
| ibm-plex-mono-cyrillic-400-normal.woff2 | 8324 | 1431edf60f08a3d3c88c83a2919cfce1b53149939375adb2ac4f587efeed80af |
| ibm-plex-mono-cyrillic-500-normal.woff2 | 8456 | ef2d8c602770429638da4674c489da3375542ec5c9b856d0623060025831b59c |
| ibm-plex-mono-cyrillic-ext-400-normal.woff2 | 6912 | f8c22ec1804bd6966b70f43ac7c327025645b4c09597117fca2a5a6c750106fe |
| ibm-plex-mono-cyrillic-ext-500-normal.woff2 | 6972 | 3febe5c7f22e4b07b4552738673c3dbe8bced2dc5f48b866edf7ccd9552d109a |
| ibm-plex-mono-latin-400-normal.woff2 | 14648 | 7ced53420784c93cecccb7c27237594f0e41e5a7990581565f0aef8eda9e9d2f |
| ibm-plex-mono-latin-500-normal.woff2 | 14904 | 6e618344335cc436ffd25deba4f4cb5a60ca6c3a4832e67f236ca43922f74eea |
| ibm-plex-mono-latin-ext-400-normal.woff2 | 13356 | 7ba7a2b0f611cda114878d9412ed356481ee5232c7b188ac2fad4d01dd6c4263 |
| ibm-plex-mono-latin-ext-500-normal.woff2 | 13400 | 18f641271b1393a07e1cc09e3528b1abcf4eb7294b454c8a3561d1455abb12c6 |
| ibm-plex-mono-symbols2-400-normal.woff2 | 5340 | afe2b708d2857614368aaa41aff592e2eac2395ca40efc101381741f141bc5be |
| ibm-plex-mono-symbols2-500-normal.woff2 | 5348 | a0e4fc6b0fbad87effb4dcf57955b5b5112ab7c7c07c3722d47cb50b4f8f32ef |
| ibm-plex-mono-vietnamese-400-normal.woff2 | 5852 | aeaa5b49508dca08599d12f8782b5d24366418d8dfc57d391589458dbe8b0d77 |
| ibm-plex-mono-vietnamese-500-normal.woff2 | 6012 | c634bd5a48b1b2891f1ceab494f4322229ca28a36ff2e49e75e88f0defb902be |
| manrope-cyrillic-ext-wght-normal.woff2 | 2588 | 3c09135e88bbfcd848e99be137710afbb615a8d9a73c5c48e6cb0245a162af1d |
| manrope-cyrillic-wght-normal.woff2 | 14352 | 447c49583b1b735cc6f566151db1d24354cec41076c55dd98455cfbde9e806c1 |
| manrope-greek-wght-normal.woff2 | 9268 | e507c109c31789b33994646b457ee288639324516357250607c9b1398186e069 |
| manrope-latin-ext-wght-normal.woff2 | 15160 | 2f7335119075b2079f1d882530bbc18728461612bf90743203d73a74a48f4d9b |
| manrope-latin-wght-normal.woff2 | 24532 | 8c2def024c1bf31aacf3624ae3c4d701269b4ec3dc765c04830839f0d36b2d9e |
| manrope-vietnamese-wght-normal.woff2 | 8388 | dbf64d973b3987844df30992c93f47d24ac8935ee8c9b1e320942aeb1b367703 |
