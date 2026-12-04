export type Session = {
  user: { username: string } | null;
  csrf: string | null;
};
export type Link = { title: string; url: string };
export interface Profile {
  username: string;
  displayName: string;
  bio: string;
  location: string;
  theme: string;
  avatarUrl: string;
  links: Link[];
  premium?: boolean;
  musicUrl?: string | null;
  musicTitle?: string | null;
}
export interface Account {
  id: number;
  username: string;
  key: string;
  role: string;
  legacyPublished: boolean;
  email: string | null;
  pendingEmail: string | null;
  review: string;
  reviewReason: string;
  revision: number;
  blocked: boolean;
  deleting: boolean;
  billingEnabled: boolean;
  premium: boolean;
  premiumUntil: string | null;
  subscriptionState: string;
  hasCustomer: boolean;
  music: {
    id: string;
    title: string;
    state: string;
    reason: string;
    url: string | null;
  } | null;
}
interface Page<T> {
  items: T[];
  next: number | null;
}
export interface Overview {
  counts: Record<string, number>;
  deletions: {
    username: string;
    attempts: number;
    last_error: string | null;
  }[];
  audit: {
    action: string;
    reason: string;
    created_at: string;
    actor: string | null;
    target: string | null;
  }[];
}
type Report = {
  id: number;
  target_id: number;
  username: string;
  category: string;
  reason: string;
  created_at: string;
};
type User = Pick<
  Account,
  "id" | "username" | "review" | "blocked" | "deleting"
> & { music_state: string | null };
type Result<P extends string> = P extends
  "/api/session" | "/api/me/password" | "/api/auth/login" | "/api/auth/register"
  ? Session
  : P extends "/api/me" | "/api/me/avatar" | `/api/profiles/${string}`
    ? Profile
    : P extends "/api/account" | "/api/billing/refresh"
      ? Account
      : P extends "/api/admin/overview"
        ? Overview
        : P extends `/api/admin/users?${string}`
          ? Page<User>
          : P extends `/api/admin/reports?${string}`
            ? Page<Report>
            : P extends `/api/admin/users/${number}`
              ? { account: Account; profile: Profile }
              : P extends "/api/billing/checkout" | "/api/billing/portal"
                ? { url: string }
                : { message: string };
export type ApiOptions =
  | { method?: string; raw?: false; body?: unknown }
  | { method: string; raw: true; body: Blob };
export interface Api {
  (
    path: "/api/account",
    options: { method: "DELETE"; body: unknown },
  ): Promise<{ message: string }>;
  <P extends string>(path: P, options?: ApiOptions): Promise<Result<P>>;
}
export type Attributes = Record<
  string,
  string | number | boolean | null | undefined
>;
type Child = Node | string | number | null | undefined;
export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Attributes = {},
  ...children: (Child | Child[])[]
) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes))
    if (value !== null && value !== undefined && value !== false)
      node.setAttribute(key, value === true ? "" : String(value));
  for (const child of children.flat())
    if (child != null)
      node.append(child instanceof Node ? child : String(child));
  return node;
}
export interface FeatureContext {
  api: Api;
  element: typeof element;
  notify: (message?: string, error?: boolean) => void;
  getSession: () => Session;
  setSession: (session: Session) => void;
  renderNavigation: () => void;
  profileCard: (profile: Profile, preview?: boolean) => HTMLElement;
}
export function formValues(form: HTMLFormElement): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [name, v] of new FormData(form))
    if (typeof v === "string") values[name] = v;
  return values;
}
export function caught(value: unknown): Error & { status?: number } {
  return value instanceof Error
    ? value
    : new Error("Não foi possível concluir.");
}
