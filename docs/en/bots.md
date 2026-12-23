# Muster · Roster Bots

[← Docs](README.md) · [中文](../bots.md)

A roster bot is an Agent with **a post, a name, and a long-running job**: it holds a seat in the roster (`bots.json`), owns a conversation, its own notes, and its own correspondence. It is not a subagent: a subagent is a one-off shadow of a single subtask that vanishes when done; a roster bot is standing staff, across conversations and days, still on duty when the next letter arrives.

## Roles

- **Chief**: you entrust it with whole jobs. It musters the roster, spawns workers, assigns tasks, reads trails, and gathers results for you. There is only one chief.
- **Lead**: the chief draws a circle of work for it. Inside the circle it can spawn workers and dispatch roster bots; letters outside the circle, reading, and stopping are refused. It cannot spawn another lead: two flat levels, no third.
- **Worker**: the one who does the work. When done, it replies to the chief or lead that assigned it.

## Enrolment

When the roster is empty, the muster panel (the 卯 seal in the header) offers **Appoint a chief**: one click enrols a chief with its standing orders and opens its conversation; from there you talk to it in plain language. Workers and leads need not be created by hand: ask the chief to spawn them with `spawn_bot`, or let a trusted lead do it inside its circle.

Each bot is enrolled with a name, instructions (who it is, how it works, how it reports), a model profile, a write policy, and a workRoot prepared at enrolment. All of this lives in `bots.json`; invalid values are rejected as a whole when saving.

## Letters and task IDs

Roster bots exchange letters. Each letter's header states three things: **sender**, **task** (taskId, which job), and **correlation** (correlationId, which letter it answers). The task ID is the thread of the ledger: a dispatch carries one, the reply carries the same, and the chief gathers replies by it. A letter lands in the recipient's current conversation and wakes it.

## Notes (memoryRef)

A roster bot's notes belong to **the bot**, not to one conversation: after a rotation (below) the new leg reads what the previous leg recorded. Notes live at `bots/<id>/memory.md` under the storage root, **a separate ledger from your own `.yan` memory**: they do not pollute your preferences or background. The bot reads and edits them with `recollect`; concurrent edits from elsewhere are rejected so it rewrites against the latest text.

## Rotation (fleet_rotate)

When a conversation grows long, the chief (or a lead inside its circle) can rotate it: a fresh conversation takes over, the roster pointer moves to it, and the old one is archived. An unfinished answer in the old leg still finishes as that bot, with its write guard, browser gate, and upward reporting intact. Notes, the user's halt lock, adoption records, re-dispatch accounting, and pending timers follow the bot; new letters and due timers land in the new conversation, never the archived one.

## Waiting follows the bot

A roster bot's periodic timer (`set_timer`) belongs to **the bot**, not to one conversation: at the due moment it resolves the bot's current conversation; after rotation it follows to the new leg, and if the bot is removed or the roster is damaged it falls back to the original conversation. Deleting an old or archived conversation does not cancel timers the bot inherited.

## Guardrails

- Roster bots always have `browserPolicy: "none"`: background staff do not touch your browser panel.
- Write policy is read from the roster's authoritative copy, not self-reported by the page: a read-only bot refuses every write; a serialized bot queues writes and commands per real directory path, and paths outside its workRoot are refused. Recorded paths are checked at their real resolved location; symlinks and junctions cannot escape.
- If you manually halt a roster bot, that halt lock follows it across rotations: a new dispatch from the chief does not wake it until you speak in the new leg to release it.
- The roster is shared truth: with several pages open, each dispatch aligns with the roster and re-checks authority at the moment it acts, so a permission just revoked in another page is not honoured.

## How this differs from subagents

A subagent handles **one concrete subtask** under the main conversation: same model, same folder, gone when done. A roster bot handles **an ongoing line of work**: its own notes and task ledger are still there days later. Use the chief as the steward and subagents as day labour; the two mechanisms are meant to work together.
