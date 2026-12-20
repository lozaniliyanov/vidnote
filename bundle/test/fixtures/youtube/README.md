# YouTube answers for the tests

Captured live from the public video `F2FmTdLtb_4`, through the server's own `server/http.js` with the real base
`https://www.youtube.com`, on 2026-12-20.

- `oembed-F2FmTdLtb_4.json`: `GET /oembed?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DF2FmTdLtb_4&format=json`,
  HTTP 200, `application/json`, 833 B; the whole body, unedited.
- `watch-F2FmTdLtb_4.html`: `GET /watch?v=F2FmTdLtb_4`, HTTP 200, `text/html; charset=utf-8`, 1,591,976 B, no consent
  page, no redirect. Edited capture: the page holds both tags on one line of 121,691 B; only the two elements
  `<meta itemprop="duration" ...>` and `<meta itemprop="datePublished" ...>` are kept, unchanged, one per line.
