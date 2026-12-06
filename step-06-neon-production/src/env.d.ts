declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    // Injected by Hyperdrive at run time; the Worker never sees a raw Neon URL.
    HYPERDRIVE: { connectionString: string };
  }
}
