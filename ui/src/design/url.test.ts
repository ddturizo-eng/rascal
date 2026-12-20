import assert from "node:assert/strict";
import { test } from "node:test";
import { SEARCH, normalizeUrl } from "./url.ts";

test("normalizeUrl distingue direcciones de búsquedas", () => {
  assert.equal(normalizeUrl("  https://mobbin.com/apps "), "https://mobbin.com/apps");
  assert.equal(normalizeUrl("dribbble.com/shots/123"), "https://dribbble.com/shots/123");
  assert.equal(normalizeUrl("www.behance.net"), "https://www.behance.net");
  assert.equal(normalizeUrl("localhost:5173/x"), "http://localhost:5173/x");
  assert.equal(normalizeUrl("127.0.0.1:3000"), "http://127.0.0.1:3000");
  assert.equal(normalizeUrl("checkout móvil oscuro"), SEARCH + "checkout%20m%C3%B3vil%20oscuro");
  assert.equal(normalizeUrl("onboarding"), SEARCH + "onboarding");
  assert.equal(normalizeUrl("v1.2 release notes"), SEARCH + "v1.2%20release%20notes");
  assert.equal(normalizeUrl(""), "");
});
