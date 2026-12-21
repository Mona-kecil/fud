import { Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Head, Router, UiSchema } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import type { Summary } from "../model.ts"
import { Nav } from "./Nav.ts"
import { GetSummary, RecordPayment } from "./client.ts"
import { AppRoute } from "./routes.ts"

const PageMessage = UiSchema.TaggedEnum({
  ClickedRecord: {},
  SucceededRecord: { amount: Schema.Int },
  FailedRecord: { reason: Schema.String }
})

const page = (name: "Home" | "Month") =>
  Html.component({
    name,
    model: Schema.Struct({ notice: Schema.String }),
    message: PageMessage,
    queries: { summary: { query: GetSummary, args: () => ({}) } }
  }).make({
    init: () => ({ notice: "" }),
    update: {
      ClickedRecord: ($) =>
        $.run(
          RecordPayment.make({ payload: { counterparty: "Kopi", amount: 10000 } }).pipe(
            Command.match({
              onSuccess: (payment) => PageMessage.SucceededRecord({ amount: payment.amount }),
              onFailure: (error) => PageMessage.FailedRecord({ reason: error._tag })
            })
          )
        ),
      SucceededRecord: ($, { amount }) => $.evolve({ notice: `Recorded ${amount}` }),
      FailedRecord: ($, { reason }) => $.evolve({ notice: `Failed: ${reason}` })
    },
    head: () => [Head.title(name)],
    view: (h, model) => {
      const line = (value: Summary) =>
        h.p.attr("data-testid", "summary").children(
          `${value.owner} ${value.month}: spent ${value.spent} in ${value.count} payments`
        )
      return h.section(
        h.h1(name),
        AsyncResult.match(h.queries.summary, {
          onInitial: () => h.p.attr("data-testid", "loading").children("Loading"),
          onFailure: (failure) =>
            Option.match(failure.previousSuccess, {
              onNone: () => h.p("Summary failed"),
              onSome: ({ value }) => h.div(line(value), h.p.attr("data-testid", "stale").children("Saved copy"))
            }),
          onSuccess: ({ value }) => line(value)
        }),
        name === "Home" &&
          h.button.attr("data-testid", "record").disabled(h.isRunning(RecordPayment)).on("click", PageMessage.ClickedRecord())
            .children("Record 10000"),
        model.notice !== "" && h.p.attr("role", "status").children(model.notice)
      )
    }
  })

const HomePage = page("Home")
const MonthPage = page("Month")

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute }
})

export const App = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({ route: AppRoute }),
  message: AppMessage
}).make({
  init: ($) => ({ route: $.props.route }),
  update: ($, message) => AppMessage.match(message, { ChangedRoute: ({ route }) => ({ route }) }),
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route }))
  ],
  head: () => [Head.titleTemplate((title) => `${title} · fud`), HtmlHead.lang("id")],
  view: (h, { route }) =>
    h.div(
      Nav(h, { key: "nav" }),
      h.main(
        AppRoute.match(route, {
          Home: (route) => HomePage(h, { key: AppRoute.printPath(route) }),
          Month: (route) => MonthPage(h, { key: AppRoute.printPath(route) }),
          NotFound: () => h.h1("Not found")
        })
      )
    )
})
