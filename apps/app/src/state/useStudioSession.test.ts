import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/student.ts", () => ({ recordStudioSession: vi.fn().mockResolvedValue(true) }));

import { recordStudioSession } from "../api/student.ts";
import { useStudioSession } from "./useStudioSession.ts";

const mockedRecord = vi.mocked(recordStudioSession);

beforeEach(() => {
  vi.clearAllMocks();
  useStudioSession.setState({
    session: null,
    onBreak: false,
    activeTool: "",
    sessionMs: 0,
    sessionTools: [],
  });
});

describe("useStudioSession — per-session tracking", () => {
  it("accrues active time into the current session; enter resets it", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(90_000);
    expect(useStudioSession.getState().sessionMs).toBe(90_000);
    useStudioSession.getState().enter();
    expect(useStudioSession.getState().sessionMs).toBe(0);
  });

  it("collects tools used during the session, once each, in first-use order", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().setActiveTool("tuner");
    useStudioSession.getState().setActiveTool(""); // back to the lobby — not a tool
    useStudioSession.getState().setActiveTool("metronome");
    useStudioSession.getState().setActiveTool(""); // and a repeat visit stays deduped
    useStudioSession.getState().setActiveTool("tuner");
    expect(useStudioSession.getState().sessionTools).toEqual(["tuner", "metronome"]);
  });

  it("leave posts the finished session to the student model and resets", () => {
    useStudioSession.getState().enter();
    const startedAt = useStudioSession.getState().session!.startedAt;
    useStudioSession.getState().setActiveTool("tuner");
    useStudioSession.getState().accrue(150_000);
    useStudioSession.getState().leave();

    expect(mockedRecord).toHaveBeenCalledWith({
      startedAt,
      durationMinutes: 2.5, // 150 000 ms, rounded to one decimal
      tools: ["tuner"],
    });
    const s = useStudioSession.getState();
    expect(s.session).toBeNull();
    expect(s.sessionMs).toBe(0);
    expect(s.sessionTools).toEqual([]);
  });

  it("does not post sub-minute visits", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(30_000);
    useStudioSession.getState().leave();
    expect(mockedRecord).not.toHaveBeenCalled();
    expect(useStudioSession.getState().session).toBeNull();
  });
});
