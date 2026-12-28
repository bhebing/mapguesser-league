const API_KEY = Bun.env.MAPS_API_KEY;

if (!API_KEY) {
  console.error("MAPS_API_KEY is not set. See README.md.");
  process.exit(1);
}

// Fixed list of public files, so no request can reach anything else on disk.
const FILES = {
  "/": ["index.html", "text/html"],
  "/style.css": ["style.css", "text/css"],
  "/game.js": ["game.js", "text/javascript"],
  "/scoring.js": ["scoring.js", "text/javascript"],
  "/maps.js": ["maps.js", "text/javascript"],
};

function reply(body, type, status = 200) {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": `${type}; charset=utf-8`,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Cache-Control": "no-store",
    },
  });
}

const server = Bun.serve({
  port: Number(Bun.env.PORT) || 3000,
  development: false,
  fetch(request) {
    const { pathname } = new URL(request.url);

    if (request.method !== "GET") {
      return reply("Method not allowed", "text/plain", 405);
    }
    // The Maps key is always visible in the browser; restrict it in Google Cloud.
    if (pathname === "/config.js") {
      return reply(`export const apiKey = ${JSON.stringify(API_KEY)};`, "text/javascript");
    }
    if (!Object.hasOwn(FILES, pathname)) {
      return reply("Not found", "text/plain", 404);
    }

    const [file, type] = FILES[pathname];
    return reply(Bun.file(new URL(`./public/${file}`, import.meta.url)), type);
  },
});

console.log(`Listening on port ${server.port}`);
