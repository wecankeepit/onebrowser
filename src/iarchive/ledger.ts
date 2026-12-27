/**
 * Card AB1d: the loan ledger over the store's `iarchive_loans` table (migration 081). One row for each loan the route may have taken; never any page text.
 */
import type { Store } from "../store/index.ts";
import type { LoanLedger } from "./lifecycle.ts";

export function storeLoanLedger(store: Store): LoanLedger {
  return {
    add: (item, request, createdAt, expiresAt) => store.addIaLoan(item, request, createdAt, expiresAt),
    update: (id, patch) => store.updateIaLoan(id, patch),
    rows: (states) => store.iaLoans(states),
  };
}
