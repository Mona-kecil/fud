import { env } from "cloudflare:workers"
import { Effect, Layer, ManagedRuntime } from "effect"
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http"
import { consume, tick } from "./jobs.ts"
import { McpStateful, McpStateless } from "./mcp.ts"
import { ApiRoutes } from "./server-api.ts"
import { StoreMemory } from "./store-memory.ts"

const Enqueue = HttpRouter.add(
  "POST",
  "/__enqueue",
  Effect.gen(function*() {
    const body = { owner: "queue-owner", payment: { counterparty: "from-queue", amount: 5000 } }
    yield* Effect.promise(() => (env as unknown as Env).JOBS.send(body))
    return HttpServerResponse.jsonUnsafe({ queued: true })
  })
)

const Local = (env as unknown as Env).LOCAL_TESTING === "1" ? Enqueue : Layer.empty

const Routes = Layer.mergeAll(ApiRoutes, McpStateful, McpStateless, Local).pipe(
  Layer.provide(StoreMemory),
  Layer.provide(HttpServer.layerServices)
)

const memoMap = Layer.makeMemoMapUnsafe()
const app = HttpRouter.toWebHandler(Routes, { memoMap })
const jobs = ManagedRuntime.make(StoreMemory, { memoMap })

export default {
  fetch: (request: Request) => app.handler(request),
  scheduled: (_event: ScheduledController, _env: Env, ctx: ExecutionContext) => {
    ctx.waitUntil(jobs.runPromise(tick))
  },
  queue: async (batch: MessageBatch<unknown>) => {
    for (const message of batch.messages) {
      await jobs.runPromise(consume(message.body))
      message.ack()
    }
  }
} satisfies ExportedHandler<Env>

interface Env {
  readonly JOBS: Queue<unknown>
  readonly LOCAL_TESTING?: string
}
