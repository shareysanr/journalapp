import { NextFunction, Request, Response } from "express";
import { logger } from "../config/logger";
import { findOrCreateByCognitoSub } from "../services/userService";
import { claimsMcpIssuer, createMcpTokenVerifier } from "../utils/mcpToken";
import { requireAuth } from "./requireAuth";

let verifyMcpToken: ((token: string) => string) | undefined;

function getMcpTokenVerifier(): (token: string) => string {
  if (!verifyMcpToken) {
    const publicKey = process.env.MCP_TOKEN_PUBLIC_KEY;
    if (!publicKey) {
      throw new Error("MCP_TOKEN_PUBLIC_KEY is not set");
    }
    verifyMcpToken = createMcpTokenVerifier(publicKey);
  }
  return verifyMcpToken;
}

// Accepts tokens signed by the Clarity MCP server as well as Cognito tokens.
// Use it only on routes the MCP server may read. requireAuth, which guards every
// other route, rejects MCP tokens.
export async function requireAuthOrMcp(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  if (!claimsMcpIssuer(token)) {
    return requireAuth(req, res, next);
  }

  let sub: string;
  try {
    sub = getMcpTokenVerifier()(token);
  } catch (err) {
    // Log only the message: verifier errors can carry the token's contents.
    const reason = err instanceof Error ? err.message : "unknown";
    logger.warn({ event: "mcp_auth_failed", path: req.path, reason }, "Unauthorized request");
    return res.status(401).json({ error: { message: "Unauthorized" } });
  }

  const user = await findOrCreateByCognitoSub(sub);
  req.auth = { sub, userId: user.id };
  logger.info({ event: "mcp_auth_verified", userId: user.id, sub, path: req.path });
  next();
}
