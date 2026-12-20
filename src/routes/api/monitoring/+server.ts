import * as env from "$app/env/private";
import { relayEnvelope } from "$lib/server/monitoring";
import type { RequestHandler } from "@sveltejs/kit";

export const POST: RequestHandler = ({ request }) => relayEnvelope(request, env.SENTRY_DSN);
