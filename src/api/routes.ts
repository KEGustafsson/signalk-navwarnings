import type { Request, Response } from "express";
import type { WarningsAnswer } from "../foundation/model";
import { parseQuery, selectWarnings } from "./query";

type Handler = (req: Request, res: Response) => void;

interface Routes {
  get(path: string, handler: Handler): unknown;
}

/** The part of the server's plugin router used here. `access` is absent on older servers,
 *  where the routes stay admin-only. */
export interface RouterLike extends Routes {
  access?: (level: "readonly") => Routes;
}

export interface RoutesHost {
  /** Every warning shown with the coverage, or `undefined` while the plugin is stopped. */
  answer(): WarningsAnswer | undefined;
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
}
