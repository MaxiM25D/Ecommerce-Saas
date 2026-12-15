import assert from "node:assert/strict";
import { after, test } from "node:test";

import request from "supertest";

import { app } from "../src/app.js";
import { environment } from "../src/config.js";
import { database } from "../src/database.js";

after(async () => { await database.$disconnect(); });

test("health y readiness exponen estado operativo y request id", async () => {
  const health = await request(app).get("/api/health").set("x-request-id", "health-check-123");
  assert.equal(health.status, 200);
  assert.equal(health.headers["x-request-id"], "health-check-123");
  assert.equal(health.body.service, "infinityshop-api");
  assert.equal(typeof health.body.uptimeSeconds, "number");

  const ready = await request(app).get("/api/ready");
  assert.equal(ready.status, 200);
  assert.deepEqual(ready.body, { status: "ready", database: "ok" });
  assert.match(ready.headers["x-request-id"] ?? "", /^[0-9a-f-]{36}$/);
});

test("rechaza mutaciones originadas fuera de la web configurada", async () => {
  const response = await request(app)
    .post("/api/auth/register")
    .set("origin", "https://sitio-malicioso.example")
    .send({});
  assert.equal(response.status, 403);
  assert.equal(response.body.message, "Origen no permitido");
});

test("acepta alias locales del mismo puerto solo en desarrollo", async () => {
  const { NODE_ENV, WEB_URL } = environment;
  try {
    environment.NODE_ENV = "development";
    environment.WEB_URL = "http://localhost:3000";
    const route = "/api/auth/register";
    for (const origin of ["http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000"]) {
      await request(app).options(route).set("origin", origin)
        .set("access-control-request-method", "POST").expect("access-control-allow-origin", origin).expect(204);
      await request(app).post(route).set("origin", origin).send({}).expect(400);
    }
    await request(app).post(route).set("origin", "http://127.0.0.1:3001").send({}).expect(403);
    environment.NODE_ENV = "test";
    await request(app).post(route).set("origin", "http://127.0.0.1:3000").send({}).expect(403);
  } finally {
    Object.assign(environment, { NODE_ENV, WEB_URL });
  }
});
