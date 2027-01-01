import { recomputeVariance } from "./books.js";
import { entityFilterFor } from "./router.js";
import { state } from "./state.js";

/**
 * Show one entity's figures, or every entity's. Returns whether it changed.
 * The picker, a deep link and Back all come through here.
 */
export function chooseEntity(asked: string | undefined): boolean {
  const next = entityFilterFor(asked, state.ledger.entities?.entities ?? []);
  if (state.entityFilter === next) return false;
  state.entityFilter = next;
  // The per-page account chips are a narrowing *within* an entity, so they
  // are cleared: keeping a chip from another entity would silently show
  // nothing and look like a bug.
  state.reconcileAccounts = [];
  state.checkAccounts = [];
  state.varianceAccounts = [];
  // The comparison is built from the accounts, so it has to be built again.
  recomputeVariance();
  return true;
}
