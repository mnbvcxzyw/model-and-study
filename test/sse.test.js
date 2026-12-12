import test from "node:test";
import assert from "node:assert/strict";
import { findEventBoundary, parseSseFrame } from "../public/sse.js";

test("SSE parser extracts content from compatible chunks", () => {
  const frame = 'data: {"choices":[{"delta":{"content":"视觉结果"}}]}';
  assert.equal(parseSseFrame(frame).content, "视觉结果");
});

test("SSE parser supports content arrays and regular JSON responses", () => {
  const arrayFrame =
    'data: {"choices":[{"delta":{"content":[{"text":"第一段"},{"text":"第二段"}]}}]}';
  assert.equal(parseSseFrame(arrayFrame).content, "第一段第二段");

  const jsonFrame =
    '{"choices":[{"message":{"content":"非流式响应"}}],"usage":{"total_tokens":2}}';
  assert.equal(parseSseFrame(jsonFrame).content, "非流式响应");
});

test("SSE parser preserves reasoning-only chunks", () => {
  const frame =
    'data: {"choices":[{"delta":{"content":null,"reasoning_content":"分析过程"}}]}';
  assert.equal(parseSseFrame(frame).reasoningContent, "分析过程");
});

test("SSE boundary supports LF and CRLF", () => {
  assert.equal(findEventBoundary("data: one\n\ndata: two").index, 9);
  assert.equal(findEventBoundary("data: one\r\n\r\ndata: two").index, 9);
});
