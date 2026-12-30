# Security

## Supported version

Only the newest version on the `master` branch receives fixes.

## Report a problem

Please do not describe a security problem in a public issue. Use **Report a vulnerability** on the Security tab of this repository. Include the extension version, the browser version and the steps to repeat the problem. Replace real addresses and titles with examples.

## Good to know

- The extension has no content scripts and no host access. Its only network requests load website icons, see [PRIVACY.md](PRIVACY.md). `npm run build` stops when the manifest breaks these rules.
- Imported files are checked before anything is written. Pages the extension may not open are skipped on restore.
