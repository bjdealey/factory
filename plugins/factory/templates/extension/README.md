# {{title}}

{{description}}

A browser extension for Chrome and Edge. Built with the [factory](https://github.com/{{factoryRepo}}) Claude Code plugin.

## Install

Each version is a zip on the [Releases page](https://github.com/{{repo}}/releases). Its notes say how to install it and how to
update. Browsers don't update it by themselves.

## Develop

```
pnpm install
pnpm factory:check
pnpm build
```

Then open `chrome://extensions` (in Edge, `edge://extensions`), turn on Developer mode, choose "Load unpacked" and pick
`apps/extension/dist`. After another build, choose Reload there. Use a browser profile of its own for this: a build from here has the same ID as
the released extension, so in one profile they would share their settings.

What the extension may reach is in `.factory/product.json`: the sites it runs on and the browser permissions it has. The build
writes them into its manifest.
