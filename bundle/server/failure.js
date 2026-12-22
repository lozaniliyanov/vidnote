// The errors that a user sees, and their text.

const oneLine = (text) => String(text).replace(/\s*[\r\n]+\s*/g, " ").trim();

// A failure of `absorb` or `look`: a step, a source (none at step `key`) and one line of detail.
export class Failure extends Error {
  constructor({ step, source, detail }) {
    super(oneLine(detail));
    this.name = "Failure";
    this.step = step;
    this.source = source;
    this.detail = oneLine(detail);
  }
}

// A refusal of `search_notes` or `read_note`: they have no step.
export class Refusal extends Error {
  constructor(fault) {
    super(oneLine(fault));
    this.name = "Refusal";
    this.fault = oneLine(fault);
  }
}

export function failureText(tool, error) {
  if (error instanceof Refusal) return `${tool} refused: ${error.fault}`;
  if (error.step === "key") return `${tool} failed at step key: ${error.detail}`;
  return `${tool} failed at step ${error.step} for ${error.source}: ${error.detail}`;
}
