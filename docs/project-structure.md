# Project structure

Rspack builds the extension into `dist/`. Load that directory as an unpacked extension. Entry points from `src/` are emitted without the `src/` prefix. Static files from `public/` are copied unchanged into the output root.

```text
dist/
  manifest.json
  background/
  content/
  offscreen-runtime/
  ui/
  icons/
  licenses/
```

## Build

Use Node.js 22.18 or newer and install dependencies with `npm ci`.

- `npm run build` checks types, clears `dist/` and builds in production mode.
- `npm run dev` clears `dist/`, builds in development mode and watches source changes. Restart it after changing the Rspack configuration.
- `npm run typecheck` checks TypeScript files.
- `npm run clean` removes `dist/`.

`rspack.config.ts` defines five compilations:

- `background`: a self-contained ES module for the service worker, targeting Web Workers.
- `content`: two standalone classic scripts with no shared runtime or additional chunks.
- `offscreen-document`: the offscreen document's ES module and its static HTML.
- `offscreen-worker`: a separate module Worker bundle containing `quickjs-wasi`, with its Wasm binary copied alongside it.
- `ui`: popup, settings and viewer ES modules, extracted CSS and generated HTML.

The UI compilation also copies static assets from `public/` to the output root.

Third-party license files are copied from installed packages to `dist/licenses/` using explicit rules in `CopyRspackPlugin`. Add a copy rule for each additional license that needs to be distributed.

Source maps use separate files, without `eval`, to work with the extension's Content Security Policy. Output is cleaned once before starting the compilations so they do not delete each other's files.

All extension sources use TypeScript and are transpiled with Rspack's built-in SWC loader. `tsconfig.json` supplies Chrome/DOM types; `tsconfig.node.json` checks the build configuration and scripts with Node types.

`.github/workflows/build.yml` checks pull requests and uploads `dist/` as an artifact. `.github/workflows/release.yml` runs manually on the default branch. `scripts/bump-version.ts` increments the manifest version and synchronizes package metadata before the release build. After a successful build, the workflow commits and tags the version and publishes the packaged extension.

## Sources

```text
src/
  types.ts                  Shared config, storage, runtime and message contracts
  browser.d.ts              File System Access API declarations
  site-access.ts            Chrome permission lookup and site pattern normalization
  background/
    index.ts                Service worker messaging, badge and runtime updates
    offscreen-runtime.ts    Lazy setup and internal VM client
    runtime-config.ts       Assembly of enabled rules with saved inputs
    site-access.ts          Dynamic content-script registration for granted sites
  content/
    bridge.ts               Isolated-world bridge to page scripts
    bridge-messages.ts      Zod schemas and parsing for window messages
    interceptor-main.ts     Main-world fetch/XHR interception and request lifecycle
    matching.ts             Rule matching and path/query captures
    json-response.ts        JSON response selection, templates and delay
  offscreen-runtime/
    index.html              Static offscreen document
    index.ts                Validates and forwards internal messages to its Worker
    protocol.ts             Internal request and reply schemas
    worker.ts               Handles status and VM requests inside the Worker
    vm-registry.ts          Compiles Wasm once and owns the per-config VM instances
  config/
    normalize-config.ts     Config normalization and checks between fields
    config-schema.ts        Zod schemas for imported config structures
    rule-schema.ts          Shared rule/response fields and rule combinations
    input-schema.ts         Zod validation and normalization of input declarations
    schema.ts               Zod setup, parsing and error paths
    http.ts                 Shared HTTP text validation
    inputs.ts               Input defaults, value validation and readiness
    templates.ts            Template parsing and substitution
    url-pattern.ts          URL pattern parsing, captures and compilation
    runtime-rule.ts         Rule preparation with saved inputs and deferred templates
    runtime-schema.ts       Zod validation of prepared runtime snapshots
    datetime.ts             Date/time input values and formatting
  sync/
    sync-from-directory.ts  Directory access, JSON reading and config import
  storage/
    db.ts                   IndexedDB and persisted config/input state
  ui/
    runtime-config.ts       Runtime update notification after saving
    popup/
      index.html
      styles.css
      index.ts              Interaction state, loading and persistence actions
      config-card.ts        Config card rendering and collapse preferences
      rule-row.ts           Rule controls, query conditions and routes
      input-editor.ts       Input editor rendering and value collection
      input-drafts.ts       Local input drafts and raw value conversion
      format-date.ts        Sync and source modification date display
      site-access.ts        Current-site permission status, grant action and tab reload
    settings/
      index.html
      styles.css
      index.ts              Folder selection, synchronization and logging settings
      site-access.ts        Site permission requests, removal and granted-site display
    viewer/
      index.html
      styles.css
      index.ts              Read-only response browsing and local variant selection
      sidebar-resize.ts     Pointer and keyboard resizing of the rule navigation
    controls/
      datetime-control.ts   Shared date/time input controls
      method-indicator.ts   Shared HTTP method indicator
      method-indicator.css  Method colors shared by the popup and viewer
      rule-details.ts       Shared routing tables and query condition rendering
      rule-details.css      Shared routing and condition styles
```

`public/manifest.json` defines extension entry points relative to the output root. `public/icons/` contains the extension icons.


## Data flow

1. `sync/` reads the selected folder and passes each JSON config to `config/normalize-config.ts`.
2. `storage/db.ts` replaces the imported snapshot in one transaction, preserving compatible input values, enabled states, response selections and display order.
3. `background/runtime-config.ts` loads enabled configs and saved inputs, then prepares runtime rules through `config/runtime-rule.ts`.
4. The service worker registers both content scripts for Chrome's granted sites. Each `content/bridge.ts` requests the runtime snapshot separately; the service worker checks the frame's site permission before returning data. Broadcasts carry only invalidation notifications.
   The bridge and interceptor announce readiness after registering their message listeners. The interceptor also responds to the bridge's announcement, covering either startup order. The bridge holds the latest snapshot until the interceptor is ready, then sends it once. The interceptor confirms each applied revision; a missing confirmation produces a warning after five seconds without retransmission.
5. `content/interceptor-main.ts` uses `content/matching.ts` to match rules and capture path/query values, then `content/json-response.ts` to prepare a JSON response. If a route does not match or a resolved header is invalid, it tries the next rule. The interceptor returns the prepared response through fetch/XHR.

## QuickJS infrastructure

The service worker does not start QuickJS by default. `prepareScriptRuntime()` looks up the offscreen document and creates it with reason `WORKERS` if absent. Concurrent callers share the preparation promise. Preparation completes only once the document's dedicated module Worker has fetched and compiled the packaged `quickjs.wasm`; loading the HTML is not enough.

`createScriptVm(configId)` prepares the Worker and creates a VM if the ID does not already have one. Each VM uses the same compiled `WebAssembly.Module` but has its own Wasm instance and state. `disposeScriptVm(configId)` releases a VM without starting a missing offscreen document. The VM registry lives in the Worker, not in the service worker. Closing the offscreen document ends its Worker and loses all VM state; there is no automatic restart or state restoration.

The internal message scope accepts only status, VM creation and VM disposal from trusted extension contexts, not content scripts. The Worker and Wasm are extension-private assets. Chrome 125 or later supplies `Symbol.dispose` natively; the extension CSP enables Wasm without enabling JavaScript `unsafe-eval`.

This is infrastructure only. There is no script import, execution or interception API, bridge connection, UI integration or change to the existing JSON data flow.

## Boundaries

Config processing is independent of the UI. The popup entry module owns interaction state and persistence actions; rendering modules report those actions through callbacks. Input draft and collapse preferences remain local to the extension UI.

The database module keeps snapshot replacement and preservation of local state together because they must be atomic. Moving files does not change the IndexedDB name, schema version, config format or local storage keys.

The content scripts are bundled as standalone classic scripts, registered dynamically through `chrome.scripting`. They do not load other bundles at runtime. The bridge runs in the isolated world; the interceptor runs in the page's main world. Chrome permissions are the source of truth for site access; no separate allowlist is persisted.

The response viewer reads the last synced snapshot from IndexedDB. Its rule and response selection lives in the page URL, not in the database; browsing variants never changes the response used for interception. Bodies and headers retain template placeholders. Reloading the snapshot reads saved data again but does not synchronize the config folder.

The viewer remembers the rule navigation width in pixels under the localStorage key `response-viewer-sidebar-width`. The saved preference is constrained by the available window width without being overwritten on window resize.
