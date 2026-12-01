---
name: review-changes
description: Reviews the changes made to a project before they are kept, committed or published, and points out mistakes. Use when the person asks to check, review or look over changes, or before a commit or a publish.
---
# Reviewing changes

1. See what changed: `git status` and `git diff` (and `git diff --staged`). Without git, compare with what the person describes.
2. For each change look for, in this order:
   - things that break: errors, missing files, wrong paths, code that can no longer run;
   - secrets: keys, passwords, tokens written in files that will be shared;
   - behaviour that changed without being asked;
   - leftovers: debug prints, commented-out code, unused files.
3. If there are tests or a build, run them and report the result as it is.
4. Answer in plain words: first whether it is fine to keep, then each problem with the file and how to fix it. Do not rewrite the work unless the person asks.
