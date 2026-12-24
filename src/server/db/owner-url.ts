import { getConfig } from "../config";

/** The owner's connection string, for development tools that work across Companies. */
export function ownerDatabaseUrl(): string {
  const url = getConfig().migrationDatabaseUrl;
  if (!url) {
    throw new Error("MIGRATION_DATABASE_URL is required. See .env.example.");
  }
  return url;
}
