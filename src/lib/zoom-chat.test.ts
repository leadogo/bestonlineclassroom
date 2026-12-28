import assert from "node:assert/strict";
import { test } from "node:test";
import { distinctNames, parseChatCsv } from "./csv.ts";
import { parseZoomChat } from "./zoom-chat.ts";

test("Zoom joins continuations, shifts the clock, sorts and keeps only attendee first names", () => {
  const { rows, dropped } = parseZoomChat([
    "\uFEFF00:21:39\tAnn:\tearly",
    "00:21:53\tSam | Realtor | 555-1234:\tLas Vegas",
    "second line",
    "00:21:40\tAnne-Marie Doe:\tHello",
    "00:22:00\tSam:\tYes",
    "00:22:40\tJo:\ttoo late",
  ].join("\r\n"), 1300, 60);
  assert.deepEqual(rows, [
    { offset_seconds: 0, name: "Anne-Marie", body: "Hello" },
    { offset_seconds: 13, name: "Sam", body: "Las Vegas\nsecond line" },
    { offset_seconds: 20, name: "Sam", body: "Yes" },
  ]);
  assert.deepEqual(distinctNames(rows), ["Anne-Marie", "Sam"]);
  assert.equal(dropped.before, 1);
  assert.equal(dropped.after, 1);
});

test("Zoom drops staff, bots, personal details and entire messages with stale offers", () => {
  const names = ["William Kabrall", "Sagar Dasaur", "Akash", "BMS Support", "Sam from William's Team", "read.ai meeting notes", "Fireflies.ai Notetaker William", "Otter.ai"];
  const bodies = ["hello\n\nhttps://example.org/pay", "www.example.com", "go to whop.com/x", "me@example.com", "call 555-123-4567",
    "$99", "99 USD", "1,497", "1497", "249/mo", "14.97", "50 dollars", "1 slot", "two SLOTS!", "CheckOut", "check out"];
  const input = [...names.map(n => n + ":\tHello"), ...bodies.map(b => "Ali:\t" + b)];
  const result = parseZoomChat(input.map(m => "00:10:24\t" + m).join("\n"), 624);
  assert.deepEqual(result.rows, []);
  assert.equal(Object.values(result.dropped).reduce((sum, n) => sum + n), input.length);
  assert.equal(result.dropped.team, 5);
  assert.equal(result.dropped.bot, 3);
});

test("EasyWebinar CSV retains full names, quoted text and original offsets", () => {
  assert.deepEqual(parseChatCsv('HH:MM:SS,Name,Role,Message\r\n0:10:24,Sam Smith,Guest,"Hi, $10\nsecond line"'), [
    { offset_seconds: 624, name: "Sam Smith", body: "Hi, $10\nsecond line" },
  ]);
});
