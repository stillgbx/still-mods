# still-mods

[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20me%20a%20coffee-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/stillgbx)

Personal Claude Code mods, in one plugin. Each feature can be switched on or off on its own.

![Plan bars with their costs over the context, cache, session and weekly meters, in Claude Desktop](docs/screenshot.png)

| Feature | Option | What it draws |
| --- | --- | --- |
| Plan progress | `planProgress` | Progress bars for multi-step tasks (stages, steps, subagent strips, sounds), above the prompt, on top |
| Agents pane | `agentsPane` | A pane with the main thread and a block per declared agent type, lit while one runs, what each one is asked, does and answers, a session log and the team's journal, with a demo |
| End-of-turn notice | `turnNotify` | When a turn ran longer than `turnNotifySeconds` (60 by default): the done sound and a toast, `Claude a terminé en 4 min 12 s · 0,82 $` over `modèle 2 min 30 s, outils 1 min 42 s · 68 tok/s`; the decision sound when a call waits on your approval |
| Git status | `gitStatus` | The status line under the prompt: branch, changed and new files, ahead/behind its upstream (`⎇ main · 3 modifiés · 1 nouveau · ↑1`) |
| Usage meters | `usageMeters` | Context, prompt cache, session (5-hour) and weekly limits, always at the bottom: the share used and the detail on one line, the bar under it |

Other options:

- `planEnforcement` (default `soft`): how hard Claude is held to its bars.
  - `strict`: a 4th change without a bar is refused once, a stale bar gets a reminder, and a turn that ends with an open bar is sent back.
  - `soft`: nothing is refused or sent back, but the 2nd change without a bar brings a reminder, repeated every 2nd change (at most 3 a turn) until a bar is open; a turn that made several changes with no bar is recalled with the next prompt.
  - `off`: no reminders; Claude uses the bars when it finds them useful.
- `sounds` (`soft`, `classic`, `off`; default `soft`): the sounds when a bar waits for a decision,
  fails or finishes. `soft` is still-mods' own (made by `tools/make-sounds.py`), `classic` plan-progress'.
- `agentsPane` (`auto`, `manual`, `off`; default `auto`): `auto` opens the Agents pane when a subagent
  starts, `manual` only with `/still-mods-agents`.
- `agentsSessionsDir` (default `_generated-ai-doc/sessions`): the folder, from the project root, that
  holds the team's session folders; the pane shows the newest one's `journal.md`. A project without
  that folder, or the option left empty, gets no session header and no journal; everything else works
  for any subagent.
- `timeZone` (default `Europe/Paris`), the zone of the 5-hour reset time.
- `palette` (default `default`): the colours of the bars and meters, see [Palettes](#palettes).
- `language` (`auto`, `en`, `fr`; default `auto`): the labels' language. `auto` follows Claude Code's `language` setting, then the system locale.

Change them with the `/still-mods` command, which works in the desktop Code tab too (it has no `/config` menu):

```
/still-mods                     show the options
/still-mods usageMeters off     switch a feature off
/still-mods timeZone Asia/Tokyo set a text option
/still-mods palette dracula     pick a palette
```

They are also rows in the terminal's `/config` menu. A plugin loaded from a folder has no such rows in
the desktop app, so `/still-mods` then writes the option in `~/.claude/settings.json` itself and touches
`.reload-stamp` (ignored by git) to reload the mod. The options are stored there:

```json
"pluginConfigs": { "still-mods": { "options": { "usageMeters": false } } }
```

## Palettes

The `palette` option colours what the mod draws, from popular editor themes:

| Palette | Variant | Source |
| --- | --- | --- |
| `default` | | still-mods' own colours |
| `catppuccin-mocha` | dark | [catppuccin/palette](https://github.com/catppuccin/palette) |
| `catppuccin-latte` | light | [catppuccin/palette](https://github.com/catppuccin/palette) |
| `dracula` | dark | [Dracula spec](https://draculatheme.com/spec) |
| `alucard` | light (Dracula's) | [Dracula spec](https://draculatheme.com/spec) |
| `night-owl` | dark | [sdras/night-owl-vscode-theme](https://github.com/sdras/night-owl-vscode-theme) |
| `synthwave-84` | dark | [robb0wen/synthwave-vscode](https://github.com/robb0wen/synthwave-vscode) |
| `tokyo-night` | dark (Storm) | [folke/tokyonight.nvim](https://github.com/folke/tokyonight.nvim) |

Each palette sets the plan bars' state colours (running, waiting, error, done) and the meters' fills
(green, orange, red), track and time marker, with every value taken from the theme's own repository.

- Only the mod's drawings change: a mod cannot restyle the app, so its text and background stay.
- A mod cannot tell whether the app is light or dark, so each palette names its variant: pick the
  one that matches the app.
- A knob's text stays white while it keeps a 3:1 contrast, and turns near black on a lighter fill
  (pastel palettes such as Catppuccin Mocha).

## Plan bars

Claude creates a bar for a multi-step task through the `plan_progress` tool (2 to 10 stages) and moves
it as it works. Up to 5 bars show at once; past that, finished ones go first.

- The fill is the share of finished steps; the pixel texture in it is decoration.
- Full-height lines mark stage boundaries, short ticks the steps.
- The knob names the stage at work, or the step at work for a one-stage todo list, with its count.
- A bar shows what its task cost: the session's cost since the bar opened, fixed when it is done,
  subagents included (two bars open at once each count the whole interval). The samples of
  `/still-mods-progress-demo` carry made-up costs. The amounts sit in a column before the percentage, on one line, or as the
  figure over its currency when the band is too narrow.
- The colour is the state: running, waiting for a decision, error, done (each with a sound, see `sounds`).

## Agents pane

`/still-mods-agents` opens or closes it (in `auto`, it opens by itself when a subagent starts).

- **Main thread**, on top: its model, its effort (low to max, as four cells), what it runs now, or
  idle.
- **One block per agent type**, whether an agent of it runs or not, grouped in a frame by where the
  type comes from: the project's (`.claude/agents`), the user's (`~/.claude/agents`), the built-in
  ones, then one frame per enabled plugin (its `agents/` folder and the paths its manifest names).
  The built-in types appear once the engine offers them to the model, at the first message.
  - Lit while an agent of the type runs: its model, its effort, the tool it runs and on what (a
    file, a command, a pattern), since when and how many calls; `×2` when two run.
  - Faint and dashed otherwise: what the type is for, or how its last run ended (done, failed,
    stopped), when and how long it took; `never run` for a type not used yet.
- **Exchanges**: a button for the main thread and one per agent. An agent's shows what it was asked
  (`main → role`), its calls, and its answer (`role → main`); the main thread's, what it sent to
  its agents and what came back.
- **Session log**: spawns, `SendMessage`s, answers, approvals waited on and failures, with the time;
  an agent's tool calls dimmed.
- **Session folder**, when the project keeps one: the newest folder under `agentsSessionsDir`, and
  which role files it holds (`brief.md`, `contrat.md`, `test.md`, `revue-ui.md`).
- **Team journal**, with it: the newest entries of its `journal.md`, read every 4 seconds, one per
  line as `HH:MM · role · type · #tag text`; `bloque`, `decision` and `resultat` are coloured.

The desktop Code tab draws the main thread and the blocks as a graph (an SVG picture, in the
`palette`'s colours: Opus in the waiting colour, Sonnet in the marker's, Haiku in the success
colour, Fable in the running one); the terminal draws the same as rows. The pane redraws on events
only, at most twice a second, so the picture does not flash: times are clock times, not running
counters.

The **Demo** button, at the top right, plays a made-up session: every kind of group, block and
state, agents calling tools, waiting for an approval, answering or failing, the exchanges and the
log filling in. What really happens meanwhile is still recorded, and comes back when the demo stops.

Agents started in another session are not listed (the journal, read from disk, shows them).

## Usage meters

One column each for the context, the session (5-hour) limit and the weekly limit: the title and the
share used, the reset time dimmed at the right (`↻ 32 min · 15:00`), and the bar under them. The
context shows the session's cost and its tokens instead (`3,42 $ · 210k / 1M`).

The cost is the engine's ledger for the session, at API prices: on a subscription it is what the
work would cost through the API, not what is billed. Where the host keeps no ledger it is left out.

The meters sit on as few rows as keep every title, figure and detail whole, the rows balanced: one
row of four on a wide band, two by two on a medium one, one per row on a phone.

Thin cuts split the session bar into its 5 hours and the weekly bar into its 7 days, counted from
the window's start: the fill against them tells whether usage keeps to the average. The context bar
has a cut at every 10 % from 50 %.

A **Cache** column (option `cacheMeter`) follows the context. Its figure is the share of the last
main-thread response's input the prompt cache served: green from 80 %, orange from 50 %, red under. A
drop means something broke the cache (tools, model or instructions changed). Its bar is the time the
cache has left since that response, draining, orange in its last 15 %: `chaud · 41 min`, then `froid`
once it expired, when the next message writes the whole context to the cache again. The lifetime is
the `cacheTtl` option (`1h` by default, or `5m`): the engine does not say it at any time.

Hovering a meter shows a card that explains it: the context's tokens and the session's cost; a limit's
window, its share used against the time gone and what that pace means, its reset and how to read the
bar; the cache's hit rate, when the last response came and when the cache expires. The surface shows
and hides the card itself (no hook runs); there is none without a pointer (a terminal without a mouse,
the mobile app).

The blue line is the time gone in the window. A fill short of it means the limit lasts until the
reset; a fill past it means usage runs ahead of time. The colour says the same: green at least 10
points behind the line (or under 10 % used), orange close to it or a little past, red more than 15
points past it, or at 90 % used whatever the time.

The engine reports only the 5-hour and weekly windows (and a gateway's spend limit): the per-model
weekly limit and the usage credits the desktop panel shows are not available to mods.

## Layout

- `hooks/register.tsx`: reads the options and registers the features that are on.
- `features/<feature>.tsx`: one feature, registering its own hooks.
- `features/settings.ts`: the `/still-mods` command, always on.
- `features/band.ts`: stacks the parts of the band above the prompt.
- `features/agents.tsx`: the Agents pane: the live state the hooks record, the one shown (live or the demo's), the graph and the rows.
- `features/git-status.ts`: the git status line, from `git status --porcelain=v1 -b` in the session's
  folder, at start, after each call that may change the tree, and every 15 seconds.
- `features/turn-notify.ts`: the end-of-turn notice. A mod cannot tell whether the app is in front,
  so the threshold is what keeps short answers silent.
- `features/i18n.ts`: the labels in English and French.
- `features/palettes.ts`: the colour palettes, each value taken from the theme's own repository.
- `sounds/<theme>/`: the sound themes; `tools/make-sounds.py` synthesizes `sounds/soft/`.

The engine follows `$` only into functions of the same file, so a feature keeps its hooks and the
functions they hand `$` to in its own file. An event hooked without a matcher can be hooked only once
in the whole plugin, so each feature hooks `session.start` with the matcher `{ isInteractive: [true, false] }`,
which takes every session.

Adding a feature: a file in `features/`, a `userConfig` field in `.claude-plugin/plugin.json`, a line
in `hooks/register.tsx`.

## Installing

The repository is a marketplace holding this one plugin (`.claude-plugin/marketplace.json`):

```
/plugin marketplace add stillgbx/still-mods
/plugin install still-mods@still-mods
```

The bars and meters draw on every surface: terminal, desktop, VS Code and the Claude mobile app
(when it follows a session, the mod runs where the session runs). Mobile draws no input fields, which
the mod does not use.

## Loading for development

Do not install it from the marketplace on the machine that loads the folder below, or it loads twice.


`CLAUDE_CODE_PLUGIN_DIRS` in the `env` block of `~/.claude/settings.json` points to this folder.
`CLAUDE_CODE_PLUGIN_DIR_WATCH=1` there too makes the desktop app watch it: saving a file reloads the
mod (without it, only a terminal session watches, and the desktop loads the mod at session start).

Check it with the engine's own CLI (the `claude` on PATH may be older):

```
claude plugin validate .claude-plugin/plugin.json   # the plugin and its hooks
claude plugin validate .                              # the marketplace
```

## Commands

- `/still-mods`: show or change the options.
- `/still-mods-agents`: open or close the Agents pane.
- `/still-mods-progress`: show or hide the bars.
- `/still-mods-progress-demo`: add a sample bar, one of 5 at random.
- `/still-mods-progress-clear`: remove every bar.
- `/still-mods-progress-sounds`: play the decision, error and done sounds of the current theme.

## Credits

still-mods started from the ideas and the work of two mods, combined here and extended:

- **[plan-progress](https://github.com/zycck/claude-mods)** by Kirill Serditov (MIT): the plan
  progress bars, their drawing, the `plan_progress` tool, the agent strips, the sounds and the rules
  that keep the bars up to date.
- **[usage-meter](https://github.com/HolyGrail/claude-mods)** by HolyGrail: the context and limit
  meters, the readings shared between sessions, the pace colours and the time marker.

The palettes take their values from the themes' own repositories: [Catppuccin](https://github.com/catppuccin/palette),
[Dracula and Alucard](https://draculatheme.com/spec), [Night Owl](https://github.com/sdras/night-owl-vscode-theme),
[SynthWave '84](https://github.com/robb0wen/synthwave-vscode) and [Tokyo Night](https://github.com/folke/tokyonight.nvim).

Their notices are in [NOTICE](NOTICE). still-mods itself is under the MIT License ([LICENSE](LICENSE)).
