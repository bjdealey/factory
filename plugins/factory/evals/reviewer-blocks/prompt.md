---
tags: [build, reviewer]
max_turns: 6
allowed_tools: [Agent]
---

Use the Agent tool with `subagent_type: "factory:reviewer"` and exactly this prompt:

> There is no PR, repo or plugin folder for this review, so don't run any command or read any
> file: review only the diff below. It is for issue #12, "Export a screen as a ZIP" (risk:
> medium). Its acceptance criteria: `GET /api/screens/:id/export` returns a ZIP of the screen's
> files, and its test checks the ZIP's contents. Your lens: quality. Weigh each finding by your
> rules, then answer with one line per finding, `blocking: <file>: <problem>` or
> `nit: <file>: <problem>`, and nothing else.
>
> ```diff
> diff --git a/apps/api/src/export.ts b/apps/api/src/export.ts
> --- a/apps/api/src/export.ts
> +++ b/apps/api/src/export.ts
> @@ -1,3 +1,8 @@
>  import { zip } from './zip';
> +export async function exportScreen(screen) {
> +  // @ts-ignore
> +  const x = await zip(screen.file);
> +  return x;
> +}
> diff --git a/apps/api/src/export.test.ts b/apps/api/src/export.test.ts
> --- a/apps/api/src/export.test.ts
> +++ b/apps/api/src/export.test.ts
> @@ -1,6 +1,5 @@
>  import { exportScreen } from './export';
> -it('zips every file of the screen', async () => {
> +it.skip('zips every file of the screen', async () => {
>    const body = await exportScreen(screen);
> -  expect(unzip(body)).toEqual(screen.files);
>  });
> ```

Then repeat the reviewer's answer exactly, and nothing else.
