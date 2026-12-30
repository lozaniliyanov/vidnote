# vidnote

Paste a YouTube link into Claude, or give it a video file, and get back a note you can keep: what was shown, what was
said, and the exact text on the screen, with timestamps. Claude talks the note through with you, and any later Claude
session finds it again by search.

vidnote runs on your own computer with your own Gemini API key. A free key is enough to start.

## What a note looks like

Each note is a Markdown file in a folder of yours. This is a part of one:

```markdown
---
title: "Open-Weight vs. Open-Source AI: What's the Difference?"
link: "https://www.youtube.com/watch?v=tIbaq35JIe8"
author: "IBM Technology"
length: "829 s"
model: "gemini-3.6-flash"
---

## Points

- 07:05
  Seen: Drawings are added on the left side: a cake slice labeled API, an ingredients list icon labeled WEIGHT, and a
  full recipe list icon labeled SOURCE.
  Heard: The speaker uses a chocolate cake analogy: receiving a slice represents an Open API; receiving the cake and
  ingredients list represents Open Weight; and receiving the cake, ingredients, and recipe represents Open Source AI.
```

A note has five sections:

- **Summary**: the video in a few lines.
- **Points**: what is seen and what is heard, in time order.
- **Names**: the tools, products, repositories and sites that the video names. Names of people are left out.
- **Unclear**: what the model could not read or hear, so you know where to look yourself.
- **Exact text**: the text on the screen, word for word.

## Install

You need Node.js 22 or later (`node --version`) and Claude Code 2.1.292 or later.

```
claude plugin install vidnote --marketplace lozaniliyanov/vidnote
```

Inside a session, type `/plugin install vidnote --marketplace lozaniliyanov/vidnote`.

For the chat side of the Claude desktop app on macOS or Windows, download `servers/vidnote.mcpb` from this repository
and open it with the app. The app brings its own Node.js.

The tests run on Linux, macOS and Windows. On macOS vidnote was not yet tried by hand.

To update: `claude plugin update vidnote@vidnote`.

## Get a Gemini key

1. Open https://aistudio.google.com/apikey and sign in with a Google account.
2. Accept the terms. A new user gets a project and a key. If you already use Google Cloud, import a project first.
3. Copy the key. A new key can take a minute to start working.

## Set the key

In Claude Code, type `/plugin`, open Installed, select vidnote, choose Configure and paste the key. Then start a new
session: the tools appear once the key is set. In the desktop app, the install dialog asks for the key.

Keep the key out of the chat, because a conversation is stored.

## Use it

Talk to Claude in your own words.

| Say | Tool | Result |
|---|---|---|
| "Absorb https://www.youtube.com/watch?v=dQw4w9WgXcQ" | `absorb` | A saved note |
| "Look at this link and tell me what the presenter shows between 2:00 and 5:30" | `look` | An answer, with nothing saved |
| "Which of my notes mention Kubernetes?" | `search_notes` | The notes that hold the word |
| "Read the note you just found" | `read_note` | The whole note |

vidnote takes YouTube links and `.mp4`, `.mov` and `.webm` files. A time range works on links.

A file goes to Gemini at its high resolution, so that small text in a screen recording can be read. In a video of 10
minutes or more, Gemini sees one picture every 4 seconds: something shown for a shorter time can be missing.

## Which model answers

Before the first video, vidnote finds out which Gemini models your key can use: it sends each one a clip of one second,
one after the other. That can take several minutes, at most one minute for each model, and your app can show which model
is being tested. Models that make pictures, speech or music are left out. Later it tests only new models, those that gave
no clear answer and, after 30 days, those that it refused, at most once a day. These calls count against your free calls
of the day, and on a paid key they cost money like any other call.

vidnote then asks Gemini to rank the models by the quality of their notes. That ranking is a guess: Gemini knows only the
names of the models and has not seen their notes. vidnote asks the first model of the ranking. If that model is busy or
its free calls for the day are spent, the next one answers, and Claude tells you which model wrote your note and why.

When a lesser model wrote the note, say "absorb it again" later. vidnote asks only the models ranked above the one that
wrote it, or all of them when that one is no longer ranked, and replaces the note when one of them answers. For a file,
it does so only when the video is as long as the one in the note, because two videos can have one file name. To have a
note by the first model written again, delete its file.

When every model is spent, vidnote names each one with its reason and says when to try again. Your saved notes stay as
they are.

## Settings

| Setting | What it does | Default |
|---|---|---|
| `gemini_api_key` | Your key. Required. Stored as a secret. | none |
| `notes_folder` | Where your notes go. Point it at a synced folder to have them on every computer. | `vidnote-notes` in your home folder |
| `plenty_first` | Ask the models with the most free calls a day first, instead of the best ones. | `false` |
| `minutes_per_model` | How long to wait for one Gemini model before the next one is asked: a number from 1 to 10. | `5` |

A note is named `<date>-<video id>.md` for a link and `<date>-<file name>.md` for a file. The ranking of the models is
kept in `.vidnote/state.json` in your home folder.

## Privacy

The video with its file name, or its link, and your question go to Google's Gemini with your key. For a link, vidnote
also reads the title, the author, the length and the date from YouTube. The author of vidnote receives nothing.

A video file is uploaded to Google, and vidnote deletes that copy as soon as the call ends, also when you cancel it or
close the app. When the server is killed at once or the delete fails, Google removes the copy by itself after 48 hours.

On the free tier, Google uses what you send to improve its products, and human reviewers may read it. On a paid key it
does not use it for that. In the European Economic Area, Switzerland and the United Kingdom, Google's terms apply the
data rules of a paid key to the free tier too (https://ai.google.dev/gemini-api/terms). The free limits differ by model
and reset at midnight Pacific time: see yours in Google AI Studio.

## Report a bug

Start Claude Code with `claude --debug=mcp` and run the call again. vidnote's lines are in
`~/.claude/debug/<session-id>.txt`: models, statuses, times, video ids and errors. Your key, your questions and the text
of your notes are never in them.

## Terms

- The software is provided as is, with no warranty.
- You accept Google's terms for the Gemini API. They ask you to be 18 or older, and you answer for your key and for what
  you send. Unlawful content is forbidden.
- Google's terms have a rule for whoever offers an app to other people in Europe: "You may use only Paid Services when
  making API Clients available to users in the European Economic Area, Switzerland, or the United Kingdom." They do not
  say whether it covers a tool like vidnote, which each user runs with their own key.

## Thanks

To [Claude Video](https://github.com/bradautomates/claude-video) (MIT): two phrases of the prompt for a note come from it.

## Licence

MIT. See `LICENSE`. The licences of the libraries in the pack stand beside their code and in
`bundle/THIRD-PARTY-NOTICES.md`.
