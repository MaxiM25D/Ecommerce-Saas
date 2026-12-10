import assert from "node:assert/strict";
import test from "node:test";

import {
  acceptInvitationSchema,
  changePasswordSchema,
  loginSchema,
  newPasswordSchema,
  registerSchema,
  resetPasswordSchema,
} from "../src/modules/auth/schemas.js";
import { customerLoginSchema, customerRegisterSchema } from "../src/modules/storefront/schemas.js";

const email = "demo@example.com";
const token = "t".repeat(32);
const person = { email, firstName: "Demo", lastName: "Test" };
const store = { ...person, storeName: "Demo", storeSlug: "demo" };
const validPassword = "StrongPass123!";

test("new passwords reject whitespace across registration, recovery and password changes", () => {
  for (const whitespace of [" ", "\t", "\n", "\u00a0", "\u0085"]) {
    const password = "StrongPass" + whitespace + "123!";
    assert.equal(registerSchema.safeParse({ ...store, password }).success, false);
    assert.equal(resetPasswordSchema.safeParse({ token, password }).success, false);
    assert.equal(changePasswordSchema.safeParse({ currentPassword: validPassword, newPassword: password }).success, false);
    assert.equal(newPasswordSchema.safeParse(password).success, false);
    assert.equal(customerRegisterSchema.safeParse({ ...person, password }).success, false);
  }

  assert.equal(newPasswordSchema.safeParse("StrongPass123 ").error?.issues.some(({ message }) => message.includes("símbolo")), true);
  for (const password of [" " + validPassword, validPassword + " "]) {
    assert.equal(newPasswordSchema.safeParse(password).success, false);
  }
});

test("existing passwords keep their exact value for login and existing-user invitations", () => {
  const password = " " + validPassword + " ";
  assert.equal(loginSchema.parse({ email, password }).password, password);
  assert.equal(customerLoginSchema.parse({ email, password }).password, password);
  assert.equal(acceptInvitationSchema.parse({ token, password }).password, password);
  assert.equal(changePasswordSchema.parse({ currentPassword: password, newPassword: validPassword }).currentPassword, password);
});

test("new passwords may reach 72 UTF-8 bytes without being silently truncated", () => {
  const password = "Aa1!" + "é".repeat(34);
  assert.equal(newPasswordSchema.parse(password), password);
  assert.equal(customerRegisterSchema.parse({ ...person, password }).password, password);
  const tooLong = password + "é";
  assert.equal(newPasswordSchema.safeParse(tooLong).success, false);
  assert.equal(customerRegisterSchema.safeParse({ ...person, password: tooLong }).success, false);
});
