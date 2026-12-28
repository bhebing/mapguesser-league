import { createAuth } from "../src/auth.js";
import * as oidc from "openid-client";
import { SignJWT, exportJWK, generateKeyPair } from "jose";

/** A minimal local stand-in for Google's sign-in service. */
export async function startIdentityProvider(user) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "test", alg: "RS256", use: "sig" };
  const codes = new Map();

  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const issuer = `http://localhost:${server.port}`;
      if (url.pathname === "/.well-known/openid-configuration") {
        return Response.json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
        });
      }
      if (url.pathname === "/jwks") return Response.json({ keys: [jwk] });
      if (url.pathname === "/authorize") {
        const code = crypto.randomUUID();
        codes.set(code, Object.fromEntries(url.searchParams));
        const back = new URL(url.searchParams.get("redirect_uri"));
        back.searchParams.set("code", code);
        back.searchParams.set("state", url.searchParams.get("state"));
        return Response.redirect(back.href, 302);
      }
      if (url.pathname === "/token") {
        const form = new URLSearchParams(await request.text());
        const grant = codes.get(form.get("code"));
        codes.delete(form.get("code"));
        const challenge = await oidc.calculatePKCECodeChallenge(form.get("code_verifier") ?? "");
        if (!grant || grant.code_challenge !== challenge || grant.redirect_uri !== form.get("redirect_uri")) {
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        }
        const idToken = await new SignJWT({ nonce: grant.nonce, email_verified: true, ...user.current })
          .setProtectedHeader({ alg: "RS256", kid: "test" })
          .setIssuer(issuer)
          .setAudience("client")
          .setIssuedAt()
          .setExpirationTime("5m")
          .sign(privateKey);
        return Response.json({ access_token: "x", token_type: "bearer", id_token: idToken });
      }
      return new Response(null, { status: 404 });
    },
  });

  return {
    stop: () => server.stop(true),
    authFor: (baseUrl) =>
      createAuth({
        clientId: "client",
        clientSecret: "secret",
        redirectUri: `${baseUrl}/auth/callback`,
        issuer: `http://localhost:${server.port}`,
        discoveryOptions: { execute: [oidc.allowInsecureRequests] },
      }),
  };
}
