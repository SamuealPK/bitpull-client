---
name: manage-skills
description: Finds, installs, updates and removes skills from BitPull's catalog (Anthropic, OpenAI, Google, Vercel and other big collections, and skills published by BitPull's users). Use when the person asks for a skill for something, what skills exist, or to install, update, remove or publish one.
---
# Managing skills

When you control the app, these actions do it:

- `skills_search` with a few words of what the person needs: it lists matching skills with who made them, how many people installed them, and whether they run commands.
- `skills_installed`: what is installed, what was changed by hand, what has an update.
- `skill_install` with the id from the search: the person confirms. Prefer skills from companies and well-known authors, and the most installed; say who made it.
- `skill_update` with a name: the person confirms when it was changed by hand.
- `skill_uninstall` with a name: the person confirms.
- `skill_save` to create or change one (see the skill-creator skill), `skill_publish` to share it with everyone: the person confirms.

Rules:
1. Before installing, say in one line what the skill does and who made it. If it runs commands, say so.
2. Never install many at once without asking which ones the person wants.
3. Never publish a skill that contains keys, passwords, personal data or someone else's work.
