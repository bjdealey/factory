---
name: doctor
description: Checks this machine can run the factory - Node, the gh sign-in, the plugin version, and every skill the pipeline calls (found, missing or planned, and which plugin provides it). Use when the user runs /factory:doctor, asks whether the factory is set up, or a factory skill can't be found.
allowed-tools: Bash(node:*)
---

# Factory doctor

Run the doctor script and show its output to the user unchanged, in a code block:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/doctor.mjs"
```

- Use the Bash tool (not PowerShell), and run the command exactly as written, with nothing
  added such as `echo $?`: the tool result already shows a non-zero exit code.
- It's read-only, and so is this skill. Don't install, enable, remove or sign in to anything
  yourself: the "To fix" lines are for the user to run.
- Exit 0 means ready. Exit 1 means something is missing or a check failed; the output says what.
- "Planned" skills belong to later versions of this plugin. They aren't problems.
- After the code block, add at most two sentences: the first fix to make, if there is one.
  Don't end with a question.

The skills it checks are listed in [pipeline.md](../_shared/pipeline.md).
