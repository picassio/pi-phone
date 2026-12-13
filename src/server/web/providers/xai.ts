/**
 * xAI's Agent Tools API (https://docs.x.ai/developers/tools/web-search): the hosted `web_search` tool on the Responses
 * endpoint `POST https://api.x.ai/v1/responses`, on the newest Grok the xAI sign-in lists (`xai-responses.ts`), with the
 * key of the Pi sign-in. Recency, the count, and domains are asked for in the prompt: xAI's filter fields are not
 * verified, and an unknown one fails the search. (The older Live Search, `search_parameters` on chat completions,
 * answers 410.) Ported from pi-web-access's `xai-search.ts` (MIT).
 */
import { splitDomains } from "../http.ts";
import type { SearchProvider } from "../types.ts";
import { newestGrok, xaiResponses } from "../xai-responses.ts";

const RECENCY_LABEL = { day: "past 24 hours", week: "past week", month: "past month", year: "past year" } as const;

const provider: SearchProvider = {
    id: "xai",
    name: "xAI Grok web search",
    site: "https://console.x.ai",
    key: { kind: "pi", provider: "xai" },
    async search(search, { key, models }) {
        const model = newestGrok(models ?? []);
        const domains = splitDomains(search.domains);
        const instructions = [
            "Search the web and answer using only what the web results say.",
            "Cite your sources inline.",
            search.recency ? `Prefer sources from the ${RECENCY_LABEL[search.recency]}.` : "",
            `Prefer around ${search.numResults} distinct sources.`,
            domains.include.length === 0 ? "" : `Only use sources from: ${domains.include.slice(0, 100).join(", ")}.`,
            domains.exclude.length === 0 ? "" : `Do not use sources from: ${domains.exclude.slice(0, 100).join(", ")}.`,
        ]
            .filter((line) => line !== "")
            .join(" ");
        const { answer, results } = await xaiResponses({
            key: key ?? "",
            model,
            input: `${instructions}\n\n${search.query}`,
            tools: [{ type: "web_search" }],
            count: search.numResults,
            signal: search.signal,
        });

        return { answer, results };
    },
};

export default provider;
