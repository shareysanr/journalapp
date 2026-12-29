// Prints a new Ed25519 key pair as environment variables. Saves nothing.
import { generateKeyPairSync } from "node:crypto";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const encode = (key, type) => key.export({ format: "der", type }).toString("base64");

console.log("# mcp-server/.env (secret)");
console.log(`MCP_TOKEN_PRIVATE_KEY=${encode(privateKey, "pkcs8")}`);
console.log("\n# backend/.env (not secret)");
console.log(`MCP_TOKEN_PUBLIC_KEY=${encode(publicKey, "spki")}`);
