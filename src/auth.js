import * as oidc from "openid-client";

const GOOGLE = "https://accounts.google.com";

/** Sign-in with Google (OpenID Connect, authorization code flow with PKCE). */
export function createAuth({ clientId, clientSecret, redirectUri, issuer = GOOGLE, discoveryOptions }) {
  let config;

  async function getConfig() {
    // Remembered only on success, so a network error does not block sign-in for good.
    config ??= await oidc.discovery(
      new URL(issuer),
      clientId,
      clientSecret,
      undefined,
      discoveryOptions,
    );
    return config;
  }

  return {
    /** The Google page to visit, and the checks to keep in the browser until the return. */
    async start() {
      const settings = await getConfig();
      const checks = {
        state: oidc.randomState(),
        nonce: oidc.randomNonce(),
        verifier: oidc.randomPKCECodeVerifier(),
      };
      const url = oidc.buildAuthorizationUrl(settings, {
        redirect_uri: redirectUri,
        scope: "openid email profile",
        state: checks.state,
        nonce: checks.nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(checks.verifier),
        code_challenge_method: "S256",
        prompt: "select_account",
      });
      return { url: url.href, checks };
    },

    /** Verifies the return from Google and gives the identity claims. */
    async finish(search, { state, nonce, verifier }) {
      if (!state || !nonce || !verifier) throw new Error("Missing sign-in checks");
      const url = new URL(redirectUri);
      url.search = search;
      const tokens = await oidc.authorizationCodeGrant(await getConfig(), url, {
        expectedState: state,
        expectedNonce: nonce,
        pkceCodeVerifier: verifier,
        idTokenExpected: true,
      });
      return tokens.claims();
    },
  };
}
