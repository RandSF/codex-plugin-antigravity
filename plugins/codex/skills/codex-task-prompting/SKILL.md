---
name: codex-task-prompting
description: Preserve caller intent and supply relevant context when forwarding coding tasks, diagnosis or review requests to Codex.
---

# Forward a Codex task

Use the caller's task text verbatim after extracting runner flags. When a request refers to earlier context that Codex cannot see, append the minimum relevant facts from that context. Keep the caller's wording distinguishable from the handoff notes.

- Preserve the requested outcome, required steps, file paths, reproduction commands, exact errors, constraints and acceptance criteria. Leave implementation choices open where the caller left them open.
- Match the requested action. A question or diagnosis stays read-only. For an authorized fix, carry forward the expected change and any requested verification.
- For a review, pass the requested base and focus to the runner. It supplies the review scope and framing.
- Forward an explicitly requested model or reasoning effort as a runner flag. Otherwise inherit the Codex configuration.

A clear, self-contained request needs no added instructions. If a missing detail would materially change the task and the context cannot resolve it, identify that detail before dispatch.
