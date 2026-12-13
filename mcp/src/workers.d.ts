/**
 * The few Workers runtime types this Worker names. It is type-checked with the browser's lib, like the app code it
 * shares (src/), so these stand in for @cloudflare/workers-types, which clashes with that lib.
 */

interface ExecutionContext<Props = unknown> {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
  readonly props: Props;
}

interface ExportedHandler<Env = unknown, _QueueMessage = unknown, _CfHostMetadata = unknown, Props = unknown> {
  fetch?(request: Request, env: Env, ctx: ExecutionContext<Props>): Response | Promise<Response>;
}

declare namespace Cloudflare {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface Env {}
}

declare module "cloudflare:workers" {
  export abstract class WorkerEntrypoint<Env = unknown, Props = unknown> {
    protected ctx: ExecutionContext<Props>;
    protected env: Env;
    fetch?(request: Request): Response | Promise<Response>;
  }
}
