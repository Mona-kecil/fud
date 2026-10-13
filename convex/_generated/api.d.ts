/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as alertRules from "../alertRules.js";
import type * as apple from "../apple.js";
import type * as bca from "../bca.js";
import type * as emailBody from "../emailBody.js";
import type * as emailPayload from "../emailPayload.js";
import type * as grab from "../grab.js";
import type * as groupSuggestion from "../groupSuggestion.js";
import type * as groups from "../groups.js";
import type * as http from "../http.js";
import type * as inboundEmails from "../inboundEmails.js";
import type * as klikbca from "../klikbca.js";
import type * as money from "../money.js";
import type * as monthData from "../monthData.js";
import type * as owner from "../owner.js";
import type * as parsers from "../parsers.js";
import type * as payee from "../payee.js";
import type * as push from "../push.js";
import type * as pushSubscriptions from "../pushSubscriptions.js";
import type * as spending from "../spending.js";
import type * as spendingRules from "../spendingRules.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  alertRules: typeof alertRules;
  apple: typeof apple;
  bca: typeof bca;
  emailBody: typeof emailBody;
  emailPayload: typeof emailPayload;
  grab: typeof grab;
  groupSuggestion: typeof groupSuggestion;
  groups: typeof groups;
  http: typeof http;
  inboundEmails: typeof inboundEmails;
  klikbca: typeof klikbca;
  money: typeof money;
  monthData: typeof monthData;
  owner: typeof owner;
  parsers: typeof parsers;
  payee: typeof payee;
  push: typeof push;
  pushSubscriptions: typeof pushSubscriptions;
  spending: typeof spending;
  spendingRules: typeof spendingRules;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
