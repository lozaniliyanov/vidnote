# Gemini answers for the tests

Answers of Google's Gemini API. "Recorded" means a real answer of the API, unchanged. The other files are edited from a
recording or written by hand, as each line says.

- `gemini-200.json`: edited from a recording. A completed answer; a placeholder stands for the thought signature.
- `gemini-400.json`: recorded. A request with an unknown parameter.
- `gemini-400-badkey.json`: recorded. A bad key; this error comes as a list, not as an object.
- `gemini-400-recitation.json`: written by hand. Google blocked one model's answer; the code and the message are those
  of a real answer, the form of the body is that of `gemini-400.json`.
- `gemini-403.json`: written by hand from Google's table of errors (https://aistudio.google.com/docs/api-errors). A
  request that the key may not make.
- `gemini-404.json`: recorded. An unknown model.
- `gemini-429-daily.json`: recorded, with its status and headers. The free calls of the day are spent; `Retry-After`
  runs until midnight Pacific time.
- `gemini-429-rate-limit.json`: written by hand from the same table. Too many requests in a short time.
- `gemini-503.json`: written by hand from the same table. The service is not available.
- `gemini-503-busy.json`: recorded, with its status and headers. High demand, with `Retry-After: 30`.
- `gemini-models-list.json`: edited from a recording. The list of models, 70 on one page; only the body is kept. The
  model `genie-4` has no `supportedGenerationMethods`.
