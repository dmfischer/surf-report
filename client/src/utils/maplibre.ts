// MapLibre 6 builds its web worker's URL at runtime ("./maplibre-gl-worker.mjs", next to its own
// file). Vite can't see a URL built that way, so it never copies the worker into dist/: in production
// the request fails (S3 answers 403) and the basemap stays blank. `npm run dev` hides this, because
// the dev server serves straight from node_modules.
//
// The "?url" import makes Vite emit the worker as a hashed asset and gives us its final URL, which we
// hand to MapLibre with setWorkerUrl.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";

// A promise of the library (passed to <Map mapLib={...}>) rather than a top-level
// `import maplibregl from "maplibre-gl"`: a static import would pull the ~1 MB library into the main
// bundle, while this keeps it in its own chunk, loaded only when a map is shown.
export const maplibre = import("maplibre-gl").then((lib) => {
    lib.setWorkerUrl(workerUrl);
    return lib;
});
