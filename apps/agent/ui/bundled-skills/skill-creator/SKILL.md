---
name: skill-creator
description: Creates a new skill or improves an existing one (SKILL.md). Use when the person asks to make, write, change, fix or improve a skill, or to turn a way of working they repeat into one.
---
# Creating and improving skills

A skill is a folder with a `SKILL.md`: a short header, then instructions a model follows for one kind of work.

## The format

```markdown
---
name: lowercase-with-dashes
description: What it does, and when to use it. One or two sentences; the model reads only this to decide.
# optional:
# disable-model-invocation: true   (only the person starts it: deploys, commits, messages)
# argument-hint: "[file]"           (what to type after /name)
---
# Title

Steps, rules and examples, short and concrete.
```

Other files of the folder (templates, references, examples) are read only when the instructions point to them: keep `SKILL.md` short and put long material there.

## Writing a good one

1. Ask what the skill is for, with one or two real examples of when it should be used. If the person already gave them, do not ask again.
2. The description decides everything: say what it does AND when to use it, with the words a person would use ("when the person asks for release notes, a changelog, or what changed").
3. Instructions: numbered steps, what to check at the end, what never to do. Prefer examples to explanations.
4. Under about 300 lines. No secrets, keys or passwords, ever.
5. Commands that run by themselves when the skill starts (an exclamation mark followed by a command between backticks) only when really needed: the person must approve them.

## Improving one

Read it first. Keep what works; fix vague descriptions, missing steps, contradictions and length. Say in plain words what you changed.

## Where it goes

- In the app: Chat › Skill › New, or the "skill_save" action when you control the app.
- In a project, to share it with git: `.bitpull/skills/<name>/SKILL.md`.
