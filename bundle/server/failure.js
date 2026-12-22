// The errors that a user sees, and their text.
import { oneLine } from "./util.js";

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
