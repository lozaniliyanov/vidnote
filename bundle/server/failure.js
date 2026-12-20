// The six steps of a call and the one text of a failure.
export const STEPS = Object.freeze(["key", "source", "upload", "gemini", "check", "write"]);

const oneLine = (text) => String(text).replace(/\s*[\r\n]+\s*/g, " ").trim();

// A failure of `absorb` or `look`: a step, a source (none at step `key`) and one line of detail.
export class Failure extends Error {
  constructor({ step, source, detail }) {
    if (!STEPS.includes(step)) throw new Error(`step must be one of ${STEPS.join(", ")}, got "${step}"`);
    if (step === "key" && source !== undefined) throw new Error("source must be left out at step key");
    if (step !== "key" && (typeof source !== "string" || source === "")) throw new Error(`source is required at step ${step}`);
    if (typeof detail !== "string" || oneLine(detail) === "") throw new Error("detail must be a non-empty text");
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
    if (typeof fault !== "string" || oneLine(fault) === "") throw new Error("fault must be a non-empty text");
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
