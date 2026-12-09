declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    CONFIRMATION_HMAC_SECRET: string;
    // Injected by Hyperdrive at run time; the Worker never sees a raw Neon URL.
    // Shared tenants share one database behind row-level security.
    HYPERDRIVE: { connectionString: string };
    // Enterprise tenants get their own Neon branch through a second config.
    HYPERDRIVE_ENTERPRISE: { connectionString: string };
    // Workers KV cache for company settings. Neon stays the source of truth.
    SETTINGS: KVNamespace;
    // Workers AI binding for bge-m3 embeddings (1,024 dimensions).
    AI: Ai;
  }
}
