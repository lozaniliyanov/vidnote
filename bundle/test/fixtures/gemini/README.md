# Gemini answers for the tests

Recorded answers of Google's Gemini API, copied unchanged from the author's earlier project, where they were recorded
for its own client tests. Each names its kind: captured live (with its date), or a documented body that is inferred.

- `gemini-200.json`: captured live 2026-12-05 (a completed interaction); edited capture: the thought signature is redacted.
- `gemini-400.json`: captured live 2026-12-05 (an unknown parameter).
- `gemini-400-recitation.json`: inferred; the code and the message of a live answer of 2026-12-20 (`400 recitation`,
  one model's answer blocked), as the add-on's failure text gave them, in the body form of `gemini-400.json`. The raw
  body was not captured.
- `gemini-400-badkey.json`: captured live 2026-12-05 (a bad key: 400 in the top-level array form).
- `gemini-404.json`: captured live 2026-12-05 (an unknown model).
- `gemini-429-rate-limit.json`: inferred; a documented table, the body written from it (aistudio.google.com/docs/api-errors, read 2026-12-05).
- `gemini-503.json`: inferred; the same documented table.
- `gemini-403.json`: inferred; the same documented table.
- `gemini-404-retired.json`: captured live 2026-12-06 (a retired model: 404 `not_found` that names the successor); the
  whole capture, `{recorded, model, call, status, headers, body}`, unedited.
- `gemini-503-busy.json`: captured live 2026-12-06 (high demand, `Retry-After: 30`); whole capture, unedited.
- `gemini-429-daily.json`: captured live 2026-12-06 (the free daily count spent, "per day" in the message,
  `Retry-After` to midnight Pacific); whole capture, unedited.
- `gemini-models-list.json`: captured live 2026-12-14 (`GET /v1beta/models?pageSize=1000`: 70 models, one page;
  `models/genie-4` has no `supportedGenerationMethods`); edited capture: the body alone, without its `recorded`,
  `status` and `headers`.
