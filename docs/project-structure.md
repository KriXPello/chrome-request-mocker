# Project structure

Rspack builds the extension into `dist/`. Load that directory as an unpacked extension. Entry points from `src/` are emitted without the `src/` prefix. Static files from `public/` are copied unchanged into the output root.

```text
dist/
  manifest.json
  background/
  content/
  ui/
  icons/
  vendor/
```

## Build

Use Node.js 22.18 or newer and install dependencies with `npm ci`.

- `npm run build` checks types, clears `dist/` and builds in production mode.
- `npm run dev` clears `dist/`, builds in development mode and watches source changes. Restart it after changing the Rspack configuration.
- `npm run typecheck` checks TypeScript files.
- `npm run clean` removes `dist/`.

`rspack.config.ts` defines three compilations:

- `background`: a self-contained ES module for the service worker, targeting Web Workers.
- `content`: two standalone classic scripts with no shared runtime or additional chunks.
- `ui`: popup, settings and viewer ES modules, extracted CSS and generated HTML. This compilation also copies `public/`, including the manifest, icons and vendored CodeMirror.

Source maps use separate files, without `eval`, to work with the extension's Content Security Policy. Output is cleaned once before starting the compilations so they do not delete each other's files.

TypeScript is transpiled with Rspack's built-in SWC loader. `tsconfig.json` supplies strict settings and Chrome/DOM types for extension sources; `tsconfig.node.json` checks the build configuration and scripts with Node types. Existing JavaScript is accepted with `allowJs`, but `checkJs` is disabled. JavaScript sources have not been migrated to TypeScript.

`.github/workflows/build.yml` checks pull requests and uploads `dist/` as an artifact. `.github/workflows/release.yml` runs manually on the default branch. `scripts/bump-version.ts` increments the manifest version and synchronizes package metadata before the release build. After a successful build, the workflow commits and tags the version and publishes the packaged extension.

## Sources

```text
src/
  site-access.js            Chrome permission lookup and site pattern normalization
  background/
    index.js                Service worker messaging, badge and runtime updates
    runtime-config.js       Assembly of enabled rules with saved inputs
    site-access.js          Dynamic content-script registration for granted sites
  content/
    bridge.js               Isolated-world bridge to page scripts
    interceptor-main.js     Main-world fetch/XHR interception and request matching
  config/
    normalize-config.js     Config validation and normalization
    inputs.js               Input declarations, defaults and value readiness
    templates.js            Template parsing and substitution
    url-pattern.js          URL pattern parsing, captures and compilation
    runtime-rule.js         Rule preparation with saved inputs and deferred templates
    datetime.js             Date/time input values and formatting
  sync/
    sync-from-directory.js  Directory access, JSON reading and config import
  storage/
    db.js                   IndexedDB and persisted config/input state
  ui/
    runtime-config.js       Runtime update notification after saving
    popup/
      index.html
      styles.css
      index.js              Interaction state, loading and persistence actions
      config-card.js        Config card rendering and collapse preferences
      rule-row.js           Rule controls, query conditions and routes
      input-editor.js       Input editor rendering and value collection
      input-drafts.js       Local input drafts and raw value conversion
      format-date.js        Sync and source modification date display
      site-access.js        Current-site permission status, grant action and tab reload
    settings/
      index.html
      styles.css
      index.js              Folder selection, synchronization and logging settings
      site-access.js        Site permission requests, removal and granted-site display
    viewer/
      index.html
      styles.css
      index.js              Read-only response browsing and local variant selection
      sidebar-resize.js     Pointer and keyboard resizing of the rule navigation
    controls/
      datetime-control.js   Shared date/time input controls
      method-indicator.js   Shared HTTP method indicator
      method-indicator.css  Method colors shared by the popup and viewer
      rule-details.js       Shared routing tables and query condition rendering
      rule-details.css      Shared routing and condition styles
```

`public/manifest.json` defines extension entry points relative to the output root. `public/icons/` contains the extension icons.

`public/vendor/codemirror/` contains a pinned CodeMirror 5 distribution, its MIT license and source information. Rspack copies it unchanged into `dist/vendor/codemirror/`. Only the response viewer loads it, through local script and stylesheet tags.

## Data flow

1. `sync/` reads the selected folder and passes each JSON config to `config/normalize-config.js`.
2. `storage/db.js` replaces the imported snapshot in one transaction, preserving compatible input values, enabled states, response selections and display order.
3. `background/runtime-config.js` loads enabled configs and saved inputs, then prepares runtime rules through `config/runtime-rule.js`.
4. The service worker registers both content scripts for Chrome's granted sites. Each `content/bridge.js` requests the runtime snapshot separately; the service worker checks the frame's site permission before returning data. Broadcasts carry only invalidation notifications.
5. `content/interceptor-main.js` matches requests, substitutes path/query variables, selects routed responses and returns mocks through fetch/XHR.

## Boundaries

Config processing is independent of the UI. The popup entry module owns interaction state and persistence actions; rendering modules report those actions through callbacks. Input draft and collapse preferences remain local to the extension UI.

The database module keeps snapshot replacement and preservation of local state together because they must be atomic. Moving files does not change the IndexedDB name, schema version, config format or local storage keys.

The content scripts are bundled as standalone classic scripts, registered dynamically through `chrome.scripting`. They do not load other bundles at runtime. The bridge runs in the isolated world; the interceptor runs in the page's main world. Chrome permissions are the source of truth for site access; no separate allowlist is persisted.

The response viewer reads the last synced snapshot from IndexedDB. Its rule and response selection lives in the page URL, not in the database; browsing variants never changes the response used for interception. Bodies and headers retain template placeholders. Reloading the snapshot reads saved data again but does not synchronize the config folder.

The viewer remembers the rule navigation width in pixels under the localStorage key `response-viewer-sidebar-width`. The saved preference is constrained by the available window width without being overwritten on window resize.
