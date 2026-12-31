import type { ReactElement } from "react";
import { expect, it, vi } from "vite-plus/test";
import { ApprovalRequestId, EnvironmentId, ThreadId } from "@ryco/contracts";
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (value: unknown) => [value, vi.fn()],
}));
vi.mock("react-native", () => ({ Pressable: "Pressable", View: "View" }));
vi.mock("../../components/AppText", () => ({ AppText: "Text" }));
vi.mock("../../connection/environmentApi", () => ({ ensureEnvironmentApi: vi.fn(() => ({})) }));
vi.mock("./sessionActions", () => ({ respondToThreadUserInput: vi.fn(async () => {}) }));
import { OptionalQuestionsHeader } from "./OptionalQuestionsHeader";
import { respondToThreadUserInput } from "./sessionActions";

function elements(node: unknown): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const element = node as ReactElement<Record<string, unknown>>;
  const children = element.props.children;
  return [element, ...(Array.isArray(children) ? children : [children]).flatMap(elements)];
}

const question = (id: string) => ({
  requestId: ApprovalRequestId.make(id),
  nonBlocking: true,
  createdAt: "2026-12-31T00:00:00.000Z",
  questions: [
    { id: "0", header: "Question", question: "Audience?", options: [], multiSelect: false },
  ],
});
const props = {
  environmentId: EnvironmentId.make("fixture"),
  threadId: ThreadId.make("fixture"),
  disabled: false,
};

it("dismisses every optional question at once", async () => {
  const tree = elements(
    OptionalQuestionsHeader({ ...props, userInputs: [question("first"), question("second")] }),
  );
  expect(tree.some((entry) => entry.props.children === "2 optional questions")).toBe(true);
  const press = tree.find((entry) => entry.type === "Pressable")!;
  expect(press.props.disabled).toBe(false);
  (press.props.onPress as () => void)();
  await vi.waitFor(() => expect(respondToThreadUserInput).toHaveBeenCalledTimes(2));
  for (const requestId of ["first", "second"])
    expect(respondToThreadUserInput).toHaveBeenCalledWith(
      expect.objectContaining({ requestId, answers: {} }),
    );
});

it("stays away for a single question, and cannot dismiss from a cached thread", () => {
  expect(OptionalQuestionsHeader({ ...props, userInputs: [question("only")] })).toBeNull();
  const tree = elements(
    OptionalQuestionsHeader({
      ...props,
      disabled: true,
      userInputs: [question("first"), question("second")],
    }),
  );
  expect(tree.find((entry) => entry.type === "Pressable")!.props.disabled).toBe(true);
});
