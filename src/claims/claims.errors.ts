import { Literals, String, TaggedError, Unknown } from "effect/Schema"

export class PackageVersionError extends TaggedError<
  PackageVersionError,
  { readonly brand: unique symbol }
>()("PackageVersionError", { cause: Unknown }) {}

export const isPackageVersionError = (
  error: unknown,
): error is PackageVersionError => error instanceof PackageVersionError

export class SaveFailure extends TaggedError<
  SaveFailure,
  { readonly brand: unique symbol }
>()("SaveFailure", {
  operation: Literals(["stage", "stat", "commit"]),
  cause: Unknown,
}) {}

export const isSaveFailure = (error: unknown): error is SaveFailure =>
  error instanceof SaveFailure

export class SidecarValidationError extends TaggedError<
  SidecarValidationError,
  { readonly brand: unique symbol }
>()("SidecarValidationError", { message: String }) {}

export class FrontmatterValidationError extends TaggedError<
  FrontmatterValidationError,
  { readonly brand: unique symbol }
>()("FrontmatterValidationError", { message: String }) {}
