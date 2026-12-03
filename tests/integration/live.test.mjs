import assert from "node:assert/strict";
import test from "node:test";

// Duman testi ortak koşucunun açtığı API adresini, yerel kullanımda ise varsayılan adresi kullanır.
const api = process.env.ASPNETCORE_URLS ?? "http://127.0.0.1:5080";

// Canlılık ucunun HTTP 200 ve beklenen JSON içeriğini denetler.
test("S-01[api-live] GET /health/live", async () => {
  const response = await fetch(new URL("/health/live", api));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
  console.log("GET /health/live 200", { status: "ok" });
});

// Canlılık yoluna POST gönderildiğinde yöntem kısıtını denetler.
test("S-01[api-method] POST /health/live", async () => {
  const response = await fetch(new URL("/health/live", api), { method: "POST" });
  assert.equal(response.status, 405);
  console.log("POST /health/live 405");
});

// Var olmayan yolun HTTP 404 döndürdüğünü denetler.
test("S-01[api-missing] GET /health/bilinmeyen", async () => {
  const response = await fetch(new URL("/health/bilinmeyen", api));
  assert.equal(response.status, 404);
  console.log("GET /health/bilinmeyen 404");
});
