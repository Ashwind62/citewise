/**
 * The API contract shared by apps/api and apps/web.
 * Request schemas are validated on the server; response types are used by the client.
 * Changing a shape here is a breaking change for both sides — the typechecker will tell you where.
 *
 * Imports are extensionless on purpose: this package is consumed as TypeScript source by
 * both Next.js (transpilePackages) and the API bundler, with moduleResolution "Bundler".
 */
export * from "./auth";
export * from "./documents";
export * from "./chat";
export * from "./errors";
