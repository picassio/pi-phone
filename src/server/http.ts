/**
 * The HTTP server's one request handler: the API (`http/api.ts`), artifacts, the sign-in pages, extensions' browser
 * modules, and the web app's own files. Each part lives in `http/`; this file routes a request to it and turns what it
 * throws into an answer.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, normalize, sep, extname } from "node:path";
import { Auth } from "./auth.ts";
import { describe, HttpError } from "./errors.ts";
import { createApi } from "./http/api.ts";
import { artifact } from "./http/artifacts.ts";
import { extensionFile } from "./http/extension-routes.ts";
import { chordFile, intelligentUiFile, katexFile, serveApp, serveFile, TYPES, VENDOR, WEB } from "./http/assets.ts";
import { type HttpOptions, json } from "./http/io.ts";
import { join as joinPage, login, recover, sharePage } from "./http/sign-in.ts";
import { themeFile } from "./http/theme-routes.ts";
import { loopLabel } from "./loop-watch.ts";
import type { PocketApp } from "./app.ts";

/**
 * A request as the loop watch names it (PP-606): its method and path, never its query (a sign-in's token), and a long
 * part of the path (an invite's code, a share's key) left out.
 */
const requestLabel = (method: string | undefined, path: string) =>
    `${method ?? "GET"} ${path
        .split("/")
        .map((part) => (part.length > 24 ? "…" : part))
        .join("/")}`;

/**
 * The one address besides its own the app page may send to (PP-189): OpenAI's realtime calls endpoint, where the page
 * posts a voice call's SDP offer with the call's short-lived key. Nothing else on OpenAI's site (in tests, the fake
 * OpenAI's).
 */
function voiceConnect(app: PocketApp): string[] {
    return [`${app.voice.endpoints.api}/realtime/calls`];
}

export function createHandler(options: HttpOptions) {
    const { app } = options;
    const auth = new Auth(app.config);

    app.restart = options.restart;
    const api = createApi(options, auth);

    return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
        const url = new URL(request.url ?? "/", "http://pocket.local");

        loopLabel(requestLabel(request.method, url.pathname));

        try {
            let path: string;

            try {
                path = decodeURIComponent(url.pathname);
            } catch {
                throw new HttpError(400, "Bad path");
            }

            const parts = path.split("/").filter((part) => part !== "");

            response.setHeader("x-content-type-options", "nosniff");

            if (parts[0] === "api") {
                return await api(request, response, url, parts.slice(1));
            }

            // An artifact's page, and the sandboxed frame that runs a reply's HTML (`http/artifacts.ts`).
            if (parts[0] === "a") {
                return await artifact(app, response, parts.slice(1), auth.user(request), url.searchParams);
            }

            // An extension module's browser module, for the people it is for (`extension-web.ts`).
            if (parts[0] === "x" && parts[1] !== undefined) {
                return extensionFile(app, request, response, parts.slice(1), auth.user(request));
            }

            // A theme's files, for everyone signed in (`themes.ts`): not the folders under web/themes/ as they are.
            if (parts[0] === "themes") {
                return themeFile(app, request, response, parts.slice(1), auth.user(request));
            }

            if (parts[0] === "vendor" && parts[1] === "intelligent-ui") {
                const file = intelligentUiFile(parts.slice(2));

                if (file !== undefined) {
                    response.setHeader("access-control-allow-origin", "*");

                    return await serveFile(request, response, file, TYPES[extname(file)] ?? "application/octet-stream");
                }
            }

            if (parts[0] === "vendor" && parts[1] === "katex") {
                const file = katexFile(parts.slice(2));

                if (file !== undefined) {
                    return await serveFile(request, response, file, TYPES[extname(file)] ?? "application/octet-stream");
                }
            }

            if (parts[0] === "vendor" && parts[1] === "chord") {
                const file = chordFile(parts.slice(2));

                if (file !== undefined) {
                    return await serveFile(request, response, file, "text/javascript; charset=utf-8");
                }
            }

            if (parts[0] === "vendor" && parts[1] !== undefined && VENDOR[parts[1]] !== undefined) {
                return await serveFile(
                    request,
                    response,
                    VENDOR[parts[1]]!,
                    parts[1].endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8",
                );
            }

            if (parts[0] === "login" && (request.method === "GET" || request.method === "POST")) {
                return await login(auth, request, response, url);
            }

            if (parts[0] === "recover" && parts.length === 1 && request.method === "POST") {
                return await recover(app, auth, request, response);
            }

            if (parts[0] === "join" && parts[1] !== undefined) {
                return await joinPage(app, auth, request, response, parts[1]);
            }

            // Shares from other apps (the manifest's share target): pi-phone's service worker (web/sw.js) is for push
            // notifications only and does not take them, so they reach the server, which knows nowhere to put them.
            if (parts[0] === "share" && request.method === "POST") {
                return sharePage(response);
            }

            // The web app: index.html for app routes, files from web/ otherwise.
            if (parts.length === 0 || parts[0] === "s") {
                return serveApp(response, request.headers["x-pocket-base"] as string | undefined, voiceConnect(app));
            }

            const file = normalize(join(WEB, ...parts));

            if (!file.startsWith(WEB + sep)) {
                throw new HttpError(404, "Not found");
            }

            if (file === join(WEB, "index.html")) {
                return serveApp(response, request.headers["x-pocket-base"] as string | undefined, voiceConnect(app));
            }

            return await serveFile(request, response, file);
        } catch (error) {
            const status = error instanceof HttpError ? error.status : 500;

            if (status === 500) {
                console.error(error);
            }

            if (response.headersSent) {
                response.end();

                return;
            }

            json(response, status, {
                error: describe(error),
            });
        }
    };
}
