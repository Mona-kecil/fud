const key = process.env.GEMINI_API_KEY;
if (!key) throw new Error("GEMINI_API_KEY is not set. Run through `deadbolt run`.");
const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", {
  headers: { "x-goog-api-key": key },
});
if (!response.ok) throw new Error(`models.list http ${response.status}`);
const { models } = (await response.json()) as {
  models: { name: string; supportedGenerationMethods?: string[] }[];
};
for (const model of models)
  if (/flash/.test(model.name) && model.supportedGenerationMethods?.includes("generateContent"))
    console.log(model.name.replace(/^models\//, ""));
export {};
