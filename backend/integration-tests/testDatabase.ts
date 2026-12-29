// Credentials from docker-compose.yml. They work only for the local container.
export const TEST_DATABASE_URL =
  "postgresql://journaluser:journalpassword@127.0.0.1:5432/journalapp_test";

// Integration tests migrate and empty their database, so refuse anything that is
// not a local database reserved for tests.
export function assertLocalTestDatabase(url: string | undefined): void {
  const { hostname, pathname, search } = new URL(url ?? "");
  const isLocal = ["127.0.0.1", "localhost"].includes(hostname);
  // Query parameters such as ?host= can override the host.
  if (!isLocal || !pathname.endsWith("_test") || search !== "") {
    throw new Error("Integration tests may only use a local database whose name ends in _test");
  }
}
