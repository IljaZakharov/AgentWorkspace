# Voice Hub App

This is the canonical redesigned frontend for Voice Hub.

## Run Locally

Start the backend hub from the repository root:

```sh
npm start
```

Start the new UI from the repository root:

```sh
npm run app:dev
```

Open `http://127.0.0.1:5173/`.

The Vite dev server proxies `/api` and `/ws` to `http://127.0.0.1:3456`, so the UI can be wired feature by feature without changing its visual shell.

## Static Serving

Build the frontend:

```sh
npm run app:build
```

When `app/dist/index.html` exists, `hub.js` serves `app/dist` before falling back to `public/`. The legacy `public/index.html` should not receive new product UI work.

## Checks

```sh
npm run app:test
npm run app:lint
npm run app:build
npm run app:test:e2e
```
