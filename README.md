# Passman Webextension

[![Latest release](https://img.shields.io/github/v/release/nextcloud/passman-webextension?sort=semver)](https://github.com/nextcloud/passman-webextension/releases)
[![CI](https://github.com/nextcloud/passman-webextension/actions/workflows/ci.yml/badge.svg)](https://github.com/nextcloud/passman-webextension/actions/workflows/ci.yml)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](https://opensource.org/license/agpl-v3)


[![Chrome webstore](https://img.passman.cc/assets/chromewebstore.png)](https://chrome.google.com/webstore/detail/passman/hlpjhlifkgmoibhollggngbbhbejecph) | [![AMO](https://img.passman.cc/assets/AMO-button_1.png)](https://addons.mozilla.org/en-US/firefox/addon/passman/)    
-----------------------------------------------------------------------------------------------------------------------------------------------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------|
<img align="left" src="https://img.shields.io/chrome-web-store/users/hlpjhlifkgmoibhollggngbbhbejecph.svg"> <img align="right" src="https://img.shields.io/chrome-web-store/rating/hlpjhlifkgmoibhollggngbbhbejecph.svg">| <img align="left" src="https://img.shields.io/amo/users/passman.svg"> <img align="right" src="https://img.shields.io/amo/rating/passman.svg">


## About the project

This is a modern, fully rewritten browser extension for the [Passman](https://github.com/nextcloud/passman) Nextcloud app, using the [WXT](https://wxt.dev/) framework.

It uses [Svelte](https://svelte.dev/) for the UI and [TypeScript](https://www.typescriptlang.org/) throughout.

The previous (legacy) extension source remains available on the [`legacy-v2`](https://github.com/nextcloud/passman-webextension/tree/legacy-v2) branch.

Try a Passman demo [here](https://demo.passman.cc) to test the browser extension against.

## Features

- Ability to connect to a Nextcloud instance and Passman vault
- Extension popup (and options page)
  - Show a list of all vault credentials (with search and automatic filtering for the current tab)
  - Credential management (CRUD operations)
  - Password generator
  - Extension settings
- Auto fill form fields on websites (for a single matching credential)
  - (using injected content scripts)
- Password picker (the password picker is a small in-page-popup that can be opened by clicking a small icon in detected input fields)
  - Search / select a credential to fill the input field
  - Add new credentials from the password picker
  - Password generator
- Vault recovery
  - Diagnoses the active vault for credentials still encrypted with an old vault password (for example after an interrupted password change) and for shared credentials whose data does not match the shared key
  - Copies recoverable credentials into a new vault, downloads a Passman JSON export, or repairs them in place. A dry run previews the result; nothing is uploaded until you start a repair
  - Open it from the credential list when decryption fails, or with the Vault recovery button on the active saved server in settings
- Support for all Chromium-based browsers (Chrome, Vivaldi, Brave, etc.), the Firefox browser and its derivatives (like Waterfox, Floorp, etc.) supporting manifest v3

### Experimental Features

- Page rules
    - Ability to overwrite global settings and extension behavior for a specific website
- Doorhanger
    - After a successful login, prompts you to save or update the submitted credentials in your default vault
- Optional in-memory offline cache
  - Required to support Firefox "Never remember history" profiles
  - Not recommended for casual daily usage due to performance issues
- Passkey support (coming soon)

## Impressions
<p align="center">
  <img width="380" height="498" alt="Welcome screen" src="https://raw.githubusercontent.com/nextcloud/passman-webextension/refs/heads/master/impressions/welcome.png" />
  <img width="380" height="439" alt="Settings screen" src="https://raw.githubusercontent.com/nextcloud/passman-webextension/refs/heads/master/impressions/settings.png" />
</p>

## Support Passman
Passman is open source and lives from contributions like [pull request](https://github.com/nextcloud/passman-webextension/pulls),
but we’ll also gladly accept a Club Mate *or pizza!*

Please consider donating:
* [Patreon](https://www.patreon.com/passman)
* [Ko-Fi](https://ko-fi.com/passman)

## Contributing
Pull requests and [issues](https://github.com/nextcloud/passman-webextension/issues) are welcome. Fork the repo, make your changes, and open a [pull request](https://github.com/nextcloud/passman-webextension/pulls).

## Development

### Getting Started

#### Precondition: Get bun installed

Take a look at to documentation for installation instructions: [https://bun.sh/docs/installation](https://bun.sh/docs/installation)

Bun is the recommended package manager for this project, but something like pnpm should also work well.

#### Install dependencies

```bash
bun install
```

If you get something like this: `Blocked 1 postinstall. Run 'bun pm untrusted' for details`, you can just ignore it. All required packages that needs to be trusted are already declared at `trustedDependencies` in the `package.json`.

Sure, if you have build issues, run `bun pm untrusted` and the postinstalls with `bun pm trust --all`, but this should not be needed! - on my system it causes some issues with the build process (and ends in a segfault).

#### Run the development server

```bash
bun run dev
```

Open your browser and load the appropriate development build. For example, if you are developing for the chrome browser, using manifest v3, use: `.output/chrome-mv3-dev`.

The extension will auto-reload as you make changes. You can start editing entrypoints in the `src/entrypoints/` directory. To add an options page, create an entrypoint in `src/entrypoints/options/`. Likewise, content scripts go in `src/entrypoints/content/`.

For further guidance, [visit the WXT Documentation](https://wxt.dev/)

### Extension development in Firefox

I recommend installing the [Firefox Developer Edition](https://www.mozilla.org/en-US/firefox/developer/)
or at least using another browser profile to get a clean development environment.

You can also use the Firefox development command:

```bash
bun run dev:firefox
```

Open the `about:debugging` page in Firefox and load the `.output/firefox-mv2-dev` folder as temporary extension.

Note that the release version for Firefox is using manifest v3, but the development version is using manifest v2 due to "dev mode" compatibility reasons.

### Making production build

Run the following:

```bash
bun run build
bun run build:firefox
```

This should create production bundles for the extension, ready to be zipped and published to the stores.

### Submit to the webstores

You can build and zip the extension using:

```bash
bun run zip         # For Chrome/Chromium
bun run zip:firefox # For Firefox
```

The built zip files will be in the `.output/` directory. These are ready to be uploaded to the respective web stores or to be installed manually in the browser.

CI builds and tagged releases are handled by GitHub Actions (see `.github/workflows/`). Store submission on tags needs the `ENV_SUBMIT` repository secret (contents of a WXT `.env.submit` file).

### Translations

Translations are managed on [Transifex](https://app.transifex.com/nextcloud/nextcloud/passman-webextension/) and synced by the Nextcloud bot. Only edit the English source strings in `public/_locales/en/messages.json`, never the other languages.

CI checks the English strings against the [Nextcloud translation guidelines](https://docs.nextcloud.com/server/latest/developer_manual/basics/translations.html) and their use in the code (unknown, unused or concatenated keys, wrong placeholder counts). Run the check locally with:

```bash
bun run lint:i18n
```

Known violations that need a larger change are listed in `scripts/i18n/lint-baseline.json`. Fix new strings instead of adding them there. Remove an entry when you fix it, the check fails on entries that no longer match.

### Changing the CI workflow

Every action used in `.github/workflows/` is recorded in `.github/workflows/actions.lock`. After adding or changing a `uses:` line, regenerate the file with the [`gh actions-lock` extension](https://docs.github.com/en/actions/how-tos/secure-your-work/lock-workflow-dependencies) and commit it with the workflow:

```bash
gh extension install github/gh-actions-lock  # once
gh actions-lock
```
