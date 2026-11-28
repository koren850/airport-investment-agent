// No test may reach the network. A test that needs fetch passes its own fake (the providers take `fetch` as an option).
globalThis.fetch = (() => {
  throw new Error("network disabled in tests: inject a fetch");
}) as typeof fetch;
