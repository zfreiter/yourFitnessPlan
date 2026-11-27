const start = require("../../scripts/android-workout-template-fixture.cjs");
const {main, assertCompleted} = require("../../scripts/verify-android-workout-templates.cjs");

describe("template Android verification safety", () => {
  const runtime = globalThis as any;
  let originals: any;
  beforeEach(() => {
    originals = ["__DEV__", "__r", "__androidWorkoutTemplatePersistence"].map(key => [key, Object.getOwnPropertyDescriptor(runtime, key)]);
  });
  afterEach(() => {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(runtime, key, descriptor);
      else delete runtime[key];
    }
  });
  it("rejects production before resolving modules or replacing an existing report", () => {
    runtime.__DEV__ = false;
    const getModules = jest.fn(); runtime.__r = Object.assign(() => {}, {getModules});
    const previous = runtime.__androidWorkoutTemplatePersistence = {state: "preserved"};
    expect(() => start(new Map(), () => {})).toThrow("development runtime required");
    expect(getModules).not.toHaveBeenCalled();
    expect(runtime.__androidWorkoutTemplatePersistence).toBe(previous);
  });
  it("refuses overlapping verification without replacing its report", () => {
    runtime.__DEV__ = true; runtime.__r = () => {};
    const previous = runtime.__androidWorkoutTemplatePersistence = {state: "running"};
    expect(() => start(new Map(), () => {})).toThrow("already running");
    expect(runtime.__androidWorkoutTemplatePersistence).toBe(previous);
  });
  it("inspects status without fetching or executing a new fixture", async () => {
    const run = jest.fn().mockResolvedValue({state: "inspected"}), fetch = jest.fn();
    await main(["--status"], {run, fetch});
    expect(fetch).not.toHaveBeenCalled();
    expect(run.mock.calls[0][0]).not.toContain("startAndroidWorkoutTemplateVerification");
    expect(run.mock.calls[0][0]).toContain("__androidWorkoutTemplateQuery");
  });
  it.each([
    {state: "running"},
    {state: "completed", results: []},
    {state: "failed", message: "Native error"},
  ])("rejects incomplete native evidence: %j", result => {
    expect(() => assertCompleted(result)).toThrow("Android template verification failed");
  });
});
