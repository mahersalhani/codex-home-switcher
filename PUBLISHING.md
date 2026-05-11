# Publishing

This project uses `@vscode/vsce` to package and publish Codex Home Switcher.

Official reference: https://code.visualstudio.com/api/working-with-extensions/publishing-extension

## Prerequisites

1. Create or confirm a Visual Studio Marketplace publisher.
2. Make sure `package.json` has the same `publisher` id.
3. Create an Azure DevOps Personal Access Token with Marketplace `Manage` scope.
4. Keep the token secret. Do not commit it.

## Local Checklist

Run:

```sh
npm ci
npm run ci
```

The CI script compiles, tests, and packages the extension.

Confirm the generated VSIX contents:

```sh
npx vsce ls --tree
```

The VSIX should include only runtime files, README, CHANGELOG, LICENSE, package metadata, and the optimized icon.

## Local Publish

Login once:

```sh
npm run marketplace:login
```

Publish the current version:

```sh
npm run publish:marketplace
```

Or publish and bump SemVer:

```sh
npm run publish:patch
npm run publish:minor
npm run publish:major
```

## GitHub Actions Publish

Add a repository secret named `VSCE_PAT` containing the Marketplace PAT.

Then run the `Publish Marketplace Extension` workflow manually from GitHub Actions. The workflow runs `npm ci`, `npm run ci`, and then publishes using `VSCE_PAT`.

## Versioning

Update `CHANGELOG.md` before publishing a new version.

For manual version edits:

```sh
npm version patch --no-git-tag-version
```

Then run `npm run ci` before committing.
