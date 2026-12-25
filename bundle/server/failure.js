// The errors that a user sees, and their text.
import { endSentence, oneLine } from "./util.js";

// A failure of `absorb` or `look`: a step, a source (none at step `key`) and one line of detail.
export class Failure extends Error {
  constructor({ step, source, detail }) {
    super(oneLine(detail).trim());
    this.name = "Failure";
    this.step = step;
    this.source = source;
    this.detail = this.message;
  }
}

// The same failure with one more sentence at the end of its detail.
export function extended({ step, source, detail }, sentence) {
  return new Failure({ step, source, detail: `${endSentence(detail)} ${sentence}` });
}

// A refusal of `search_notes` or `read_note`: they have no step.
export class Refusal extends Error {
  constructor(fault) {
    super(oneLine(fault).trim());
    this.name = "Refusal";
    this.fault = this.message;
  }
}

export function failureText(tool, error) {
  if (error instanceof Refusal) return `${tool} refused: ${error.fault}`;
  if (error.step === "key") return `${tool} failed at step key: ${error.detail}`;
  return `${tool} failed at step ${error.step} for ${error.source}: ${error.detail}`;
}
