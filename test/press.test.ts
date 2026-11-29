import { describe, expect, it } from "vitest";
import { HOLD_MS, createPress } from "../web/src/voice/press.js";

// A fake microphone and clock: start/stop flip `on`, the log records the calls in order.
const setup = () => {
  let t = 0;
  let on = false;
  const log: string[] = [];
  const press = createPress(
    {
      start: () => {
        on = true;
        log.push("start");
      },
      stop: () => {
        on = false;
        log.push("stop");
      },
      active: () => on,
    },
    () => t,
  );
  return { press, log, wait: (ms: number) => (t += ms), end: () => (on = false) };
};

describe("mic button: click or hold", () => {
  it("a click starts listening and leaves it on; the next click stops it", () => {
    const { press, log, wait } = setup();
    press.down();
    wait(80);
    press.up();
    expect(log).toEqual(["start"]);
    wait(2000);
    press.down();
    press.up();
    expect(log).toEqual(["start", "stop"]);
  });
  it("a hold stops listening on release", () => {
    const { press, log, wait } = setup();
    press.down();
    wait(HOLD_MS);
    press.up();
    expect(log).toEqual(["start", "stop"]);
  });
  it("after the service ends by itself, the next click starts again", () => {
    const { press, log, wait, end } = setup();
    press.down();
    wait(50);
    press.up();
    end(); // a pause: the speech service ended the recognition
    press.down();
    wait(50);
    press.up();
    expect(log).toEqual(["start", "start"]);
  });
  it("cancel stops, and a release after it does nothing more", () => {
    const { press, log, wait } = setup();
    press.down();
    press.cancel();
    wait(1000);
    press.up();
    expect(log).toEqual(["start", "stop"]);
  });
});
