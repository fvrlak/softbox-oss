// @vitest-environment node
import { expect, it, vi } from "vitest";
import { routeVoiceCommand } from "../../src/hosted/voice";
const input = {
  transcript: "open Calendar",
  apps: [
    { appId: "calendar-id", name: "Calendar" },
    { appId: "notes-id", name: "Notes" },
  ],
  focusedAppId: "notes-id",
};
function answer(choice: string, confidence = 1) {
  return {
    type: "choice",
    choice,
    confidence,
    probabilities: { [choice]: confidence },
  };
}
function provider(
  action = "open_app",
  target = "app_0",
  multiple = 0,
  confidence = 1,
) {
  return vi.fn<typeof fetch>().mockResolvedValue(
    new Response(
      JSON.stringify({
        answers: {
          action: answer(action, confidence),
          target: answer(target),
          multiple: { type: "noul", noul: multiple },
          extra_operation: { type: "noul", noul: 0 },
        },
      }),
    ),
  );
}
it("maps only provider choice IDs to supplied workspace apps", async () => {
  const request = provider();
  expect(await routeVoiceCommand(input, "test-private-key", request)).toEqual({
    kind: "action",
    command: { action: "open_app", appId: "calendar-id" },
  });
  const payload = JSON.parse(String(request.mock.calls[0][1]?.body));
  expect(payload.state.apps).toEqual([
    { option: "app_0", name: "Calendar", slug: null, focused: false },
    { option: "app_1", name: "Notes", slug: null, focused: true },
  ]);
  expect(payload.questions.action.criteria).not.toHaveProperty("delete_app");
  expect(payload.model).toBe("jev-1.13.0");
});
it.each([
  ["open_app", "app_900", 0, 1],
  ["delete_app", "app_0", 0, 1],
  ["open_app", "app_0", 0, 0.5],
  ["restart", "none", 0.95, 1],
  ["close_app", "app_0", 0, 1],
  ["open_app", "none", 0, 1],
] as const)(
  "refuses an invalid or uncertain command (%s, %s)",
  async (action, target, multiple, confidence) => {
    expect(
      (
        await routeVoiceCommand(
          input,
          "key",
          provider(action, target, multiple, confidence),
        )
      ).kind,
    ).toBe("clarify");
  },
);
it("can close the focused app and proposes power actions without executing them", async () => {
  expect(
    await routeVoiceCommand(input, "key", provider("close_app", "app_1")),
  ).toEqual({
    kind: "action",
    command: { action: "close_app", appId: "notes-id" },
  });
  expect(
    await routeVoiceCommand(input, "key", provider("restart", "none")),
  ).toEqual({ kind: "action", command: { action: "restart", appId: null } });
});
it("routes edits only to the focused app and never generates prompt text", async () => {
  expect(
    await routeVoiceCommand(input, "key", provider("edit_app", "app_1")),
  ).toEqual({
    kind: "action",
    command: { action: "edit_app", appId: "notes-id" },
  });
  expect(
    (await routeVoiceCommand(input, "key", provider("edit_app", "app_0")))
      .kind,
  ).toBe("clarify");
  expect(
    (
      await routeVoiceCommand(
        { ...input, focusedAppId: null },
        "key",
        provider("edit_app", "app_1"),
      )
    ).kind,
  ).toBe("clarify");
});
it("accepts the reported tell-Codex phrase despite uncertainty in the generic multiple-action check", async () => {
  const request = provider("edit_app", "app_1", 0.31);
  expect(
    await routeVoiceCommand(
      { ...input, transcript: "in Notes app tell codex to change bg to red" },
      "key",
      request,
    ),
  ).toEqual({
    kind: "action",
    command: { action: "edit_app", appId: "notes-id" },
  });
  request.mockResolvedValue(
    new Response(
      JSON.stringify({
        answers: {
          action: answer("edit_app"),
          target: answer("app_1"),
          multiple: { type: "noul", noul: 0.1 },
          extra_operation: { type: "noul", noul: 0.95 },
        },
      }),
    ),
  );
  expect(
    (
      await routeVoiceCommand(
        { ...input, transcript: "make this app red and restart the computer" },
        "key",
        request,
      )
    ).kind,
  ).toBe("clarify");
});
it("rejects malformed responses and never leaks provider errors", async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      new Response("private-key in provider error", { status: 401 }),
    );
  await expect(
    routeVoiceCommand(input, "private-key", request),
  ).rejects.toThrow("Reconnect your TypeSafe key");
  request.mockResolvedValue(new Response("not json"));
  await expect(
    routeVoiceCommand(input, "private-key", request),
  ).rejects.toThrow("unreadable");
  request.mockRejectedValue(new Error("Authorization: private-key"));
  await expect(
    routeVoiceCommand(input, "private-key", request),
  ).rejects.toThrow("could not reach TypeSafe");
});
