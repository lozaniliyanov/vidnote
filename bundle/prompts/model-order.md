# Order the models

An app turns videos into written notes with the Gemini API, on a free key with no billing. All these models passed
a video test on the key: {{names}}.

Give two orders of these models, first choice first. When a model's free calls end, the app takes the next.

- `best`: by the quality of the notes.
- `plenty`: by the number of free calls a day, the most first.

Answer with JSON only. Each list holds every name above once and nothing else:
{"best": ["<name>", "..."], "plenty": ["<name>", "..."]}
