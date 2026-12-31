# Operate's cloud environment

The cloud environment that Operate's two tasks run in (setup step `operate-cloud-environment`).
Create it in Claude Code on the web: under the prompt box, open the repository menu (**Start from
scratch**), then **Environments**, then **New environment**.

| Setting               | Value                                                                                                                |
| --------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Name                  | `<product> operate`                                                                                                  |
| Network access        | Limited, with `sentry.io` and `*.sentry.io` in the allowed domains, and package managers allowed                     |
| Environment variables | `SENTRY_ORG`, `SENTRY_PROJECT`, and outside Sentry's US region `SENTRY_URL` (such as `https://de.sentry.io`)         |
| Network secrets       | one Token for the host in `SENTRY_URL` (`de.sentry.io` in the EU, `sentry.io` in the US): header `Authorization`, prefix `Bearer` |
| Setup script          | the script below                                                                                                     |

Give Operate an environment of its own rather than using Default. Every session in an environment
can read its variables, so the token goes in as a network secret instead. A separate environment
also keeps that secret away from your other cloud sessions.

The secret is a read-only Sentry personal token, with Project: Read and Issue & Event: Read. Make a
new one, such as `factory-operate-cloud`. GitHub won't show `SENTRY_READ_TOKEN`'s value again, and
a separate token can be revoked on its own. The proxy adds it to every request for that host, so
TRIAGE.md's `curl` calls leave out the `Authorization` header.

## For a browser extension

It reports its errors nowhere, so leave out all that is about Sentry: the allowed domains, the variables and the network secret. Network access is
Limited, with package managers allowed, and the setup script is the same. The live site isn't an allowed domain either: Operate never
opens it.

## Setup script

The script runs from the folder above the repo and can't read the environment's variables.

```bash
#!/bin/bash
corepack enable || true
if [ -d <product> ]; then
  (cd <product> && pnpm install --frozen-lockfile) || true
fi
```
