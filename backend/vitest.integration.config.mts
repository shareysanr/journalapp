import { defineConfig } from "vitest/config";
import { TEST_DATABASE_URL } from "./integration-tests/testDatabase";

// Needs the local Postgres container (docker compose up -d postgres). Not run in CI.
export default defineConfig({
  test: {
    environment: "node",
    include: ["integration-tests/**/*.test.ts"],
    globalSetup: "integration-tests/globalSetup.ts",
    // Everything external is local or fake. These override the shell's values.
    env: {
      DATABASE_URL: TEST_DATABASE_URL,
      RABBITMQ_URL: "",
      OPENAI_API_KEY: "",
      COGNITO_REGION: "us-east-1",
      COGNITO_USER_POOL_ID: "us-east-1_test",
      COGNITO_CLIENT_ID: "test-client",
      COGNITO_CLIENT_SECRET: "test-secret",
      LOG_LEVEL: "silent"
    }
  }
});
