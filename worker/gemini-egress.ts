// fud-gemini: forwards fud-api's Gemini requests from a region Gemini serves.
// It has no public route and holds no key; fud-api sends the key header through its binding.
const GEMINI_HOST = "generativelanguage.googleapis.com";

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.protocol !== "https:" || url.hostname !== GEMINI_HOST)
      return new Response(null, { status: 404 });
    return fetch(request);
  },
};
