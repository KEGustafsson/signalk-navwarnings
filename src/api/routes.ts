import type { Request, Response } from "express";
import type { WarningsAnswer } from "../foundation/model";
import { parseQuery, selectWarnings } from "./query";

type Handler = (req: Request, res: Response) => void;

interface Routes {
  get(path: string, handler: Handler): unknown;
}

/** The part of the server's plugin router used here. `access` is absent on older servers,
 *  where the routes stay admin-only. Routes added to the router itself are admin-only. */
export interface RouterLike extends Routes {
  access?: (level: "readonly") => Routes;
  put?: (path: string, handler: Handler) => unknown;
}

export type SourceSwitch =
  { ok: true } | { ok: false; status: 404 | 409 | 500 | 503; error: string };

export interface RoutesHost {
  /** Every warning shown with the coverage, or `undefined` while the plugin is stopped. */
  answer(): WarningsAnswer | undefined;
  /** Switches a source on or off in the saved settings and reads with them. */
  setSource?(id: string, enabled: boolean): Promise<SourceSwitch>;
}

const STOPPED = { error: "signalk-navwarnings is not running; no warnings were checked" };

/**
 * Plan §7.3, under `/plugins/signalk-navwarnings/v1`. Every answer that lists
 * warnings carries the coverage of each source and the notice (invariants 3, 6).
 */
export function registerRoutes(router: RouterLike, host: RoutesHost): void {
  const routes = typeof router.access === "function" ? router.access("readonly") : router;
  const withAnswer =
    (handle: (answer: WarningsAnswer, req: Request, res: Response) => void): Handler =>
    (req, res) => {
      const answer = host.answer();
      if (answer === undefined) {
        res.status(503).json(STOPPED);
        return;
      }
      handle(answer, req, res);
    };

  routes.get(
    "/v1/warnings",
    withAnswer((answer, req, res) => {
      const parsed = parseQuery(req.query);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      res.json({ ...answer, warnings: selectWarnings(answer.warnings, parsed.query) });
    })
  );
  routes.get(
    "/v1/warnings/:key",
    withAnswer((answer, req, res) => {
      const warning = answer.warnings.find((w) => w.key === req.params.key);
      if (warning === undefined) {
        res.status(404).json({
          error: "no such warning from a source that is read",
          coverage: answer.coverage
        });
        return;
      }
      res.json({ warning, coverage: answer.coverage, notice: answer.notice });
    })
  );
  routes.get(
    "/v1/sources",
    withAnswer((answer, _req, res) => {
      res.json({ sources: answer.coverage, notice: answer.notice });
    })
  );
  // Switching a source changes the plugin's settings: on the router itself, so only an
  // administrator may, never through `access("readonly")`.
  const setSource = host.setSource;
  if (typeof router.put === "function" && setSource !== undefined) {
    router.put("/v1/sources/:id", (req, res) => {
      const body: unknown = req.body;
      // Exactly {"enabled": boolean}: any other field would be saved in the settings too.
      const only =
        typeof body === "object" &&
        body !== null &&
        !Array.isArray(body) &&
        Object.keys(body).length === 1 &&
        "enabled" in body;
      const enabled = only ? body.enabled : undefined;
      if (typeof enabled !== "boolean") {
        res.status(400).json({ error: 'the body must be {"enabled": true} or {"enabled": false}' });
        return;
      }
      void setSource(String(req.params.id), enabled).then(
        (done) => {
          const answer = host.answer();
          res
            .status(done.ok ? 200 : done.status)
            .json(done.ok ? { sources: answer?.coverage ?? [] } : { error: done.error });
        },
        (e: unknown) => res.status(500).json({ error: String(e) })
      );
    });
  }
}
