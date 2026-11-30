import * as fs from "fs/promises";
import * as jsc from "bun:jsc";

const outputDir = process.env["GD_WEB_DECOMP_OUTPUT_DIR"];

let server = Bun.serve({
    routes: {
        "/node_module/*": async req => {
            let url = new URL(req.url);
            let path = url.pathname.replace("/node_module/", "");

            let modules = {
                monaco: "monaco-editor",
                fuse: "fuse.js",
            };

            for (let [fakePath, realPath] of Object.entries(modules)) {
                if (path.startsWith(`${fakePath}/`)) {
                    let file = Bun.file(`node_modules/${path.replace(`${fakePath}/`, `${realPath}/`)}`);
                    if (await file.exists()) {
                        return new Response(file, { headers: { "Content-Type": file.type } });
                    }
                }
            }

            return new Response(Bun.file("public/404.html"), { status: 404 });
        },

        "/:file": async req => {
            let file = Bun.file(`public/assets/${req.params.file}`);
            if (!(await file.exists())) return new Response(Bun.file("public/404.html"), { status: 404 });
            return new Response(file, { headers: { "Content-Type": file.type } });
        },

        "/": Bun.file("public/index.html"),
        "/:version/:binary/:function": async req => {
            if (req.params.function.endsWith(".json")) {
                let file = Bun.file(
                    `${outputDir}/${req.params.version}/${req.params.binary}/data/${req.params.function}`,
                );
                if (!(await file.exists())) return new Response(Bun.file("public/404.html"), { status: 404 });
                return new Response(file);
            }

            let html = await Bun.file("public/index.html").text();
            let inlinePseudocode = "";
            let data = Bun.file(
                `${outputDir}/${req.params.version}/${req.params.binary}/data/${req.params.function}.json`,
            );
            let jsonData = null;
            if (await data.exists()) {
                jsonData = await data.json();
                inlinePseudocode = jsonData.pseudocode;
            }

            return new HTMLRewriter()
                .on("body", {
                    element: body => {
                        body.prepend(
                            `
                                <script>
                                    window.presetData = {
                                        version: ${JSON.stringify(req.params.version)},
                                        binary: ${JSON.stringify(req.params.binary)},
                                        function: ${JSON.stringify(req.params.function)}
                                    };

                                    // improve load times on direct links by not fetching the json file, since we have it here
                                    window.firstLoadJsonData = ${JSON.stringify(jsonData)};
                                </script>

                                <div style="
                                    position: absolute;
                                    top: -10vh;
                                    left: -10vw;
                                    font-size: 2px;
                                ">
                                    ${inlinePseudocode}
                                </div>
                            `.trim(),
                            { html: true },
                        );
                    },
                })
                .on("meta", {
                    element: async meta => {
                        if (meta.getAttribute("property") == "og:description") {
                            meta.setAttribute(
                                "content",
                                `
                                    View the decompiled source of ${jsonData.name} from ${req.params.binary} at ${req.params.version}!
                                    0x${jsonData.start.toString(16)} to 0x${jsonData.end.toString(16)} (${jsonData.end - jsonData.start} bytes)
                                `.split("\n").map(line => line.trim()).join("\n"),
                            );
                        }

                        if (meta.getAttribute("property") == "og:image") {
                            jsc.setRandomSeed(jsonData.start);
                            meta.setAttribute("content", `data:image/png;base64,${await new Bun.Image("public/assets/favicon.png").rotate(Math.random() * 4).toBase64()}`);
                        }
                    },
                })
                .transform(new Response(html, {
                    headers: { "Content-Type": "text/html" },
                }));
        },

        "/:version/:binary/data.json": async req => {
            let versions = [];
            for (let folder of await fs.readdir(`${outputDir}`)) {
                if (await Bun.file(`${outputDir}/${folder}`).exists()) continue; // this is a file not a directory
                versions.push(folder);
            }

            versions.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));

            let binaries = [];
            for (let binary of await fs.readdir(`${outputDir}/${req.params.version}`)) {
                if (await Bun.file(`${outputDir}/${req.params.version}/${binary}`).exists()) continue; // this is a file not a directory
                if (!(await fs.exists(`${outputDir}/${req.params.version}/${binary}/data`))) continue; // no data subdirectory
                binaries.push(binary);
            }

            binaries.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));

            let functions = [];
            if (await fs.exists(`${outputDir}/${req.params.version}/${req.params.binary}/data`)) {
                for (let file of await fs.readdir(`${outputDir}/${req.params.version}/${req.params.binary}/data`)) {
                    if (!file.endsWith(".json")) continue;
                    functions.push(file.replace(".json", ""));
                }
            }

            functions.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));

            return new Response(JSON.stringify({ versions, binaries, functions }), {
                headers: { "Content-Type": "application/json" },
            });
        },

        "/:version/:binary/sitemap.xml": async req => {
            if (!(await fs.exists(`${outputDir}/${req.params.version}/${req.params.binary}/data`))) {
                return new Response(Bun.file("public/404.html"), { status: 404 });
            }

            let urls = [];
            for (let file of await fs.readdir(`${outputDir}/${req.params.version}/${req.params.binary}/data`)) {
                if (!file.endsWith(".json")) continue;
                urls.push(
                    encodeURI(
                        `https://${new URL(req.url).host}/${req.params.version}/${req.params.binary}/${file.replace(".json", "")}`,
                    ),
                );
            }

            return new Response(
                Bun.XML.stringify({
                    urlset: {
                        "@xmlns": "http://www.sitemaps.org/schemas/sitemap/0.9",
                        url: urls.map(url => {
                            return {
                                loc: url,
                            };
                        }),
                    },
                }),
                { headers: { "Content-Type": "application/xml" } },
            );
        },

        "/sitemap.xml": async req => {
            let urls = [];
            for (let version of await fs.readdir(`${outputDir}`)) {
                if (await Bun.file(`${outputDir}/${version}`).exists()) continue; // this is a file not a directory

                for (let binary of await fs.readdir(`${outputDir}/${version}`)) {
                    if (await Bun.file(`${outputDir}/${version}/${binary}`).exists()) continue; // this is a file not a directory
                    if (!(await fs.exists(`${outputDir}/${version}/${binary}/data`))) continue; // no data subdirectory

                    urls.push(encodeURI(`https://${new URL(req.url).host}/${version}/${binary}/sitemap.xml`));
                }
            }

            return new Response(
                Bun.XML.stringify({
                    sitemapindex: {
                        "@xmlns": "http://www.sitemaps.org/schemas/sitemap/0.9",
                        sitemap: urls.map(url => {
                            return {
                                loc: url,
                            };
                        }),
                    },
                }),
                { headers: { "Content-Type": "application/xml" } },
            );
        },

        "/*": req => new Response(Bun.file("public/404.html"), { status: 404 }),
    },

    port: process.env["PORT"],
    development: process.env["DEVELOPMENT"] == "true",
});

console.log(`Running server on port ${server.port}`);
