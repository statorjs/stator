/** What sign-in writes to a session's claims: enough for middleware to gate
 *  on, and nothing a page should trust without reading the row again. */
export interface Claims {
  userId: string
  role: string
}

// The app's claims, said once. Every read of a session's claims is typed by
// it: `sender()`, a flow's `who.claims()`, `request.claims()`, `setClaims`.
declare module '@statorjs/stator/machine' {
  interface Register {
    claims: Claims
  }
}
