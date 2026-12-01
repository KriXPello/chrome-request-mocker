# Development and releases

## Local development

Clone the repository and install Node.js 22.18 or newer, then run:

```sh
npm ci
npm run build
```

Load the generated `dist/` directory as an unpacked extension in Chrome.

Run `npm run dev` to rebuild when files change. After rebuilding, reload the extension in `chrome://extensions` and reload affected sites to replace their injected scripts. Changes to `rspack.config.ts` require restarting the watch command.

Stop `npm run dev` before running `npm run build`: both commands clear and write to the same `dist/` directory.

`npm run build` checks types and creates a production build. Use `npm run typecheck` to check TypeScript files separately and `npm run clean` to remove `dist/`.

See [Project structure](project-structure.md) for build entry points and TypeScript configuration.

## Continuous integration

Pull requests run the **Build** workflow. Its `dist/` output is available as an artifact on the workflow run.

## Preview builds

Open **Actions → Preview → Run workflow** and select the branch to build. The workflow publishes a GitHub prerelease with a ZIP attached. Download and extract it, then load the extracted directory in Chrome.

Each run attempt gets a unique tag, such as `preview-12.1`. Chrome displays a version such as `2.4.0-preview.12.1` through `version_name`; the numeric `version` stays unchanged. Only the built manifest is modified, and no commits are added to the branch. Preview builds do not replace the stable release at `/releases/latest`.

The workflow must first be added to the default branch for the manual button to appear. The selected branch must also contain the workflow and build configuration. Retrying a failed run creates a new preview tag.

## Publishing a release

Open **Actions → Release → Run workflow**, select the repository's default branch and choose a version increment:

- `patch`: `2.4.0 → 2.4.1`
- `minor`: `2.4.0 → 2.5.0`
- `major`: `2.4.0 → 3.0.0`

The workflow increments the version from `public/manifest.json`, synchronizes `package.json` and `package-lock.json`, builds the extension, commits the version changes and pushes a `v<version>` tag. It then publishes a GitHub Release with `chrome-request-mocker-<version>.zip` attached.

The workflow must be present on the default branch for the manual button to appear. It uses the built-in `GITHUB_TOKEN` with `contents: write`; repository rules must allow it to push version commits and tags. No additional secret is required. Build and publication run in the same workflow because pushes made with this token do not start other workflows.

### Failed runs

Each run builds the commit selected when it starts. If the default branch advances before the version push, start a new run against the updated branch.

If publication fails after the tag is pushed, use **Re-run failed jobs** on the original run to finish publishing the same version.
