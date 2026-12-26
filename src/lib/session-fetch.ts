/**
 * Issue #146: when the sign-in could not be renewed in time (a laptop waking up, a weak connection), the Supabase client
 * sends the call with the public key alone, as if nobody were signed in. The database refuses it ("permission denied for
 * function …") and the person sees "Something went wrong". Nothing in QlinicPal is open to people who are not signed in,
 * so such a call is not sent: it fails like any lost connection (10.06), and the next try carries the renewed sign-in.
 * Sign-in itself (/auth/v1) is left alone.
 */
export function sessionFetch(publicKey: string, send: typeof fetch = (...args) => fetch(...args)): typeof fetch {
  return (input, init) => {
    const address = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (/^\/(rest|storage|functions)\/v1\//.test(new URL(address).pathname)) {
      const authorization = new Headers(init?.headers).get("Authorization");
      if (!authorization || authorization === `Bearer ${publicKey}`) {
        // "Failed to fetch" is what errors.ts and error-report.ts know as a lost connection.
        return Promise.reject(new TypeError("Failed to fetch: the sign-in is not renewed yet"));
      }
    }
    return send(input, init);
  };
}
