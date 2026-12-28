# Agents Panel for OpenCode

[Français](README.fr.md)

An OpenCode plugin to create, edit and use your agents from a panel, without touching files. Works with local and hosted models.

<p>
  <img src="docs/panel.png" width="800" alt="The Agents panel beside a conversation">
</p>
<p>
  <img src="docs/form.png" width="800" alt="An agent's form: model, color, icon and rights">
</p>
<p>
  <img src="docs/spending.png" width="416" alt="Six agents of a conversation over three levels, each with its color and icon">
</p>

**[Watch the demo](docs/demo-en.mp4)** (64 seconds, no sound)

## Features

- **List of agents**: color, icon, model, role and origin. Built-in agents and those from `opencode.json` are there too.
- **One click to use an agent** in the conversation, with its model. A subagent cannot lead a conversation: clicking one hands it a task.
- **Create, edit, duplicate, delete**: name, description, role, model, thinking level, color, icon, and five plain rights (allowed, ask, blocked).
- **A color and an icon per agent**: 8 colors and 16 icons, with a preview. They show in the list, the tasks and the tree. Those of built-in agents are fixed. The icon is kept in the agent's file as a comment line (`# agents-panel icon: eye`), so the agent also works without the plugin.
- **Ready-made templates**: code reviewer, writer, tester.
- **Hand over a task**: the agent works in its own conversation. The panel shows how it is going, then its result.
- **Spending per agent**: a tree shows the main agent and every agent it calls, at every level, with state, tokens, cost and working time. Lines take the color of the calling agent. The total counts each agent once. Click a row to open that agent's conversation.
- **Stop an agent at work**: a button on its row stops it, along with every agent it started. Its conversation stays, and the agent that called it is told and goes on.
- **English and French**, following OpenCode's language. Light and dark themes.

## Install

You need OpenCode Desktop 2.6 or later, Git and Node.js.

```bash
git clone https://github.com/tazmen3/opencode-agents-panel.git
cd opencode-agents-panel
node install.mjs
```

Restart OpenCode, then choose **Enable** when it asks about “Agents Panel”. The plugin asks to send actions to the OpenCode server: it needs that to save your agents and hand them tasks.

To update, run `git pull`, then `node install.mjs` again.

Tested on Ubuntu with OpenCode 2.6.7. Not tested on macOS or Windows. OpenCode's interface API is still experimental: an OpenCode update can break the plugin.

## Use

Open a conversation, then click the blue **Agents** star at the top right. You can also type `/agents-panel`.

## Good to know

- Your agents are normal OpenCode files, in `~/.config/opencode/agents/` or in the project's `.opencode/agents/`. They keep working without the plugin.
- Before changing or deleting a file, the plugin keeps a copy in `~/.config/opencode/agents-panel-backups/`. Your comments and the settings it does not know stay in place.
- It never writes to `opencode.json`. Agents defined there are edited by hand, or duplicated.
- An agent that must not change anything must not run commands or start subagents either, or it can go through those. The form warns you. Blocking subagents also blocks opening or using another conversation and creating automations.
- Tokens count everything the model read and wrote, cache included. Time includes waiting for your answer. Agents can work at the same moment, so the total time can be longer than the time that passed.
- "Price unknown": OpenCode has no price for this model, for example a local one. "≥": part of the total has no known price. Costs are what OpenCode works out, not a bill.
- A forked conversation starts from zero. A deleted subagent leaves the total.
- Tools added by MCP servers or other plugins keep their own rules. The five rights do not block them.

## See also

[Context Panel](https://github.com/tazmen3/opencode-context-panel): see what fills your context and choose when OpenCode compacts it. Both plugins work side by side.

## Remove

Delete `~/.config/opencode/plugins/opencode-agents-panel`. Your agents stay.

## Develop

```bash
npm install
npm run check
npm test
npm run build
```

The interface is in `gui/`, reading and writing files in `src/`. To add a language, copy `gui/locales/en.json`.

## License

[Apache-2.0](LICENSE). Included code: [third-party licenses](THIRD_PARTY_LICENSES.md). Independent project, not affiliated with OpenCode.
