// Three views, no router library: the hash decides. #/evals is "How it was tested"; #/admin is the audit log (its link shows only for the admin).
export type View = "ask" | "evals" | "admin";
export const viewOf = (hash: string): View => (hash.startsWith("#/evals") ? "evals" : hash.startsWith("#/admin") ? "admin" : "ask");
