// dsh-video-player — host half.
//
// Registers a real DSH settings namespace (shows up in the left Settings menu,
// next to "Pet") that controls the player source: Stash base URL, channel,
// link, and starting scene. It also serves GET/POST /api/dsh-video-player/config
// so the browser player reads the settings page and pushes back quick changes
// made in the floating window. Everything else about the player is client-side.

import { installSettingsSection, settingsNamespace } from "@deepseek-ai/dsh-settings";
import z from "schemastery";

export const name = "dsh-video-player";
export const inject = ["webServer"];

const NS = settingsNamespace("dsh-video-player");

const DEFAULTS = {
  base: "http://host.docker.internal:9999",
  channel: "stash",
  url: "",
  scene: 1,
};

const schema = z.object({
  base: z.string().default(DEFAULTS.base),
  channel: z.string().default(DEFAULTS.channel),
  url: z.string().default(DEFAULTS.url),
  scene: z.number().step(1).min(0).default(DEFAULTS.scene),
});

const JSON_HEADERS = { "content-type": "application/json" };

function writeJson(res, status, body, headers = {}) {
  res.writeHead(status, { ...JSON_HEADERS, ...headers });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req, maxBytes = 65536) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk;
    size += buffer.length;
    if (size > maxBytes) {
      req.destroy();
      return null;
    }
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text === "") return null;
  try {
    const parsed = JSON.parse(text);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// Named export (no `export default`): DSH's bundle loader unwraps a default
// export to the bare function, which silently drops `inject`/`name`. Named
// exports keep the whole namespace (apply + inject + name), exactly like the
// dsh-pet host bundle.
export function apply(ctx) {
  let source = () => ({ ...DEFAULTS });

  const section = () => {
    try {
      return { ...DEFAULTS, ...(source() || {}) };
    } catch {
      return { ...DEFAULTS };
    }
  };

  installSettingsSection(ctx, NS, schema, { ...DEFAULTS }, {
    setSource: (s) => {
      source = s;
    },
    onChange: () => {
      // The route below serves source() on demand; nothing else to do here.
    },
  });

  const route = {
    kind: "exact",
    path: "/api/dsh-video-player/config",
    handler: (req, res) => {
      if (req.method === "GET") {
        writeJson(res, 200, section());
        return;
      }
      if (req.method === "POST") {
        readJsonBody(req).then((patch) => {
          const settings = ctx.get("settings", false);
          if (!settings) {
            writeJson(res, 500, { ok: false, error: "settings service unavailable" });
            return;
          }
          const clean = {};
          for (const key of Object.keys(DEFAULTS)) {
            if (key in patch) clean[key] = patch[key];
          }
          return Promise.resolve(settings.update(NS, clean)).then(
            () => writeJson(res, 200, { ok: true, config: section() }),
            (error) => writeJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
          );
        }).catch((error) => {
          writeJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
        });
        return;
      }
      writeJson(res, 405, { ok: false, error: "method not allowed" });
    },
  };

  ctx.effect(() => {
    const dispose = ctx.webServer.register(route);
    return () => {
      dispose();
    };
  }, "dsh-video-player: routes");
}
