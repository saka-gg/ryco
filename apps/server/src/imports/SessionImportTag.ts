/**
 * The local history import's service tag and shape. The import itself (`SessionImport.ts`, with
 * the history readers and the fork checks) loads on first use (`SessionImportDeferred.ts`).
 *
 * @module SessionImportTag
 */
import type {
  SessionImportAdoptInput,
  SessionImportDiscoverInput,
  SessionImportError,
  SessionImportInput,
  SessionImportPage,
  SessionImportReconcileInput,
  SessionImportRecovery,
  SessionImportResult,
  SessionImportSource,
  SessionImportStore,
} from "@ryco/contracts";
import { Context, type Effect } from "effect";

export interface SessionImportShape {
  readonly sources: (input: {
    source: SessionImportSource;
  }) => Effect.Effect<readonly SessionImportStore[], SessionImportError>;
  readonly reconcile: (
    input: SessionImportReconcileInput,
  ) => Effect.Effect<SessionImportRecovery, SessionImportError>;
  readonly adopt: (
    input: SessionImportAdoptInput,
  ) => Effect.Effect<SessionImportResult, SessionImportError>;
  readonly discover: (
    input: SessionImportDiscoverInput,
  ) => Effect.Effect<SessionImportPage, SessionImportError>;
  readonly importSession: (
    input: SessionImportInput,
  ) => Effect.Effect<SessionImportResult, SessionImportError>;
}

export class SessionImport extends Context.Service<SessionImport, SessionImportShape>()(
  "ryco/SessionImport",
) {}
