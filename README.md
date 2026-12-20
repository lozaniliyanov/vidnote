# vidnote

vidnote turns a YouTube link or a video file into a Markdown note and keeps the note in a folder on your computer.
It can also describe a video without keeping anything, and it finds the notes you kept.
It runs on your computer with your own Gemini API key: there is no account and no server of the publisher.

## What you need

- Claude Code, or the Claude desktop app.
- Node.js 22 or later. Claude Code starts the add-on with `node`, so `node` must be on the PATH. Check with `node --version`.
  The Claude desktop app for macOS and Windows ships its own Node.js, according to the MCPB README.
- A Gemini API key of your own. The steps are below.

## Install

Pick the one that matches how you use Claude.

### In the terminal (Claude Code)

```
claude plugin install vidnote --marketplace lozaniliyanov/vidnote
```

This adds the marketplace and installs the add-on. It needs Claude Code 2.1.292 or later. The add-on loads in a new
session, or after `/reload-plugins`.

Inside a Claude Code session you can type the same thing as a command:

```
/plugin install vidnote --marketplace lozaniliyanov/vidnote
```

### In the desktop app, the Code tab

The Code tab is Claude Code. The documentation of Claude Code says that a plugin is installed there from the `+`
menu beside the prompt box, with "Add plugins" or "Plugins > Browse plugins". The documentation does not say how that
browser adds a marketplace that is not Anthropic's; the address of this one is `lozaniliyanov/vidnote`.
A plugin installed at user scope in the terminal, in the desktop app's local sessions or in the VS Code extension is
available in the other two on the same computer.

### In the desktop app, the chat side

Download `vidnote.mcpb` from the folder `servers/` of this repository and open it with the Claude desktop app for
macOS or Windows. The app shows an installation dialog (MCPB README). The dialog asks for the settings below.

## Make a Gemini key

1. Open https://aistudio.google.com/apikey and sign in with a Google account.
2. Accept Google's terms. A new user gets a default project and a key.
3. If you already have a Google Cloud account, AI Studio makes no default project: import a project, then create a
   key. An imported project may need verification before it gets the free tier.
4. Copy the key. A new key can take up to one minute to work; if the first call answers 401, wait a minute and try again.

Source: https://ai.google.dev/gemini-api/docs/api-key, read 19 December 2026.

## Set the key

Set the key in the add-on's settings, never in the chat. A key typed in the chat becomes part of the conversation.

- Claude Code: type `/plugin`, open the tab Installed, select vidnote and choose Configure. Or give the setting when
  you install: `claude plugin install vidnote --marketplace lozaniliyanov/vidnote --config vidnote.gemini_api_key=<your key>`.
  A key typed on a command line stays in the shell's history: the first way keeps it out.
- The desktop app, chat side: the installation dialog asks for it. Change it later in the add-on's settings there.

In Claude Code the add-on's tools appear only after the key is set: the install prints where to set it. Set it, then
start a new session. If the add-on runs with no key, `absorb` and `look` stop and say where to set it.

## The three settings

| Setting | What it is | Default |
|---|---|---|
| `gemini_api_key` | Your key from https://aistudio.google.com/apikey. Required. Kept as a sensitive value. | none |
| `notes_folder` | The folder of the notes. It is made when the first note is written. | `vidnote-notes` in your home folder |
| `plenty_first` | Try the models with the most free calls a day first, instead of the models with the best notes. | false |

## The four tools

Say it to Claude in your own words.

- `absorb`: turn a link or a video file into a kept note. Example: "Absorb https://www.youtube.com/watch?v=dQw4w9WgXcQ".
- `look`: describe a video, or a time range of a link, and keep nothing. Example: "Look at this video and tell me what the
  presenter shows between 2:00 and 5:30".
- `search_notes`: find the kept notes that hold a text. Example: "Which of my notes mention Kubernetes?".
- `read_note`: read one kept note. Example: "Read the note you just found".

A link is a YouTube address (`youtube.com`, `www.youtube.com`, `m.youtube.com`, `youtu.be`). A file is an absolute path to
an `.mp4`, `.mov` or `.webm` file. A time range works on a link only.

## Where the notes go

Each note is one Markdown file in the notes folder, named `<date>-<video id>.md` for a link and `<date>-<file name>.md` for
a file. The folder is yours: the add-on does no sync. If you want your notes on more than one computer, point the folder
at a folder that your own sync tool keeps. The add-on also keeps a small file of state, `.vidnote/state.json`, in your
home folder: the models it found usable on your key.

## What goes to Google

The video, or the link to it, and your question go to Google's Gemini with your key. Nothing goes to the publisher of
this add-on: it collects nothing and sends nothing to anyone else. The add-on never lowers a Gemini safety setting.

## What a free key gives

In Google's own words, from https://ai.google.dev/gemini-api/docs/pricing (read 20 December 2026):

> Start building free of charge with generous limits, then scale up with prepaid and pay-as-you-go pricing for your production-ready applications.

From https://ai.google.dev/gemini-api/docs/rate-limits (read 20 December 2026):

> Rate limits are applied per project, not per API key. Requests per day (RPD) quotas reset at midnight Pacific time.

> Specified rate limits are not guaranteed and actual capacity may vary.

The limits differ by model and change over time: read them for your key in Google AI Studio. The same pricing page has a
row "Used to improve our products": for the free tier it says Yes, for the paid tier No. When a free call count is spent,
the add-on tells you which model it was and when to try again.

## Which model answered

Each result of `absorb` and `look` lists the models it tried, in order, with the result and the seconds of each. Ask
Claude which model wrote a note, or why another model did not answer.

If a busy hour left you a note by a lesser model, ask Claude to absorb the link again. The add-on then asks only the
models better than the one that wrote your note, and it replaces the note only when a new one is written. A note by the
best model is not written again: delete its file first. This works for a link, not for a file.

For a bug report, start Claude Code with `claude --debug=mcp`. The add-on's log lines are then in the debug log of that
session, `~/.claude/debug/<session-id>.txt` (documentation of Claude Code, "Debug your configuration"). The log lines
name models, statuses and times. They hold no key, no question and no text of a note. The add-on keeps no log file of
its own.

## Terms

- There is no warranty. The software is provided as it is (see the licence).
- You must be 18 or older.
- You accept Google's terms for the Gemini API, and you answer for the content you send and for your key.
- Unlawful content is forbidden.
- A billed key is recommended to users in the EEA, Switzerland and the UK.

## Licence

MIT. See `LICENSE`.
