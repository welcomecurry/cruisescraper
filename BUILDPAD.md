# My third project

Your website, exported from Buildpad.

- `index.html`, `src/` and `server.js` are the source files. They are written against Buildpad's build, which bundles React, react-router, motion, react-icons and recharts, so they do not build on their own.
- `dist/` is the built website. Upload that folder to any static host and it runs.
- Server functions, the database and email run on Buildpad. Outside Buildpad nothing answers the calls `dist/` makes to `/_api/`, so pages that depend on them only work on Buildpad.
