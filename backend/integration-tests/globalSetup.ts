import { execFileSync } from "child_process";
import { assertLocalTestDatabase, TEST_DATABASE_URL } from "./testDatabase";

export default function setup() {
  assertLocalTestDatabase(TEST_DATABASE_URL);
  // Creates the database if it is missing. An explicit DATABASE_URL takes
  // precedence over the one in .env, because dotenv keeps existing variables.
  execFileSync("npx", ["prisma", "migrate", "deploy"], {
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    stdio: "inherit"
  });
}
