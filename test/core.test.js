import test from "node:test";
import assert from "node:assert/strict";
import { createObjectKey, createSignedDownloadUrl } from "../lib/oss.js";
import { __testing } from "../lib/xfyun.js";

test("iFlytek auth URL contains all signed query fields", () => {
  const value = new URL(__testing.buildAuthUrl("wss://iat.example.com/v1"));
  assert.equal(value.protocol, "wss:");
  assert.equal(value.host, "iat.example.com");
  assert.ok(value.searchParams.get("authorization"));
  assert.ok(value.searchParams.get("date"));
  assert.equal(value.searchParams.get("host"), "iat.example.com");
});

test("iFlytek dynamic replacement updates the result range", () => {
  const segments = ["你好", "时间"];
  __testing.applyIatResult(segments, {
    pgs: "rpl",
    rg: [1, 2],
    ws: [{ cw: [{ w: "世界" }] }],
  });
  assert.deepEqual(segments, ["你好", "世界"]);
});

test("OSS object keys are deterministic in layout and random in object name", () => {
  const fixedDate = new Date("2026-12-12T00:00:00Z");
  const first = createObjectKey("测试 图片.png", "image/png", fixedDate);
  const second = createObjectKey("测试 图片.png", "image/png", fixedDate);
  assert.match(first, /^model-experience\/2026\/12\/12\/[0-9a-f-]+\.png$/);
  assert.notEqual(first, second);
});

test("signed OSS URL has a bounded expiry and encoded object path", () => {
  const signed = createSignedDownloadUrl("folder/示例 image.png", 900);
  const value = new URL(signed.url);
  assert.ok(value.pathname.endsWith("/folder/%E7%A4%BA%E4%BE%8B%20image.png"));
  assert.ok(value.searchParams.get("Signature"));
  const remaining = Number(value.searchParams.get("Expires")) - Math.floor(Date.now() / 1000);
  assert.ok(remaining > 800 && remaining <= 900);
});
