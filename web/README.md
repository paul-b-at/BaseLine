# patchproof page (web/)

The page `node src/cli.ts serve` shows: React 19, Vite, Tailwind v4 and shadcn/ui (default
`init` schema, style base-nova). Everything is built from shadcn components; colours come only
from the theme tokens in `src/index.css`, where the status colours (`destructive`, `success`,
`warning`, `info`, `risk`) are taken from Sanzo Wada's *A Dictionary of Color Combinations*.

```sh
npm install
npm run build   # writes ../public-web, which serve uses; commit the result
npm run dev     # http://localhost:5173, proxies /api to a running `serve` on :4317
```

`src/components/dashboard/state.ts` turns the engine's event stream into page state (a port of
the old `public/app.js`). `node src/cli.ts serve --classic` still serves the old plain page in
`public/`.
