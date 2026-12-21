// controxity-sdk 0.36.0 (Node.js types)
export interface InitOptions { key: string | undefined; url: string | undefined; version?: string; every?: number; root?: string; captureUncaught?: boolean; sourceMaps?: boolean; heartbeat?: boolean;
  /** An app on people's computers (a pub_ key) says "I'm up on this version" once per version, with a random install id only. Default true. */
  checkIn?: boolean;
  /** Send the shape of a failing request's input (key names and types, never values). Default true. */ captureInput?: boolean;
  /** Keep the last 20 steps (routes, fetch calls, events, step()) to send with an error, as codes only. Default true. */ breadcrumbs?: boolean;
  /** Send the error's message, every value masked ("Order <n> not found for <email>"). Default false (CONTROXITY_MESSAGES=on turns it on): masking can't tell a name written in plain words. */ messages?: boolean }
export function init(options: InitOptions): void;
export function check(): Promise<{ ok: boolean; why: string }>;
export function express(): (error: unknown, req: unknown, res: unknown, next: (error?: unknown) => void) => void;
export function nest(app: { useGlobalFilters(...filters: unknown[]): unknown; getHttpAdapter(): unknown }): void;
export function fastify(app: { addHook(name: string, fn: (...args: any[]) => unknown): unknown }): void;
/** input: what the failing code was given. Only its shape is sent: key names and types, never a value. */
export function captureError(error: unknown, options?: { where?: string; input?: unknown }): void;
/** Who it happened to: only a keyed one-way hash is sent, so a problem says how many people it reached. In a request,
    it holds for that request. */
export function setUser(id: string | number): void;
/** An error message with every value taken out: "Order 81723 not found for mary@example.com" → "Order <n> not found for <email>". */
export function mask(text: string): string;
/** Next.js instrumentation.ts: export const onRequestError = (...args) => require("controxity").nextOnRequestError(...args) */
export function nextOnRequestError(error: unknown, request: { method?: string; path?: string }, context: { routePath?: string; routeType?: string; routerKind?: string }): void;
/** What must always be true. A broken one is a problem in Controxity; nothing is thrown. Returns condition. */
export function expect(name: string, condition: unknown, options?: { input?: unknown; where?: string }): boolean;
/** Note a step (a short code, never a value), so an error after it shows how the app got there. */
export function step(name: string): void;
/** Each request its own steps, for a server Node's http doesn't start (those do it by themselves). Harmless elsewhere. */
export function trail(): (req: unknown, res: unknown, next: (error?: unknown) => void) => void;
/** A switch: on or off, as set in Controxity (off when it has never been set, or `default`). Pass a steady id for a share. */
export function flag(name: string, options?: { default?: boolean; id?: string | number }): boolean;
export type Shape = string | Shape[] | { [key: string]: Shape };
/** What a value looks like, without it: { items: "undefined", coupon: "string" }. */
export function shape(value: unknown): Shape;
export function captureClient(report: { message?: string; stack?: string; version?: string; component?: string; where?: string; platform?: "android" | "ios" | "huawei" | "windows" | "mac" | "linux" | "web"; crash?: boolean }): void;
/** An outside service by its name, with why when it fails: health("google_play", false, "high", "play-403"). */
export function health(code: string, ok: boolean, severity?: "high" | "medium" | "low", reason?: string): void;
/** The code captureError sends for an error: its own code, http-<status> from a status on it, or "timeout". */
export function codeOf(error: unknown): string;
export function event(name: string, count?: number): void;
export function report(body: { title?: string; what?: string; expected?: string; steps?: string }): Promise<string | null>;
/** Where the version with the fix runs: each place by the version it reports, each kind of phone by the versions it
 *  reported lately. has_fix is null when it can't be told (phones say their version only when they send something). */
export interface FixedIn {
  version: string; text: string; at: number;
  reach: "everywhere" | "some" | "none" | "unknown"; everywhere: boolean; running: string[]; waiting: string[];
  places: { place: string; platform: string; channel: string; versions: string[]; has_fix: boolean | null }[];
}
/** What Controxity posts to your app's server when problems change (App settings → Your app's own dashboard). */
export interface Update { event: "problems" | "test"; app: string; version: string; changed: Problem[] }

export interface Problem {
  code: string; exception: string; component: string; channel: string; platforms: string[]; frame: string; where: string;
  count: number; last: number; first: number; link: string; state: "open" | "fixed" | "ignored" | "came_back"; note: string; by: string; at: number; until: number;
  fixed_in: FixedIn | null; versions: Record<string, number>;
  /** Each version that reported it after it was marked fixed: "before" (an older build: a device that hasn't updated),
   *  "after" (a build with the fix: it came back), or "unknown" (no comparable version; "" is a report with none). */
  after_fix: Record<string, "before" | "after" | "unknown">;
}
/** Phones or browsers on a version, seen by your server with no error (so Controxity knows a fix reached them). */
export function clientVersion(platform: string, version: string, opts?: number | { count?: number; native?: string; runtime?: string }): void;
export function problems(): Promise<{ version: string; problems: Problem[] }>;
/** Is this post really from Controxity? The raw body, the X-Controxity-Signature header, and the secret. */
export function verifyUpdate(body: string | Buffer, signature: string | undefined, secret: string): boolean;
export function problemFor(list: Problem[], report: Error | { message?: string; stack?: string; component?: string }): Problem | null;
/** A kind of phone rolling out an over-the-air update in stages: give `version` to `percent` of phones, the rest stay on `previous`. */
export interface Rollout { platform: string; version: string; percent: number; state: "rolling" | "paused" | "halted" | "stopped" | "done"; previous: string }
export function rollouts(): Promise<Rollout[]>;
/** Does this phone get the update? The same phone always gets the same answer for a version, and keeps it as the share widens. */
export function inRollout(rollout: Rollout | undefined, deviceId: string): boolean;
export function flush(): Promise<void>;
export function shutdown(): Promise<void>;
