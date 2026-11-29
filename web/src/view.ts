// Three views, no router library: the hash decides. #/evals is "How it was tested"; #/admin is the audit log (its link shows only for the admin).
/** The pages of the app. */
export type View = "ask" | "evals" | "admin";
/** The view a location hash names. Anything that is not #/evals or #/admin is the ask page, so an unknown hash still shows it. */
export const viewOf = (hash: string): View => (hash.startsWith("#/evals") ? "evals" : hash.startsWith("#/admin") ? "admin" : "ask");
