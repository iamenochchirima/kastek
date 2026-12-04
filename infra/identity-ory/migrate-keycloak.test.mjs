import assert from "node:assert/strict";
import test from "node:test";
import { toKratosHash } from "./migrate-keycloak.mjs";

const credential = (algorithm, data, secret) => ({
  type: "password",
  credential_data: JSON.stringify({ algorithm, ...data }),
  secret_data: JSON.stringify(secret),
});

test("converts Keycloak Argon2id to unpadded PHC", () => {
  const hash = toKratosHash(credential("argon2", {
    hashIterations: 5,
    additionalParameters: {
      type: ["id"], version: ["1.3"], memory: ["7168"], parallelism: ["1"], hashLength: ["32"],
    },
  }, {
    value: "esQnXW6Wmx7xksSUYkt6gfwvyk0U94KYee3F500DHKo=",
    salt: "5NYimSImUIwX8oVC9w4rsA==",
  }));
  assert.equal(hash,
    "$argon2id$v=19$m=7168,t=5,p=1$5NYimSImUIwX8oVC9w4rsA$esQnXW6Wmx7xksSUYkt6gfwvyk0U94KYee3F500DHKo");
});

test("converts PBKDF2-SHA256", () => {
  const hash = toKratosHash(credential("pbkdf2-sha256", {
    hashIterations: 27500, additionalParameters: { hashLength: ["32"] },
  }, { value: "aGVsbG8=", salt: "c2FsdA==" }));
  assert.equal(hash, "$pbkdf2-sha256$i=27500,l=32$c2FsdA$aGVsbG8");
});

test("passes BCrypt through", () => {
  const hash = toKratosHash(credential("bcrypt", {}, { value: "$2a$10$abcdefghijklmnopqrstuv" }));
  assert.equal(hash, "$2a$10$abcdefghijklmnopqrstuv");
});

test("reports unsupported algorithms", () => {
  assert.equal(toKratosHash(credential("sha1", {}, { value: "x", salt: "y" })), null);
});
