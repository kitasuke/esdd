// Project configuration: the parts of the checker a project narrows or extends without forking it.
// The CLI loads it from a TypeScript module (--config <file>, default export) before any check runs.
// Every field is optional; an empty config is the method as documented.

import type { BindingsPlatform } from "./bindings.ts";
import type { DesignDocLabels } from "./design.ts";
import type { DigestLabels } from "./digest.ts";

export interface EsddConfig {
  /** A closed actor vocabulary. Omitted, actor is an open vocabulary */
  actors?: string[];
  /** The default condition sets per input kind (field / option), for a team that names conditions in its own words */
  inputConditions?: Partial<Record<"field" | "option", string[]>>;
  /** Markers that also count as an unanswered question, besides TBD / TODO / FIXME / UNRESOLVED */
  pendingMarkers?: string[];
  /** Bindings platforms besides the built-in web, by platform name */
  platforms?: Record<string, BindingsPlatform>;
  /**
   * How an IR's source.sources entry is recognized as a design doc: its label starts with one of these
   * (case-insensitive). Default ["design doc"]. The PRD check compares these entries with the frame's design_docs
   */
  designDocLabels?: string[];
  /**
   * Words that mark a rule as an ordering or paging rule, and the words for each direction, added to the
   * built-in English ones (checks.ts checkRuleCases), for a team that writes rules in its own language
   */
  ruleDirections?: {
    ordering?: string[];
    ascending?: string[];
    descending?: string[];
    next?: string[];
    previous?: string[];
  };
  /**
   * Words that mark a rule as a permission or uniqueness promise, added to the built-in English ones
   * (checks.ts checkRuleKinds): a rule that uses them and has no kind is asked for one
   */
  ruleKindWords?: Partial<Record<"permission" | "unique", string[]>>;
  /**
   * Words added to the built-in English ones (checks.ts checkOutcomes): vague words that leave an expected
   * result to the implementation, and words that say a transition changes nothing
   */
  outcomeWords?: Partial<Record<"vague" | "unchanged", string[]>>;
  /**
   * How the design doc check (--design, docs/pdd.md) finds the parts the method adds, for a team whose
   * template uses its own words: the headings of the behavior and open points sections, the open points
   * table's column names, and the markers of proposed rows and rows with no IR place yet
   */
  designDoc?: Partial<DesignDocLabels>;
  /** Labels of the approval digest (--digest), for approvers who read another language */
  digest?: Partial<DigestLabels>;
  /**
   * Platform names of a routing file (--routing, docs/routing.md). Omitted fields keep the defaults:
   * platforms backend / codegen / web / android / ios / e2e, server ["backend"], client ["web"],
   * verification "e2e"
   */
  routing?: {
    /** Every platform a work item may name */
    platforms?: string[];
    /** Platforms whose work the client work waits for (the API and its implementation) */
    server?: string[];
    /** Platforms the generator writes; the verdict is about these */
    client?: string[];
    /** The platform of the verification work that runs after server and client work are out */
    verification?: string;
  };
}

let current: EsddConfig = {};

/** Sets the configuration for this process. Tests reset it with configure({}) */
export function configure(config: EsddConfig): void {
  current = config;
}

export function config(): EsddConfig {
  return current;
}
