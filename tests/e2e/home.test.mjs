import assert from "node:assert/strict";
import test from "node:test";

const web = "http://127.0.0.1:3000";

test("S-01[web-home] GET /", async () => {
  const response = await fetch(new URL("/", web));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /text\/html/);
  const html = await response.text();
  assert.match(html, /<html lang="tr">/);
  assert.match(html, /<title>Bilsoft Kuyumculuk<\/title>/);
  assert.match(html, /<h1>Bilsoft Kuyumculuk<\/h1>/);
  console.log("GET / 200, lang=tr, title ve h1: Bilsoft Kuyumculuk");
});

test("S-01[web-missing] GET /bilinmeyen", async () => {
  const response = await fetch(new URL("/bilinmeyen", web));
  assert.equal(response.status, 404);
  console.log("GET /bilinmeyen 404");
});
