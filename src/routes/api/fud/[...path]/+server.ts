import { forward, rejectMethod } from "$lib/server/gateway";

export const GET = forward;
export const POST = forward;
export const HEAD = rejectMethod;
export const PUT = rejectMethod;
export const PATCH = rejectMethod;
export const DELETE = rejectMethod;
