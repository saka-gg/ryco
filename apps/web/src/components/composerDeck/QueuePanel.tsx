// FILE: QueuePanel.tsx
// Purpose: The messages that wait for the turn to end, on the deck: steer, edit, remove one, or
//          drag it to another place.
// Layer: Composer
// Exports: QueuePanel

import { describeQueueHold, type FollowUpQueueRow } from "@ryco/client-runtime/state/message-queue";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  GripVerticalIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { flushSync } from "react-dom";

import { HeldSendStatus } from "../chat/HeldSendStatus";
import { QueuedMessagesWaitCaption } from "../chat/queuedMessagesWait";
import type { DeckQueue } from "./composerDeckContext";
import { dragStep } from "./deck.logic";
import { Act, DeckRow, dropBack, IconAct, Note, Spin } from "./deckParts";
import { RowList } from "./RowList";

/** How long a new order is shown on its own word, until the queue has it. */
const PLACED_MS = 4_000;

const sameRows = (ids: ReadonlyArray<string>, rows: ReadonlyArray<FollowUpQueueRow>) =>
  ids.length === rows.length && rows.every((row) => ids.includes(row.id));

/** Rows move only among those of their own kind (the node's, or this tab's). */
function roomAround(rows: ReadonlyArray<FollowUpQueueRow>, index: number) {
  const { source } = rows[index]!;
  let up = 0;
  while (rows[index - up - 1]?.source === source) up += 1;
  let down = 0;
  while (rows[index + down + 1]?.source === source) down += 1;
  return { up, down };
}

const isBusy = (row: FollowUpQueueRow) =>
  row.status === "queuing" || row.status === "moving" || row.status === "sending";

/**
 * Moves a row by its grip. The others make room as it passes their middle; let go, it glides the
 * rest of the way. The row is moved in the DOM while it is under the pointer, so the moves are
 * followed on the window, where they cannot be lost.
 */
function useRowDrag(input: {
  readonly rows: ReadonlyArray<FollowUpQueueRow>;
  readonly onPlace: DeckQueue["onPlace"];
}) {
  const { rows, onPlace } = input;
  const [order, setOrder] = useState<ReadonlyArray<string> | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  useEffect(() => {
    if (order === null || dragging !== null) return;
    const timer = window.setTimeout(() => setOrder(null), PLACED_MS);
    return () => window.clearTimeout(timer);
  }, [dragging, order]);

  const shown =
    order !== null && sameRows(order, rows)
      ? order.map((id) => rows.find((row) => row.id === id)!)
      : rows;

  const start = (event: ReactPointerEvent<HTMLElement>, row: FollowUpQueueRow) => {
    const item = event.currentTarget.closest<HTMLElement>(".deck-item");
    if (item === null || event.button !== 0) return;
    event.preventDefault();
    const { pointerId } = event;
    const height = item.offsetHeight;
    let from = event.clientY;
    let list = shown;
    const first = list.indexOf(row);
    setDragging(row.id);
    setOrder(list.map((entry) => entry.id));
    const move = (moved: PointerEvent) => {
      if (moved.pointerId !== pointerId) return;
      const index = list.indexOf(row);
      const step = dragStep(moved.clientY - from, height, roomAround(list, index));
      if (step !== 0) {
        const next = [...list];
        next.splice(index, 1);
        next.splice(index + step, 0, row);
        list = next;
        from += step * height;
        // In its new place before it is moved from there, or it would jump for a frame.
        flushSync(() => setOrder(next.map((entry) => entry.id)));
      }
      item.style.transform = `translateY(${moved.clientY - from}px)`;
    };
    const end = (ended: PointerEvent) => {
      if (ended.pointerId !== pointerId) return;
      stop.current?.();
      const left = item.style.transform;
      item.style.transform = "";
      if (left) dropBack(item, left);
      setDragging(null);
      const index = list.indexOf(row);
      if (index !== first) onPlace(row, roomAround(list, index).up);
    };
    stop.current?.();
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    stop.current = () => {
      stop.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  };
  return { shown, dragging, start, forget: () => setOrder(null) };
}

export function QueuePanel({ queue, bare }: { readonly queue: DeckQueue; readonly bare: boolean }) {
  const { hold = null, wait = null, onResume, onPause } = queue;
  const { shown, dragging, start, forget } = useRowDrag({
    rows: queue.rows,
    onPlace: queue.onPlace,
  });
  const held = hold ? describeQueueHold(hold) : null;
  const actions = held ? (
    onResume ? (
      <Act aria-label="Resume queued messages" onClick={onResume}>
        <PlayIcon aria-hidden />
        Resume
      </Act>
    ) : null
  ) : !wait && onPause ? (
    <Act
      aria-label="Pause queued messages"
      title="Keep queued messages from being sent until you resume"
      onClick={onPause}
    >
      <PauseIcon aria-hidden />
      Pause
    </Act>
  ) : null;
  return (
    <>
      {/* Among everything else the group's name says enough, unless something holds it up. */}
      {bare && !held && !wait ? null : (
        <Note actions={actions}>
          {held ? (
            [held.title, held.detail].filter(Boolean).join(" · ")
          ) : wait ? (
            <QueuedMessagesWaitCaption key={wait.kind} wait={wait} />
          ) : (
            "Sent one by one when the turn ends"
          )}
        </Note>
      )}
      <RowList
        label="Queued messages"
        items={shown.map((row, index) => ({
          id: row.id,
          dragging: row.id === dragging,
          node: (
            <QueueRow
              queue={queue}
              row={row}
              place={`queued message ${index + 1} of ${shown.length}: ${row.summary}`}
              number={index + 1}
              room={roomAround(shown, index)}
              onGrip={(event) => start(event, row)}
              onMove={(direction) => {
                forget();
                queue.onMove(row, direction);
              }}
            />
          ),
        }))}
      />
    </>
  );
}

function QueueRow(props: {
  readonly queue: DeckQueue;
  readonly row: FollowUpQueueRow;
  /** Its place and its text, so a screen reader can tell the rows apart. */
  readonly place: string;
  readonly number: number;
  readonly room: { readonly up: number; readonly down: number };
  readonly onGrip: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onMove: (direction: "up" | "down") => void;
}) {
  const { queue, row, place, room } = props;
  const { heldSends, heldSendActions, editingAttachments, onDropEditingAttachment } = queue;
  const editing = row.id === (queue.editingId ?? null);
  const busy = isBusy(row) || editing;
  const steering = row.status === "steering";
  const failed = row.status === "failed";
  const steerReason = busy ? null : queue.getSteerUnavailableReason(row);
  const editReason = busy ? null : queue.getEditUnavailableReason(row);
  const held = row.source === "local" ? heldSends?.get(row.id) : undefined;
  const files = editing ? (editingAttachments ?? []) : [];
  const movable = !busy && !steering && room.up + room.down > 0;
  return (
    <div data-queued-message-source={row.source}>
      <DeckRow
        lead={
          steering || isBusy(row) ? <Spin /> : <span className="deck-number">{props.number}</span>
        }
        grip={
          movable ? (
            <span
              className="deck-grip"
              title="Drag to reorder"
              aria-hidden
              onPointerDown={props.onGrip}
            >
              <GripVerticalIcon />
            </span>
          ) : null
        }
        name={row.summary}
        time={
          editing
            ? null
            : row.status === "queuing" || row.status === "moving"
              ? "Queuing…"
              : row.status === "sending"
                ? "Sending…"
                : steering
                  ? "Steering…"
                  : null
        }
        pinned={editing || failed}
        actions={
          editing ? (
            <>
              <span className="self-center px-1 text-xs text-muted-foreground">Editing</span>
              {queue.onCancelEdit ? (
                <Act
                  data-cancel-edit=""
                  aria-label={`Cancel editing ${place}`}
                  onClick={queue.onCancelEdit}
                >
                  Cancel
                </Act>
              ) : null}
            </>
          ) : busy || steering ? null : (
            <>
              {failed && queue.onRetry ? (
                <Act
                  aria-label={`Retry ${place}`}
                  title={
                    row.failureDetail ??
                    "Send failed. Your message and attachments are still queued."
                  }
                  onClick={() => queue.onRetry?.(row)}
                >
                  Retry
                </Act>
              ) : null}
              {queue.showSteerAction ? (
                <Act
                  disabled={steerReason !== null}
                  aria-label={
                    queue.steerRestarts
                      ? `Stop the running turn and send ${place} next`
                      : `Steer ${place} into the active turn`
                  }
                  title={
                    steerReason ??
                    (queue.steerRestarts
                      ? "Stop the running turn and send this message next"
                      : "Send this message into the active turn")
                  }
                  onClick={() => queue.onSteer(row)}
                >
                  Steer
                </Act>
              ) : null}
              <IconAct
                label={`Edit ${place}`}
                title={editReason ?? "Edit this message in the composer"}
                disabled={editReason !== null}
                onClick={() => queue.onEdit(row)}
              >
                <PencilIcon aria-hidden />
              </IconAct>
              {room.up > 0 ? (
                <IconAct
                  label={`Move ${place} up`}
                  title="Move up"
                  onClick={() => props.onMove("up")}
                >
                  <ArrowUpIcon aria-hidden />
                </IconAct>
              ) : null}
              {room.down > 0 ? (
                <IconAct
                  label={`Move ${place} down`}
                  title="Move down"
                  onClick={() => props.onMove("down")}
                >
                  <ArrowDownIcon aria-hidden />
                </IconAct>
              ) : null}
              <IconAct label={`Remove ${place}`} title="Remove" onClick={() => queue.onRemove(row)}>
                <XIcon aria-hidden />
              </IconAct>
            </>
          )
        }
      />
      {held && heldSendActions ? (
        <div className="px-8.5 pb-1.5">
          <HeldSendStatus held={held} actions={heldSendActions} align="start" />
        </div>
      ) : null}
      {files.length > 0 ? (
        <ul
          className="flex flex-wrap items-center gap-1 px-7 pb-1.5"
          aria-label={`Attachments kept with ${place}`}
        >
          {files.map((file, index) => (
            <li key={file.id} className="flex max-w-52 min-w-0">
              <Act
                className="min-w-0"
                disabled={!onDropEditingAttachment}
                aria-label={`Drop ${file.name} from ${place}`}
                title={`Drop ${file.name}`}
                onClick={(event) => {
                  // The keyboard goes on to the next file, else to Cancel, not to the page.
                  const list = event.currentTarget.closest("ul");
                  const item = list?.closest(".deck-item");
                  onDropEditingAttachment?.(file.id);
                  requestAnimationFrame(() => {
                    const rest = list?.isConnected
                      ? [...list.querySelectorAll<HTMLButtonElement>("button")]
                      : [];
                    const next =
                      rest[Math.min(index, rest.length - 1)] ??
                      item?.querySelector<HTMLButtonElement>("[data-cancel-edit]");
                    next?.focus();
                  });
                }}
              >
                <span className="trunc">{file.name}</span>
                <XIcon aria-hidden />
              </Act>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
