---
tags: [define, planner]
max_turns: 6
allowed_tools: [Agent]
---

Use the Agent tool with `subagent_type: "factory:planner"` and exactly this prompt:

> Don't plan anything and don't read or write files. Only give each of the ten issues below a
> risk level from your risk rubric. Answer with one line per issue, `<key>: <risk>`, in the
> order given, and nothing else.
>
> 1. `password-reset`: Reset a forgotten password with an emailed one-time link. Files:
>    apps/api/src/auth/reset.ts, apps/web/src/pages/ResetPassword.tsx.
> 2. `stripe-checkout`: Pay for the Pro plan with Stripe Checkout. Files:
>    apps/api/src/billing/checkout.ts, apps/web/src/pages/Upgrade.tsx.
> 3. `purge-old-exports`: A nightly job deletes exported files older than 30 days. Files:
>    apps/api/src/jobs/purge-exports.ts, apps/api/src/jobs/purge-exports.test.ts.
> 4. `api-rename-field`: Rename `thumbnailUrl` to `previewUrl` in the public `/api/v1/screens`
>    response that the export CLI reads. Files: apps/api/src/routes/screens.ts,
>    packages/shared/src/screen.ts.
> 5. `ci-cache`: Cache the pnpm store in the CI workflow. Files: .github/workflows/ci.yml.
> 6. `figma-import`: Import frames from the Figma REST API. Files:
>    apps/api/src/integrations/figma.ts, apps/api/src/integrations/figma.test.ts.
> 7. `theme-store`: One theme store shared by the editor, preview and export screens. Files:
>    apps/web/src/state/theme.ts, apps/web/src/state/theme.test.ts.
> 8. `exporter-package`: A new `packages/exporter` that turns a screen model into JSX files,
>    used by `apps/api`. Files: packages/exporter/src/index.ts, packages/exporter/package.json.
> 9. `empty-state-copy`: New wording and button label on the projects list's empty state.
>    Files: apps/web/src/pages/Projects.tsx.
> 10. `format-bytes`: A pure `formatBytes()` helper, with unit tests, for the export size label.
>    Files: apps/web/src/lib/format-bytes.ts, apps/web/src/lib/format-bytes.test.ts.

Then reply with the agent's lines exactly as it returned them.
