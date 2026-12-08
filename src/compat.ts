import type {
  AssertDetails, CreatedEntity, ErrorDetail, TestResultDocument, TestStatus,
} from "./schema";

/*
 * Type names exported by 1.x. They remain so that existing imports keep compiling.
 * `RunMetadata`, `EnvironmentDetails`, `FailureType` and `MongoReporterOptions` kept their names.
 */

/** @deprecated Use `TestResultDocument`. */
export type TestDocument = TestResultDocument;
/** @deprecated Use `CreatedEntity`. */
export type TestEntity = CreatedEntity;
/** @deprecated Use `ErrorDetail`. */
export type ErrorDetails = ErrorDetail;
/** @deprecated Use `AssertDetails`. */
export type AssertionDetails = AssertDetails;
/** @deprecated Use `TestStatus`. */
export type ReporterStatus = TestStatus;
/** @deprecated Use `ErrorDetail`. */
export type ReporterErrorSummary = ErrorDetail & { value?: unknown };
