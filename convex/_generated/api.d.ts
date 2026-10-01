/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as bca from "../bca.js";
import type * as emailBody from "../emailBody.js";
import type * as emailPayload from "../emailPayload.js";
import type * as http from "../http.js";
import type * as inboundEmails from "../inboundEmails.js";
import type * as owner from "../owner.js";
import type * as parsers from "../parsers.js";
import type * as transactions from "../transactions.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  bca: typeof bca;
  emailBody: typeof emailBody;
  emailPayload: typeof emailPayload;
  http: typeof http;
  inboundEmails: typeof inboundEmails;
  owner: typeof owner;
  parsers: typeof parsers;
  transactions: typeof transactions;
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
